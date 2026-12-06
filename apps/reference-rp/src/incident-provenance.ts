import type { Client } from "pg";
import type { AccountScope } from "./authority-scope.ts";
import { incidentEpoch, initialEpoch } from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";

// These names are fixed by the SQL callers, not by request data.
export function independentlyEnrolledSql(
  key: "credential" | "c",
  time: "$2" | "$4",
): string {
  const cutoff = `LEAST(${time}, (SELECT effective_at FROM latchmap_rp.policy_history
     WHERE rp_id = ${key}.rp_id AND epoch = ${incidentEpoch}))`;
  return `${key}.lifecycle = 'active' AND ${key}.cose_algorithm = -257
    AND ${key}.key_parameters @> '{"kty":"RSA","modulusBits":2048,"exponent":65537}'::jsonb
    AND EXISTS (
      SELECT 1 FROM latchmap_rp.operations AS enrollment
      JOIN latchmap_rp.challenges AS receipt
        ON (receipt.rp_id, receipt.account_id, receipt.operation_id) =
           (enrollment.rp_id, enrollment.account_id, enrollment.operation_id)
      WHERE (enrollment.rp_id, enrollment.account_id, enrollment.operation_id) =
            (${key}.rp_id, ${key}.account_id, ${key}.enrollment_operation)
        AND enrollment.purpose = 'first_enrollment' AND enrollment.state = 'completed'
        AND enrollment.source_credential IS NULL AND enrollment.authority_session IS NULL
        AND enrollment.target_credential = ${key}.credential_ref
        AND enrollment.policy_epoch = ${initialEpoch} AND enrollment.updated_at <= ${cutoff}
        AND receipt.challenge_id = ${key}.proof_receipt AND receipt.purpose = 'proof'
        AND receipt.state = 'consumed' AND receipt.claimed_credential = ${key}.credential_ref
        AND receipt.origin = enrollment.origin AND receipt.consumed_at = ${key}.proved_at
        AND receipt.consumed_at > ${key}.created_at AND receipt.consumed_at <= enrollment.updated_at
        AND receipt.session_id IS NOT DISTINCT FROM ${key}.authority_session
        AND (${key}.authority_session IS NULL OR EXISTS (
          SELECT 1 FROM latchmap_rp.sessions AS bootstrap
          WHERE (bootstrap.rp_id, bootstrap.account_id, bootstrap.session_id) =
                (${key}.rp_id, ${key}.account_id, ${key}.authority_session)
            AND bootstrap.authority_operation = enrollment.operation_id
            AND bootstrap.policy_epoch = enrollment.policy_epoch AND bootstrap.origin = enrollment.origin
            AND bootstrap.authenticating_credential IS NULL
        ))
    )`;
}

export async function permitsIncidentCredential(
  client: Client,
  { account, at }: AccountScope,
  reference: string,
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM latchmap_rp.credentials AS c
     WHERE c.rp_id = $1 AND c.account_id = $2 AND c.credential_ref = $3
       AND ${independentlyEnrolledSql("c", "$4")}`,
    [rpId, account, reference, at],
  );
  return result.rowCount === 1;
}
