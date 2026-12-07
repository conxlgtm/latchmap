import { createHash } from "node:crypto";
import type { Client } from "pg";
import {
  authorityChallenges,
  consumeVerifiedClaim,
} from "./authority-challenges.ts";
import { decideAuthority } from "./authority-scope.ts";
import {
  invalidateSession,
  lockSession,
  recheckSession,
  type ActiveSession,
} from "./authority-sessions.ts";
import { authorityLifetime } from "./authority-token.ts";
import {
  persistPending,
  readKey,
  recordAssertion,
  transitionCeremony,
} from "./credential-store.ts";
import { replacementAlgorithm, rotationEpoch } from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import { reserveMigrationAt } from "./migration-store.ts";
import {
  allowsReplacementProof,
  allowsReplacementRegistration,
  allowsReplacementRetirement,
  freshRoutineSession,
  replacementChoices,
  routineKey,
  scopedKey,
  separateFixture,
  type ReadCoexistence,
} from "./routine-evidence.ts";
import type { StorageAccess } from "./transaction.ts";
import {
  makeAssertionOptions,
  makeRegistrationOptions,
  verifyAssertion,
  verifyRegistration,
  type AssertionInput,
  type RegistrationInput,
} from "./webauthn.ts";

const denied = { kind: "denied" } as const;
const conflict = { kind: "already-issued" } as const;

type Phase = "open" | "pending_proof" | "proved" | "completed";
interface RoutineOperation {
  readonly operation_id: string;
  readonly state: Phase;
  readonly source_credential: string;
  readonly target_credential: string | null;
  readonly target_algorithm: number;
  readonly expires_at: Date;
  readonly authority_session: string;
}

type ReplacementView =
  | {
      readonly kind: "held";
      readonly reason: "sign_in_again" | "coexistence_unconfirmed";
    }
  | {
      readonly kind: "offer";
      readonly control?: "credential_rotation";
      readonly targets: readonly {
        readonly id: number;
        readonly label: string;
      }[];
    }
  | {
      readonly kind: Exclude<Phase, "proved">;
      readonly operation: string;
      readonly canAct: boolean;
    }
  | {
      readonly kind: "proved";
      readonly operation: string;
      readonly canAct: boolean;
      readonly canRetest: boolean;
      readonly proofReceipt: string | null;
    }
  | null;

async function operationFor(
  client: Client,
  session: ActiveSession,
  origin: string,
  operation: string | null,
): Promise<RoutineOperation | undefined> {
  const algorithm = replacementAlgorithm(session.epoch);
  if (algorithm === undefined) return undefined;
  const {
    rows: [row],
  } = await client.query<RoutineOperation>(
    `SELECT operation_id, state, source_credential, target_credential, target_algorithm, expires_at, authority_session
     FROM latchmap_rp.operations
     WHERE rp_id = $1 AND account_id = $2 AND policy_epoch = $3 AND origin = $4
       AND purpose = 'migration' AND target_algorithm = $7
       AND (($5::uuid IS NOT NULL AND operation_id = $5) OR
         ($5::uuid IS NULL AND (state <> 'open' OR expires_at > $6)))
       AND state IN ('open','pending_proof','proved','completed')
     ORDER BY state = 'completed', updated_at DESC, operation_id DESC LIMIT 1`,
    [
      rpId,
      session.account,
      session.epoch,
      origin,
      operation,
      session.at,
      algorithm,
    ],
  );
  return row;
}

