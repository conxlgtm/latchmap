import type { Client } from "pg";
import type { AccountScope } from "./authority-scope.ts";
import { baselineAuthenticationAlgorithms } from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import type { AssertionKey, VerifiedAssertion } from "./webauthn.ts";

export interface StoredKey extends AssertionKey {
  readonly account: string;
  readonly reference: string;
  readonly version: number;
}

export async function readKey(
  client: Client,
  credentialId: Buffer,
  lifecycle: "active" | "pending",
  account?: string,
): Promise<StoredKey | undefined> {
  const {
    rows: [row],
  } = await client.query<
    Omit<StoredKey, "credentialId" | "counter"> & { counter: string }
  >(
    `SELECT c.account_id AS account, c.credential_ref AS reference, c.version, c.signature_counter AS counter,
            c.public_key AS "publicKey", c.cose_algorithm AS algorithm, c.backup_eligible AS "backupEligible",
            a.user_handle AS "userHandle"
     FROM latchmap_rp.credentials c JOIN latchmap_rp.accounts a USING (rp_id, account_id)
     WHERE c.rp_id = $1 AND c.credential_id = $2 AND c.lifecycle = $3 AND a.lifecycle = 'active'
       AND c.cose_algorithm = ANY($4::integer[]) AND ($5::uuid IS NULL OR c.account_id = $5)`,
    [
      rpId,
      credentialId,
      lifecycle,
      baselineAuthenticationAlgorithms,
      account ?? null,
    ],
  );
  return row === undefined
    ? undefined
    : { ...row, credentialId, counter: Number(row.counter) };
}

// The caller holds the account and credential locks. A changed snapshot needs a fresh assertion.
export async function recordAssertion(
  client: Client,
  key: StoredKey,
  facts: VerifiedAssertion,
  at: Date,
  purpose: "proof" | "login",
): Promise<boolean> {
  const isProof = purpose === "proof";
  const { rowCount } = await client.query(
    `UPDATE latchmap_rp.credentials
     SET signature_counter = $5, backup_state = $6, version = version + 1,
         proved_at = CASE WHEN $8 THEN $7 ELSE proved_at END,
         lifecycle = CASE WHEN $8 THEN 'active' ELSE lifecycle END
     WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3 AND version = $4
       AND lifecycle = CASE WHEN $8 THEN 'pending' ELSE 'active' END
       AND created_at <= $7 AND (proved_at IS NULL OR proved_at <= $7)
       AND cose_algorithm = $9 AND backup_eligible = $10 AND signature_counter = $11 AND public_key = $12
       AND credential_id = $13 AND EXISTS (SELECT FROM latchmap_rp.accounts a
         WHERE (a.rp_id,a.account_id) = (latchmap_rp.credentials.rp_id,latchmap_rp.credentials.account_id)
           AND a.user_handle = $14)`,
    [
      rpId,
      key.account,
      key.reference,
      key.version,
      facts.counter,
      facts.backupState,
      at,
      isProof,
      key.algorithm,
      key.backupEligible,
      key.counter,
      key.publicKey,
      key.credentialId,
      key.userHandle,
    ],
  );
  return rowCount === 1;
}

export async function transitionCeremony(
  client: Client,
  { account, epoch, at }: AccountScope,
  operation: string,
  previous: "open" | "pending_proof" | "proved",
  next: "pending_proof" | "proved" | "completed" | "failed",
  target?: string,
): Promise<void> {
  const { rowCount } = await client.query(
    `WITH changed AS (
       UPDATE latchmap_rp.operations
       SET state = $6, target_credential = COALESCE($7,target_credential), updated_at = $4,
           result_code = latchmap_rp.operation_reason($6), version = version + 1
       WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND policy_epoch = $5 AND state = $8
       RETURNING result_code
     )
     INSERT INTO latchmap_rp.events (rp_id,account_id,operation_id,at,policy_epoch,previous_state,next_state,reason)
     SELECT $1,$2,$3,$4,$5,$8,$6,result_code FROM changed`,
    [rpId, account, operation, at, epoch, next, target ?? null, previous],
  );
  if (rowCount !== 1) throw new LabFault("LAB_CEREMONY_STATE_CHANGED", 3);
}
