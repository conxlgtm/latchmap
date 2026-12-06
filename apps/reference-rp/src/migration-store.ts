import type { Client } from "pg";
import { inTransaction, type StorageAccess } from "./transaction.ts";

export interface MigrationRequest {
  readonly rp: string;
  readonly account: string;
  readonly origin: string;
  readonly source: string;
  readonly authoritySession: string;
  readonly idempotencyKey: string;
  readonly requestDigest: Uint8Array;
  readonly policyEpoch: number;
  readonly expiresAt: Date;
  readonly targetAlgorithm?: number;
}

type OperationState =
  | "open"
  | "pending_proof"
  | "proved"
  | "completed"
  | "cancelled"
  | "expired"
  | "failed";

interface OperationRow {
  readonly operation_id: string;
  readonly state: OperationState;
  readonly same_request: boolean;
}

type AuthorizedStatus =
  | {
      readonly kind: "found";
      readonly operation: string;
      readonly state: OperationState;
    }
  | { readonly kind: "conflict" | "not-authorized" };

type KnownStatus = AuthorizedStatus | { readonly kind: "absent" };

type Reserved =
  | AuthorizedStatus
  | { readonly kind: "created"; readonly operation: string }
  | { readonly kind: "operation-in-progress" | "expired-request" };

type FailedWrite = { readonly kind: "rolled-back" | "commit-unknown" };

// The caller must establish current policy authority before asking storage to reserve a migration.
// This lease checks scope, freshness and epoch again under the same locks as the write.
async function lockScope(
  client: Client,
  request: MigrationRequest,
  now: () => Date,
): Promise<Date | undefined> {
  const { rp, account, policyEpoch, source, authoritySession } = request;
  const policy = await client.query<{ epoch: number; restore_state: string }>(
    "SELECT epoch, restore_state FROM latchmap_rp.lock_policy($1)",
    [rp],
  );
  const head = policy.rows[0];
  if (head?.epoch !== policyEpoch || head.restore_state !== "verified")
    return undefined;
  const owner = await client.query(
    `SELECT account_id FROM latchmap_rp.accounts
     WHERE rp_id = $1 AND account_id = $2 AND lifecycle = 'active' FOR UPDATE`,
    [rp, account],
  );
  if (owner.rows.length === 0) return undefined;
  const at = now();
  // All writes that can affect this authority hold the account lock.
  const eligible = await client.query(
    `SELECT s.session_id FROM latchmap_rp.sessions s
     JOIN latchmap_rp.credentials c
       ON (c.rp_id, c.account_id, c.credential_ref) =
          (s.rp_id, s.account_id, s.authenticating_credential)
     WHERE s.rp_id = $1 AND s.account_id = $2 AND s.session_id = $3
       AND s.origin = $7
       AND c.credential_ref = $4 AND c.lifecycle = 'active'
       AND s.policy_epoch = $5 AND s.assurance = 'uv' AND s.invalidated_at IS NULL
       AND s.authenticated_at <= $6 AND s.authenticated_at > $6::timestamptz - INTERVAL '5 minutes'
       AND s.idle_expires_at > $6 AND s.expires_at > $6`,
    [rp, account, authoritySession, source, policyEpoch, at, request.origin],
  );
  return eligible.rows.length === 1 ? at : undefined;
}

async function storedStatus(
  client: Client,
  request: MigrationRequest,
): Promise<KnownStatus> {
  const row = (
    await client.query<OperationRow>(
      `
      SELECT operation_id, state, (
        purpose = 'migration'
        AND source_credential = $4 AND authority_session = $5
        AND policy_epoch = $6 AND expires_at = $7 AND request_digest = $8
        AND origin = $9 AND target_algorithm IS NOT DISTINCT FROM $10
      ) IS TRUE AS same_request
      FROM latchmap_rp.operations WHERE rp_id = $1 AND account_id = $2 AND idempotency_key = $3`,
      [
        request.rp,
        request.account,
        request.idempotencyKey,
        request.source,
        request.authoritySession,
        request.policyEpoch,
        request.expiresAt,
        request.requestDigest,
        request.origin,
        request.targetAlgorithm ?? null,
      ],
    )
  ).rows[0];
  if (row === undefined) return { kind: "absent" };
  if (!row.same_request) return { kind: "conflict" };
  return { kind: "found", operation: row.operation_id, state: row.state };
}