export function routineReplacement(
  access: StorageAccess,
  origin: string,
  now: () => Date,
  witness?: ReadCoexistence,
) {
  const challenges = authorityChallenges(access, origin, now);

  async function view(
    client: Client,
    session: ActiveSession,
  ): Promise<ReplacementView> {
    if (
      replacementAlgorithm(session.epoch) === undefined ||
      session.authenticating_credential === null
    )
      return null;
    const operation = await operationFor(client, session, origin, null);
    if (operation?.state === "completed")
      return {
        kind: "completed",
        operation: operation.operation_id,
        canAct: false,
      };
    const sourceId =
      operation?.source_credential ?? session.authenticating_credential;
    const source = await routineKey(client, session.account, sourceId);
    const fresh =
      freshRoutineSession(session) &&
      session.authenticating_credential === sourceId;
    const separate = separateFixture(session, sourceId, origin, witness);
    if (operation !== undefined) {
      const target =
        operation.target_credential === null
          ? undefined
          : await routineKey(
              client,
              session.account,
              operation.target_credential,
            );
      const canAct =
        separate &&
        source !== undefined &&
        (operation.state === "proved"
          ? target !== undefined &&
            (await allowsReplacementRetirement(
              client,
              session,
              source,
              target,
              origin,
              operation.operation_id,
            ))
          : fresh &&
            (operation.state === "open" ||
              (target !== undefined &&
                allowsReplacementProof(session, source, target, "options"))));
      const change = { operation: operation.operation_id, canAct };
      if (operation.state !== "proved")
        return { kind: operation.state, ...change };
      const canRetest =
        fresh &&
        separate &&
        source !== undefined &&
        target !== undefined &&
        allowsReplacementProof(session, source, target, "options");
      return {
        kind: "proved",
        ...change,
        canRetest,
        proofReceipt: target?.proofReceipt ?? null,
      };
    }
    if (!fresh) return { kind: "held", reason: "sign_in_again" };
    if (source === undefined || !separate)
      return { kind: "held", reason: "coexistence_unconfirmed" };
    const choices = replacementChoices(session, source);
    return choices.length === 0
      ? { kind: "held", reason: "coexistence_unconfirmed" }
      : {
          kind: "offer",
          ...(session.epoch === rotationEpoch
            ? { control: "credential_rotation" as const }
            : {}),
          targets: choices.map((id) => ({
            id,
            label:
              session.epoch === rotationEpoch
                ? "ES256 (credential rotation control)"
                : "RS256 (lab fixture)",
          })),
        };
  }

  function inspect(
    token: string,
    csrf: string,
    operation: string,
    phase: "open" | "proof",
  ) {
    return decideAuthority(access, async (client) => {
      const session = await lockSession(client, token, origin, now, csrf);
      if (
        session === undefined ||
        !freshRoutineSession(session) ||
        session.authenticating_credential === null
      )
        return denied;
      const row = await operationFor(client, session, origin, operation);
      if (
        row === undefined ||
        (phase === "open"
          ? row.state !== "open"
          : row.state !== "pending_proof" && row.state !== "proved") ||
        session.authenticating_credential !== row.source_credential ||
        (phase === "open" && row.authority_session !== session.session_id) ||
        !separateFixture(session, row.source_credential, origin, witness)
      )
        return denied;
      const source = await routineKey(
        client,
        session.account,
        row.source_credential,
      );
      if (source === undefined) return denied;
      return { kind: "bound", session, row, source } as const;
    });
  }

  return {
    view,
    async replacementOptions(
      token: string,
      csrf: string,
      target: number,
      request: string,
    ) {
      const authorized = await decideAuthority(access, async (client) => {
        const session = await lockSession(client, token, origin, now, csrf);
        if (
          session === undefined ||
          !freshRoutineSession(session) ||
          session.authenticating_credential === null
        )
          return denied;
        const source = await routineKey(
          client,
          session.account,
          session.authenticating_credential,
        );
        if (
          source === undefined ||
          !separateFixture(session, source.reference, origin, witness) ||
          !replacementChoices(session, source).includes(target)
        )
          return denied;
        const {
          rows: [owner],
        } = await client.query<{ user_handle: Buffer }>(
          "SELECT user_handle FROM latchmap_rp.accounts WHERE rp_id = $1 AND account_id = $2",
          [rpId, session.account],
        );
        const known = await client.query<{ credential_id: Buffer }>(
          `SELECT credential_id FROM latchmap_rp.credentials WHERE rp_id = $1 AND account_id = $2 ORDER BY credential_ref LIMIT 33`,
          [rpId, session.account],
        );
        if (
          owner === undefined ||
          known.rows.length === 0 ||
          known.rows.length > 32
        )
          return denied;
        const reserved = await reserveMigrationAt(
          client,
          {
            rp: rpId,
            origin,
            account: session.account,
            source: source.reference,
            authoritySession: session.session_id,
            idempotencyKey: request,
            requestDigest: createHash("sha256")
              .update(`latchmap:routine-registration:v1:${target}`)
              .digest(),
            policyEpoch: session.epoch,
            expiresAt: new Date(
              session.authenticated_at.getTime() + authorityLifetime.stepUp,
            ),
            targetAlgorithm: target,
          },
          session.at,
        );
        if (
          reserved.kind !== "created" &&
          !(reserved.kind === "found" && reserved.state === "open")
        )
          return reserved.kind === "not-authorized" ||
            reserved.kind === "expired-request"
            ? denied
            : conflict;
        return {
          kind: "ready",
          operation: reserved.operation,
          source: source.reference,
          userHandle: owner.user_handle,
          excluded: known.rows.map((row) => row.credential_id),
        } as const;
      });
      if (authorized.kind !== "ready") return authorized;
      const issued = await challenges.issue(
        { token, csrf, operation: authorized.operation },
        { purpose: "registration", algorithms: [target] },
        async (client, session) => {
          if (!separateFixture(session, authorized.source, origin, witness))
            return false;
          const key = await routineKey(
            client,
            session.account,
            authorized.source,
          );
          return (
            key !== undefined &&
            replacementChoices(session, key).includes(target)
          );
        },
      );
      if (issued.kind !== "issued") return issued;
      return {
        kind: "migration_options",
        operation: authorized.operation,
        options: await makeRegistrationOptions(
          authorized.userHandle,
          issued.nonce,
          [target],
          authorized.excluded,
        ),
      } as const;
    },
    async replacementFinish(
      token: string,
      csrf: string,
      operation: string,
      input: RegistrationInput,
    ) {
      const authorized = await inspect(token, csrf, operation, "open");
      if (authorized.kind !== "bound") return authorized;
      const binding = {
        token,
        csrf,
        operation: authorized.row.operation_id,
        nonce: input.nonce,
        purpose: "registration",
      } as const;
      const claim = await challenges.claim(binding);
      if (claim.kind !== "claimed") return claim;
      const permitted = claim.allowedAlgorithms;
      if (
        permitted?.length !== 1 ||
        permitted[0] !== authorized.row.target_algorithm
      )
        return denied;
      const key = await verifyRegistration(input, origin, permitted);
      if (
        key === undefined ||
        key.algorithm !== authorized.row.target_algorithm
      )
        return denied;
      const candidate = scopedKey(key.algorithm, key.keyParameters);
      if (candidate === undefined) return denied;
      return decideAuthority(access, async (client) => {
        const session = await consumeVerifiedClaim(
          client,
          { ...binding, algorithm: key.algorithm },
          claim,
          origin,
          now,
        );
        if (session === undefined) return denied;
        const source = await routineKey(
          client,
          session.account,
          authorized.row.source_credential,
        );
        if (
          source === undefined ||
          !separateFixture(session, source.reference, origin, witness) ||
          !allowsReplacementRegistration(session, source, candidate, operation)
        )
          return denied;
        return (await persistPending(client, session, operation, key))
          ? ({ kind: "pending_proof" } as const)
          : denied;
      });
    },
    async replacementProofOptions(
      token: string,
      csrf: string,
      operation: string,
    ) {
      const authorized = await inspect(token, csrf, operation, "proof");
      if (authorized.kind !== "bound") return authorized;
      const targetRef = authorized.row.target_credential;
      if (targetRef === null) return denied;
      const target = await access((client) =>
        routineKey(client, authorized.session.account, targetRef),
      );
      if (
        target === undefined ||
        !allowsReplacementProof(
          authorized.session,
          authorized.source,
          target,
          "options",
        )
      )
        return denied;
      const issued = await challenges.issue(
        { token, csrf, operation: authorized.row.operation_id },
        { purpose: "proof" },
        async (client, session) => {
          if (
            !separateFixture(
              session,
              authorized.source.reference,
              origin,
              witness,
            )
          )
            return false;
          const source = await routineKey(
            client,
            session.account,
            authorized.source.reference,
          );
          const candidate = await routineKey(
            client,
            session.account,
            targetRef,
          );
          return (
            source !== undefined &&
            candidate !== undefined &&
            allowsReplacementProof(session, source, candidate, "options")
          );
        },
      );
      return issued.kind !== "issued"
        ? issued
        : ({
            kind: "options",
            proofReceipt: issued.receipt,
            options: await makeAssertionOptions(issued.nonce, [
              target.credentialId,
            ]),
          } as const);
    },
    async replacementProofFinish(
      token: string,
      csrf: string,
      operation: string,
      input: AssertionInput,
    ) {
      const authorized = await inspect(token, csrf, operation, "proof");
      if (authorized.kind !== "bound") return authorized;
      if (authorized.row.target_credential === null) return denied;
      const binding = {
        token,
        csrf,
        operation: authorized.row.operation_id,
        nonce: input.nonce,
        purpose: "proof",
        credential: authorized.row.target_credential,
      } as const;
      const claim = await challenges.claim(binding);
      if (claim.kind !== "claimed") return claim;
      const pending = authorized.row.state === "pending_proof";
      const key = await access((client) =>
        readKey(
          client,
          input.credentialId,
          pending ? "pending" : "active",
          authorized.session.account,
        ),
      );
      if (key?.reference !== binding.credential) return denied;
      const proof = await verifyAssertion(input, origin, key);
      if (proof === undefined) return denied;
      return decideAuthority(access, async (client) => {
        const session = await consumeVerifiedClaim(
          client,
          binding,
          claim,
          origin,
          now,
        );
        if (session === undefined) return denied;
        const source = await routineKey(
          client,
          session.account,
          authorized.row.source_credential,
        );
        const target = await routineKey(
          client,
          session.account,
          binding.credential,
        );
        if (
          source === undefined ||
          target === undefined ||
          !separateFixture(session, source.reference, origin, witness) ||
          !allowsReplacementProof(session, source, target, "verified") ||
          !(await recordAssertion(
            client,
            key,
            proof,
            session.at,
            pending ? "proof" : "retest",
            claim.id,
          ))
        )
          return denied;
        if (pending)
          await transitionCeremony(
            client,
            session,
            operation,
            "pending_proof",
            "proved",
          );
        return { kind: "proved" } as const;
      });
    },
    async cancelReplacementProof(
      token: string,
      csrf: string,
      operation: string,
      nonce: string,
    ) {
      const authorized = await inspect(token, csrf, operation, "proof");
      if (authorized.kind !== "bound") return authorized;
      return challenges.cancel({ token, csrf, operation }, "proof", nonce);
    },
    cancelReplacement(token: string, csrf: string, operation: string) {
      return decideAuthority(access, async (client) => {
        const session = await lockSession(client, token, origin, now, csrf);
        const algorithm = session && replacementAlgorithm(session.epoch);
        if (
          session === undefined ||
          algorithm === undefined ||
          session.authenticating_credential === null
        )
          return denied;
        const {
          rows: [row],
        } = await client.query<{ created_at: Date }>(
          `SELECT created_at FROM latchmap_rp.operations WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3
             AND source_credential = $4 AND policy_epoch = $5 AND origin = $6 AND purpose = 'migration' AND state = 'open'
             AND target_algorithm = $7 FOR UPDATE`,
          [
            rpId,
            session.account,
            operation,
            session.authenticating_credential,
            session.epoch,
            origin,
            algorithm,
          ],
        );
        if (row === undefined) return denied;
        const current = await recheckSession(client, session, origin, now);
        if (current === undefined || current.at < row.created_at) return denied;
        if (
          current.epoch === rotationEpoch &&
          (!freshRoutineSession(current) ||
            !separateFixture(
              current,
              session.authenticating_credential,
              origin,
              witness,
            ))
        )
          return denied;
        await transitionCeremony(
          client,
          current,
          operation,
          "open",
          "cancelled",
        );
        return { kind: "done" } as const;
      });
    },
    retireOriginal(token: string, csrf: string, operation: string) {
      return decideAuthority(access, async (client) => {
        const session = await lockSession(client, token, origin, now, csrf);
        const algorithm = session && replacementAlgorithm(session.epoch);
        if (
          session === undefined ||
          algorithm === undefined ||
          session.authenticating_credential === null
        )
          return denied;
        const {
          rows: [row],
        } = await client.query<{
          source_credential: string;
          target_credential: string;
        }>(
          `SELECT source_credential, target_credential FROM latchmap_rp.operations
           WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND policy_epoch = $4 AND origin = $5
             AND purpose = 'migration' AND state = 'proved' AND target_algorithm = $6 FOR UPDATE`,
          [rpId, session.account, operation, session.epoch, origin, algorithm],
        );
        if (row === undefined) return denied;
        const sourceId = row.source_credential;
        const actorId = session.authenticating_credential;
        if (actorId !== row.target_credential || actorId === sourceId)
          return denied;
        const current = await recheckSession(
          client,
          session,
          origin,
          now,
          async () => {
            await client.query(
              `SELECT 1 FROM latchmap_rp.credentials WHERE rp_id = $1 AND account_id = $2 AND credential_ref = ANY($3::uuid[])
             ORDER BY credential_ref FOR UPDATE`,
              [rpId, session.account, [sourceId, actorId]],
            );
          },
        );
        if (
          current === undefined ||
          !separateFixture(current, sourceId, origin, witness)
        )
          return denied;
        const source = await routineKey(client, current.account, sourceId);
        const target = await routineKey(
          client,
          current.account,
          row.target_credential,
        );
        if (
          source === undefined ||
          target === undefined ||
          !(await allowsReplacementRetirement(
            client,
            current,
            source,
            target,
            origin,
            operation,
          ))
        )
          return denied;
        const { rowCount } = await client.query(
          `UPDATE latchmap_rp.credentials SET lifecycle = 'retired', retired_at = $4, version = version + 1
           WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3 AND lifecycle = 'active'`,
          [rpId, current.account, sourceId, current.at],
        );
        if (rowCount !== 1) return denied;
        await transitionCeremony(
          client,
          current,
          operation,
          "proved",
          "completed",
        );
        if (!(await invalidateSession(client, current, origin)))
          throw new LabFault("LAB_SESSION_NOT_INVALIDATED", 3);
        return { kind: "completed" } as const;
      });
    },
  };
}
