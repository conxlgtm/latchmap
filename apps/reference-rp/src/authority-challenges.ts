import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { admitAuthorityAttempt } from "./authority-attempts.ts";
import { decideAuthority } from "./authority-scope.ts";
import {
  lockSession,
  recheckSession,
  type ActiveSession,
} from "./authority-sessions.ts";
import {
  authorityLifetime,
  isToken,
  isUuid,
  newToken,
  tokenDigest,
} from "./authority-token.ts";
import { authenticationAlgorithms } from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";
import type { StorageAccess } from "./transaction.ts";

type Purpose = "registration" | "login" | "proof";
export type ChallengeOptions =
  | { readonly purpose: "registration"; readonly algorithms: readonly number[] }
  | { readonly purpose: "login"; readonly credentials: readonly string[] }
  | { readonly purpose: "proof" };

export interface CeremonyBinding {
  readonly token: string;
  readonly csrf: string;
  readonly operation: string;
}

export type ClaimInput = CeremonyBinding & { readonly nonce: string } & (
    | { readonly purpose: "registration" }
    | { readonly purpose: "login" | "proof"; readonly credential: string }
  );

export type VerifiedClaimInput = ClaimInput &
  (
    | { readonly purpose: "registration"; readonly algorithm: number }
    | { readonly purpose: "login" | "proof" }
  );

export interface CheckedClaim {
  readonly claim: string;
  readonly id: string;
  readonly allowedAlgorithms: readonly number[] | null;
  readonly policyEpoch: number;
}

const denied = { kind: "denied" } as const;
const limited = { kind: "limited" } as const;
const alreadyIssued = { kind: "already-issued" } as const;

function isAlgorithmId(value: number): boolean {
  return (
    Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647
  );
}

async function boundSession(
  client: Client,
  binding: CeremonyBinding,
  origin: string,
  now: () => Date,
): Promise<ActiveSession | undefined> {
  if (!isToken(binding.token) || !isToken(binding.csrf)) return undefined;
  return lockSession(client, binding.token, origin, now, binding.csrf);
}

async function lockCeremony(
  client: Client,
  session: ActiveSession,
  operationId: string,
  purpose: Purpose,
  origin: string,
  now: () => Date,
  nonceDigest?: Buffer,
  credentialToLock?: string,
): Promise<
  | {
      session: ActiveSession;
      target: string | null;
      deadline: Date | null;
      lifecycle: "pending" | "active";
    }
  | undefined
> {
  if (!isUuid(operationId)) return undefined;
  if (purpose === "login" && session.authority !== "credential")
    return undefined;
  const operation = (
    await client.query<{
      purpose: "first_enrollment" | "migration" | "login";
      state: string;
      target_credential: string | null;
      created_at: Date;
      expires_at: Date;
    }>(
      `
    SELECT purpose, state, target_credential, created_at, expires_at FROM latchmap_rp.operations
    WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND policy_epoch = $4 AND origin = $5
      AND (
        ($6 = 'registration' AND state = 'open' AND (
          (purpose = 'first_enrollment' AND operation_id = $8)
          OR (purpose = 'migration' AND authority_session = $7)
        ))
        OR ($6 = 'login' AND purpose = 'login' AND state = 'open' AND authority_session = $7)
        OR ($6 = 'proof' AND (
          (purpose = 'first_enrollment' AND state = 'pending_proof' AND operation_id = $8)
          OR (purpose = 'migration' AND state IN ('pending_proof','proved') AND source_credential = $9 AND target_algorithm IS NOT NULL)
        ))
      )
    FOR UPDATE`,
      [
        rpId,
        session.account,
        operationId,
        session.epoch,
        origin,
        purpose,
        session.session_id,
        session.authority_operation,
        session.authenticating_credential,
      ],
    )
  ).rows[0];
  if (operation === undefined) return undefined;
  const rows = await client.query(
    `
    SELECT challenge_id FROM latchmap_rp.challenges
    WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND purpose = $4
      AND state IN ('issued','claimed')
      AND ($5::bytea IS NULL OR (challenge_digest = $5 AND session_id = $6 AND origin = $7))
    ORDER BY challenge_id FOR UPDATE`,
    [
      rpId,
      session.account,
      operationId,
      purpose,
      nonceDigest ?? null,
      session.session_id,
      origin,
    ],
  );
  if (nonceDigest !== undefined && rows.rows.length === 0) return undefined;

  const current = await recheckSession(
    client,
    session,
    origin,
    now,
    credentialToLock === undefined
      ? undefined
      : async () => {
          await client.query(
            `SELECT 1 FROM latchmap_rp.credentials
         WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3 FOR UPDATE`,
            [rpId, session.account, credentialToLock],
          );
        },
  );
  if (current === undefined || operation.created_at > current.at)
    return undefined;
  const deadline =
    purpose === "proof" && operation.purpose === "migration"
      ? null
      : operation.expires_at;
  if (deadline !== null && deadline <= current.at) return undefined;
  if (
    operation.purpose === "migration" &&
    (current.assurance !== "uv" ||
      current.at.getTime() - current.authenticated_at.getTime() >=
        authorityLifetime.stepUp)
  )
    return undefined;
  const lifecycle =
    purpose === "proof" && operation.state === "pending_proof"
      ? "pending"
      : "active";
  return {
    session: current,
    target: operation.target_credential,
    deadline,
    lifecycle,
  };
}

