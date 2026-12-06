import { createHash } from "node:crypto";
import type { Client } from "pg";
import { checkPolicyDocument } from "../../../packages/core/src/policy-history.ts";
import type { PolicyDocument } from "../../../packages/core/src/policy-types.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import { inTransaction, postgresControl } from "./transaction.ts";

const initialEpoch = 1;
const revision = "lab-initial";
const effective = "2025-01-01T00:00:00.000Z";
const kind = "ordinary";
export const baselineRegistrationAlgorithms = [-7, -257] as const;
export const baselineAuthenticationAlgorithms = baselineRegistrationAlgorithms;
const fresh = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 300_000,
};
const initial: PolicyDocument = {
  kind: "policy",
  schemaVersion: "1.0",
  rp: rpId,
  sources: [-9],
  targets: baselineRegistrationAlgorithms,
  profiles: [
    {
      id: "lab",
      requirements: {
        register: fresh,
        authenticate: { ...fresh, maxAgeMs: 3_600_000 },
        proof: fresh,
        "enroll-authority": fresh,
        "sensitive-session": fresh,
        retire: fresh,
        recover: fresh,
      },
    },
  ],
  revisions: [
    {
      id: revision,
      effective,
      mode: kind,
      register: baselineRegistrationAlgorithms,
      authenticate: baselineAuthenticationAlgorithms,
      deprecatedForRegistration: [],
      distrust: [],
      restrictions: [],
      eligibleCohorts: null,
      retirement: "disabled",
    },
  ],
  incidents: [],
};

let checked: { readonly document: string; readonly digest: Buffer } | undefined;

function unsupportedDigest(): never {
  throw new LabFault("LAB_POLICY_INIT_INVALID", 3);
}

function checkedInitialPolicy() {
  if (checked !== undefined) return checked;
  if (
    checkPolicyDocument(initial, {
      policy: unsupportedDigest,
      incident: unsupportedDigest,
    }) !== null
  ) {
    throw new LabFault("LAB_POLICY_INIT_INVALID", 3);
  }
  const document = JSON.stringify(initial);
  const digest = createHash("sha256")
    .update("latchmap:local-policy:v1\n")
    .update(document)
    .digest();
  checked = { document, digest };
  return checked;
}

export async function matchesInitialPolicyHead(
  client: Client,
  epoch: number,
  at: Date,
): Promise<boolean> {
  if (epoch !== initialEpoch) return false;
  const { document, digest } = checkedInitialPolicy();
  const result = await client.query(
    `
    SELECT 1
    FROM latchmap_rp.policy_state AS state
    JOIN latchmap_rp.policy_history AS history
      ON history.rp_id = state.rp_id AND history.epoch = state.epoch
      AND history.revision = state.head_revision AND history.digest = state.head_digest
    WHERE state.rp_id = $1 AND state.epoch = $2 AND state.restore_state = 'verified'
      AND history.revision = $3 AND history.digest = $4 AND history.effective_at = $5
      AND history.kind = $6 AND history.document = $7::jsonb
      AND history.prior_digest IS NULL AND history.effective_at <= $8`,
    [rpId, epoch, revision, digest, effective, kind, document, at],
  );
  return result.rows.length === 1;
}

export async function installInitialPolicy(owner: Client): Promise<void> {
  const { document, digest } = checkedInitialPolicy();
  const outcome = await inTransaction(postgresControl(owner), () =>
    owner.query(
      `
    WITH fresh_rp AS (
      INSERT INTO latchmap_rp.policy_state (rp_id,epoch,head_revision,head_digest,restore_state)
      VALUES ($1,$2,$3,$4,'verified') ON CONFLICT (rp_id) DO NOTHING RETURNING rp_id
    )
    INSERT INTO latchmap_rp.policy_history (rp_id,epoch,revision,digest,effective_at,kind,document)
    SELECT rp_id,$2,$3,$4,$5::timestamptz,$6,$7::jsonb FROM fresh_rp`,
      [rpId, initialEpoch, revision, digest, effective, kind, document],
    ),
  );
  if (outcome.kind !== "committed")
    throw new LabFault("LAB_POLICY_INIT_UNCONFIRMED", 3);
}