// The caller checks the policy, owner, and enrollment evidence under the account lock.
export async function reserveMigrationAt(
  client: Client,
  request: MigrationRequest,
  at: Date,
): Promise<Reserved> {
  const {
    rp,
    account,
    source,
    authoritySession,
    policyEpoch,
    requestDigest,
    idempotencyKey,
    expiresAt,
  } = request;
  const existing = await storedStatus(client, request);
  if (existing.kind !== "absent") return existing;
  if (expiresAt <= at) return { kind: "expired-request" };
  await client.query(
    `
    WITH expired AS (
      UPDATE latchmap_rp.operations
      SET state = 'expired', updated_at = $3, result_code = 'OPERATION_EXPIRED', version = version + 1
      WHERE rp_id = $1 AND account_id = $2 AND purpose = 'migration' AND state = 'open' AND expires_at <= $3
      RETURNING operation_id
    )
    INSERT INTO latchmap_rp.events (rp_id, account_id, operation_id, policy_epoch, at, previous_state, next_state, reason)
    SELECT $1, $2, operation_id, $4, $3, 'open', 'expired', 'OPERATION_EXPIRED' FROM expired`,
    [rp, account, at, policyEpoch],
  );
  const created = await client.query<{ operation_id: string }>(
    `
    WITH saved AS (
      INSERT INTO latchmap_rp.operations
        (rp_id, account_id, operation_id, purpose, source_credential, authority_session,
         request_digest, idempotency_key, policy_epoch, created_at, updated_at, expires_at, origin, target_algorithm)
      VALUES ($1, $2, gen_random_uuid(), 'migration', $3, $4, $5, $6, $7, $8, $8, $9, $10, $11)
      ON CONFLICT (rp_id, account_id) WHERE purpose = 'migration' AND state IN ('open', 'pending_proof', 'proved') DO NOTHING
      RETURNING operation_id
    )
    INSERT INTO latchmap_rp.events (rp_id, account_id, operation_id, policy_epoch, at, next_state, reason)
    SELECT $1, $2, operation_id, $7, $8, 'open', 'OPERATION_OPENED' FROM saved
    RETURNING operation_id`,
    [
      rp,
      account,
      source,
      authoritySession,
      requestDigest,
      idempotencyKey,
      policyEpoch,
      at,
      expiresAt,
      request.origin,
      request.targetAlgorithm ?? null,
    ],
  );
  const row = created.rows[0];
  return row === undefined
    ? { kind: "operation-in-progress" }
    : { kind: "created", operation: row.operation_id };
}

export async function reserveMigration(
  access: StorageAccess,
  request: MigrationRequest,
  now: () => Date,
): Promise<Reserved | FailedWrite> {
  for (let attempt = 1; ; attempt++) {
    const outcome = await access((client, control) =>
      inTransaction(control, async (): Promise<Reserved> => {
        const at = await lockScope(client, request, now);
        return at === undefined
          ? { kind: "not-authorized" }
          : reserveMigrationAt(client, request, at);
      }),
    );
    if (outcome.kind === "committed") return outcome.value;
    if (outcome.kind === "rolled-back" && outcome.retryable && attempt < 3)
      continue;
    return { kind: outcome.kind };
  }
}

// Use a fresh connection: the account lock waits out any earlier unresolved commit.
export async function reconcileMigration(
  access: StorageAccess,
  request: MigrationRequest,
  now: () => Date,
): Promise<KnownStatus | FailedWrite> {
  const outcome = await access((client, control) =>
    inTransaction(control, async (): Promise<KnownStatus> => {
      if ((await lockScope(client, request, now)) === undefined)
        return { kind: "not-authorized" };
      return storedStatus(client, request);
    }),
  );
  return outcome.kind === "committed" ? outcome.value : { kind: outcome.kind };
}