async function permittedCredentials(
  client: Client,
  session: ActiveSession,
  options: ChallengeOptions,
  target: string | null,
  lifecycle: "pending" | "active",
): Promise<readonly string[] | undefined> {
  if (options.purpose === "registration") return [];
  const wanted =
    options.purpose === "proof"
      ? target === null
        ? []
        : [target]
      : options.credentials;
  if (wanted.length === 0 || wanted.length > 32 || !wanted.every(isUuid))
    return undefined;
  const { rows } = await client.query<{ credential_ref: string }>(
    `
    SELECT credential_ref FROM latchmap_rp.credentials
    WHERE rp_id = $1 AND account_id = $2 AND credential_ref = ANY($3::uuid[]) AND lifecycle = $4
      AND cose_algorithm = ANY($5::integer[])
    ORDER BY credential_ref`,
    [
      rpId,
      session.account,
      wanted,
      lifecycle,
      authenticationAlgorithms(session.epoch),
    ],
  );
  return rows.length === wanted.length
    ? rows.map((row) => row.credential_ref)
    : undefined;
}

// The caller supplies configured origin and policy-approved options, never request headers or a raw UI preference.
export function authorityChallenges(
  access: StorageAccess,
  origin: string,
  now: () => Date,
) {
  return {
    issue(
      binding: CeremonyBinding,
      options: ChallengeOptions,
      authorize?: (client: Client, session: ActiveSession) => Promise<boolean>,
    ) {
      return decideAuthority(access, async (client) => {
        const authenticated = await boundSession(client, binding, origin, now);
        if (authenticated === undefined) return denied;
        if (!(await admitAuthorityAttempt(client, authenticated)))
          return limited;
        const ceremony = await lockCeremony(
          client,
          authenticated,
          binding.operation,
          options.purpose,
          origin,
          now,
        );
        if (ceremony === undefined) return denied;
        const { session, target, deadline } = ceremony;
        if (authorize !== undefined && !(await authorize(client, session)))
          return denied;
        const algorithms =
          options.purpose === "registration" ? options.algorithms : null;
        if (
          algorithms !== null &&
          (algorithms.length === 0 ||
            algorithms.length > 32 ||
            !algorithms.every(isAlgorithmId))
        )
          return denied;
        const credentials = await permittedCredentials(
          client,
          session,
          options,
          target,
          ceremony.lifecycle,
        );
        if (credentials === undefined) return denied;
        const { account, session_id, at } = session;
        await client.query(
          `
          UPDATE latchmap_rp.challenges SET state = 'expired'
          WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND purpose = $4
            AND state IN ('issued','claimed') AND expires_at <= $5`,
          [rpId, account, binding.operation, options.purpose, at],
        );
        const existing = await client.query(
          `
          SELECT challenge_id FROM latchmap_rp.challenges
          WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND purpose = $4
            AND state IN ('issued','claimed')`,
          [rpId, account, binding.operation, options.purpose],
        );
        if (existing.rows.length > 0) return alreadyIssued;
        const nonce = newToken();
        const challenge = randomUUID();
        const expiresAt = new Date(
          Math.min(
            at.getTime() + authorityLifetime.challenge,
            session.idle_expires_at.getTime(),
            session.expires_at.getTime(),
            deadline?.getTime() ?? Infinity,
          ),
        );
        await client.query(
          `
          INSERT INTO latchmap_rp.challenges
            (rp_id,account_id,challenge_id,operation_id,session_id,challenge_digest,purpose,
             allowed_algorithms,issued_at,expires_at,origin)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            rpId,
            account,
            challenge,
            binding.operation,
            session_id,
            tokenDigest(nonce),
            options.purpose,
            algorithms,
            at,
            expiresAt,
            origin,
          ],
        );
        if (credentials.length > 0)
          await client.query(
            `
          INSERT INTO latchmap_rp.challenge_credentials (rp_id,account_id,challenge_id,credential_ref)
          SELECT $1,$2,$3, ref FROM unnest($4::uuid[]) AS ref`,
            [rpId, account, challenge, credentials],
          );
        return {
          kind: "issued",
          nonce,
          expiresAt,
          receipt: challenge,
        } as const;
      });
    },
    claim(input: ClaimInput) {
      return decideAuthority(access, async (client) => {
        const authenticated = await boundSession(client, input, origin, now);
        if (authenticated === undefined) return denied;
        if (!(await admitAuthorityAttempt(client, authenticated)))
          return limited;
        if (
          !isToken(input.nonce) ||
          (input.purpose !== "registration" && !isUuid(input.credential))
        )
          return denied;
        const digest = tokenDigest(input.nonce);
        const ceremony = await lockCeremony(
          client,
          authenticated,
          input.operation,
          input.purpose,
          origin,
          now,
          digest,
        );
        if (ceremony === undefined) return denied;
        const { session } = ceremony;
        const claim = randomUUID();
        const row = (
          await client.query<{
            challenge_id: string;
            allowed_algorithms: number[] | null;
          }>(
            `
          UPDATE latchmap_rp.challenges c SET state = 'claimed', claimed_at = $7, claim_id = $8, claimed_credential = $10
          WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND session_id = $4 AND purpose = $5
            AND challenge_digest = $6 AND origin = $9 AND state = 'issued' AND issued_at <= $7 AND expires_at > $7
            AND ($5 = 'registration' OR EXISTS (
              SELECT FROM latchmap_rp.challenge_credentials a
              JOIN latchmap_rp.credentials k USING (rp_id, account_id, credential_ref)
              WHERE (a.rp_id,a.account_id,a.challenge_id) = (c.rp_id,c.account_id,c.challenge_id)
                AND a.credential_ref = $10 AND k.lifecycle = $11
            ))
          RETURNING challenge_id, allowed_algorithms`,
            [
              rpId,
              session.account,
              input.operation,
              session.session_id,
              input.purpose,
              digest,
              session.at,
              claim,
              origin,
              input.purpose === "registration" ? null : input.credential,
              ceremony.lifecycle,
            ],
          )
        ).rows[0];
        return row === undefined
          ? denied
          : ({
              kind: "claimed",
              claim,
              id: row.challenge_id,
              allowedAlgorithms: row.allowed_algorithms,
              policyEpoch: session.epoch,
            } as const);
      });
    },
    cancel(
      binding: CeremonyBinding,
      purpose: "registration" | "proof",
      nonce: string,
    ) {
      return decideAuthority(access, async (client) => {
        const authenticated = await boundSession(client, binding, origin, now);
        if (authenticated === undefined || !isToken(nonce)) return denied;
        const digest = tokenDigest(nonce);
        const ceremony = await lockCeremony(
          client,
          authenticated,
          binding.operation,
          purpose,
          origin,
          now,
          digest,
        );
        if (ceremony === undefined) return denied;
        const { account, session_id, at } = ceremony.session;
        const changed = await client.query(
          `UPDATE latchmap_rp.challenges SET state = 'expired'
           WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND session_id = $4
             AND purpose = $5 AND challenge_digest = $6 AND origin = $7 AND state = 'issued'
             AND issued_at <= $8 AND expires_at > $8`,
          [
            rpId,
            account,
            binding.operation,
            session_id,
            purpose,
            digest,
            origin,
            at,
          ],
        );
        return changed.rowCount === 1 ? ({ kind: "done" } as const) : denied;
      });
    },
  };
}

// Call only in the same transaction as a verified protocol effect. This function grants no credential or session.
export async function consumeVerifiedClaim(
  client: Client,
  input: VerifiedClaimInput,
  checked: CheckedClaim,
  origin: string,
  now: () => Date,
): Promise<ActiveSession | undefined> {
  if (
    !isToken(input.nonce) ||
    !isUuid(checked.id) ||
    !isUuid(checked.claim) ||
    (input.purpose === "registration"
      ? !isAlgorithmId(input.algorithm)
      : !isUuid(input.credential))
  )
    return undefined;
  const authenticated = await boundSession(client, input, origin, now);
  if (
    authenticated === undefined ||
    authenticated.epoch !== checked.policyEpoch
  )
    return undefined;
  const digest = tokenDigest(input.nonce);
  const ceremony = await lockCeremony(
    client,
    authenticated,
    input.operation,
    input.purpose,
    origin,
    now,
    digest,
    input.purpose === "registration" ? undefined : input.credential,
  );
  if (ceremony === undefined) return undefined;
  const { session } = ceremony;
  const result = await client.query(
    `
    UPDATE latchmap_rp.challenges c SET state = 'consumed', consumed_at = $7
    WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND session_id = $4 AND purpose = $5
      AND challenge_digest = $6 AND claimed_at <= $7 AND expires_at > $7 AND claim_id = $8
      AND origin = $9 AND challenge_id = $10 AND state = 'claimed'
      AND claimed_credential IS NOT DISTINCT FROM $11
      AND (($5 = 'registration' AND $12 = ANY(allowed_algorithms)) OR EXISTS (
        SELECT FROM latchmap_rp.challenge_credentials a
        JOIN latchmap_rp.credentials k USING (rp_id, account_id, credential_ref)
        WHERE (a.rp_id,a.account_id,a.challenge_id) = (c.rp_id,c.account_id,c.challenge_id)
          AND a.credential_ref = $11 AND k.lifecycle = $13
      ))`,
    [
      rpId,
      session.account,
      input.operation,
      session.session_id,
      input.purpose,
      digest,
      session.at,
      checked.claim,
      origin,
      checked.id,
      input.purpose === "registration" ? null : input.credential,
      input.purpose === "registration" ? input.algorithm : null,
      ceremony.lifecycle,
    ],
  );
  return result.rowCount === 1 ? session : undefined;
}
