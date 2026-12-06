import {
  authorityChallenges,
  consumeVerifiedClaim,
} from "./authority-challenges.ts";
import { decideAuthority } from "./authority-scope.ts";
import {
  confirmSessionDelivery,
  invalidateSession,
  lockSession,
  saveCredentialSession,
} from "./authority-sessions.ts";
import {
  persistPending,
  readKey,
  recordAssertion,
  transitionCeremony,
} from "./credential-store.ts";
import { baselineRegistrationAlgorithms } from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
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

type Enrollment = {
  readonly kind: "bound";
  readonly account: string;
  readonly userHandle: Buffer;
  readonly targetId: Buffer | null;
  readonly targetRef: string | null;
  readonly binding: {
    readonly token: string;
    readonly csrf: string;
    readonly operation: string;
  };
};

export function firstEnrollment(
  access: StorageAccess,
  origin: string,
  now: () => Date,
) {
  const challenges = authorityChallenges(access, origin, now);

  function context(token: string, csrf: string) {
    return decideAuthority(
      access,
      async (client): Promise<Enrollment | typeof denied> => {
        const session = await lockSession(client, token, origin, now, csrf);
        if (
          session?.authority !== "bootstrap" ||
          session.authority_operation === null
        )
          return denied;
        const operation = session.authority_operation;
        const {
          rows: [row],
        } = await client.query<{
          user_handle: Buffer;
          target_credential: string | null;
          credential_id: Buffer | null;
        }>(
          `SELECT a.user_handle, o.target_credential, c.credential_id
         FROM latchmap_rp.accounts a JOIN latchmap_rp.operations o USING (rp_id, account_id)
         LEFT JOIN latchmap_rp.credentials c ON (c.rp_id,c.account_id,c.credential_ref) = (o.rp_id,o.account_id,o.target_credential)
         WHERE o.rp_id = $1 AND o.account_id = $2 AND o.operation_id = $3`,
          [rpId, session.account, operation],
        );
        if (row === undefined) return denied;
        return {
          kind: "bound",
          account: session.account,
          userHandle: row.user_handle,
          targetId: row.credential_id,
          targetRef: row.target_credential,
          binding: { token, csrf, operation },
        };
      },
    );
  }

  return {
    async registrationOptions(token: string, csrf: string) {
      const session = await context(token, csrf);
      if (session.kind !== "bound") return session;
      if (session.targetId !== null) return denied;
      const issued = await challenges.issue(session.binding, {
        purpose: "registration",
        algorithms: baselineRegistrationAlgorithms,
      });
      if (issued.kind !== "issued") return issued;
      return {
        kind: "options",
        options: await makeRegistrationOptions(
          session.userHandle,
          issued.nonce,
          baselineRegistrationAlgorithms,
        ),
      } as const;
    },
    async registrationFinish(
      token: string,
      csrf: string,
      input: RegistrationInput,
    ) {
      const session = await context(token, csrf);
      if (session.kind !== "bound") return session;
      const check = {
        ...session.binding,
        purpose: "registration",
        nonce: input.nonce,
      } as const;
      const claim = await challenges.claim(check);
      if (claim.kind !== "claimed") return claim;
      if (claim.allowedAlgorithms === null) return denied;
      const key = await verifyRegistration(
        input,
        origin,
        claim.allowedAlgorithms,
      );
      if (
        key === undefined ||
        !baselineRegistrationAlgorithms.some(
          (algorithm) => key.algorithm === algorithm,
        )
      )
        return denied;
      return decideAuthority(access, async (client) => {
        const current = await consumeVerifiedClaim(
          client,
          { ...check, algorithm: key.algorithm },
          claim,
          origin,
          now,
        );
        return current !== undefined &&
          (await persistPending(client, current, check.operation, key))
          ? ({ kind: "pending_proof" } as const)
          : denied;
      });
    },
    async proofOptions(token: string, csrf: string) {
      const session = await context(token, csrf);
      if (session.kind !== "bound") return session;
      if (session.targetId === null) return denied;
      const issued = await challenges.issue(session.binding, {
        purpose: "proof",
      });
      if (issued.kind !== "issued") return issued;
      return {
        kind: "options",
        options: await makeAssertionOptions(issued.nonce, [session.targetId]),
      } as const;
    },
    async proofFinish(token: string, csrf: string, input: AssertionInput) {
      const session = await context(token, csrf);
      if (session.kind !== "bound") return session;
      if (session.targetRef === null) return denied;
      const check = {
        ...session.binding,
        purpose: "proof",
        nonce: input.nonce,
        credential: session.targetRef,
      } as const;
      const claim = await challenges.claim(check);
      if (claim.kind !== "claimed") return claim;
      const key = await access((client) =>
        readKey(client, input.credentialId, "pending", session.account),
      );
      if (key?.reference !== session.targetRef) return denied;
      const facts = await verifyAssertion(input, origin, key);
      if (facts === undefined) return denied;
      const delivery = await decideAuthority(access, async (client) => {
        const current = await consumeVerifiedClaim(
          client,
          check,
          claim,
          origin,
          now,
        );
        if (
          current === undefined ||
          !(await recordAssertion(
            client,
            key,
            facts,
            current.at,
            "proof",
            claim.id,
          ))
        )
          return denied;
        await transitionCeremony(
          client,
          current,
          check.operation,
          "pending_proof",
          "proved",
        );
        await transitionCeremony(
          client,
          current,
          check.operation,
          "proved",
          "completed",
        );
        await client.query(
          `UPDATE latchmap_rp.accounts SET assurance = 'uv', version = version + 1 WHERE rp_id = $1 AND account_id = $2`,
          [rpId, current.account],
        );
        if (!(await invalidateSession(client, current, origin)))
          throw new LabFault("LAB_SESSION_NOT_ROTATED", 3);
        return saveCredentialSession(client, current, key.reference, origin);
      });
      return delivery.kind === "committed"
        ? confirmSessionDelivery(access, delivery, origin, now)
        : delivery;
    },
    async cancelEnrollment(
      token: string,
      csrf: string,
      purpose: "registration" | "proof",
      nonce: string,
    ) {
      const session = await context(token, csrf);
      return session.kind === "bound"
        ? challenges.cancel(session.binding, purpose, nonce)
        : session;
    },
  };
}
