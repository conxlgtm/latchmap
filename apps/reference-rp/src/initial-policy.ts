import { createHash } from "node:crypto";
import type { Client } from "pg";
import { checkPolicyDocument } from "../../../packages/core/src/policy-history.ts";
import type {
  PolicyDigests,
  PolicyDocument,
} from "../../../packages/core/src/policy-types.ts";
import { compilePolicy } from "../../../packages/policy/src/compile.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import { inTransaction, postgresControl } from "./transaction.ts";

export const initialEpoch = 1;
const revision = "lab-initial";
const effective = "2025-01-01T00:00:00.000Z";
const kind = "ordinary";
export const routineEpoch = 2;
const routineRevision = "lab-ordinary-replacement";
const routineEffective = "2026-01-01T00:00:00.000Z";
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

const routine: PolicyDocument = {
  ...initial,
  sources: [-7],
  targets: [-257],
  revisions: [
    {
      id: routineRevision,
      effective: routineEffective,
      mode: kind,
      register: [-257],
      authenticate: baselineAuthenticationAlgorithms,
      deprecatedForRegistration: [-7],
      distrust: [],
      restrictions: [],
      eligibleCohorts: null,
      retirement: "after-proof",
    },
  ],
};

function policyDigest(document: string): Buffer {
  return createHash("sha256")
    .update("latchmap:local-policy:v1\n")
    .update(document)
    .digest();
}

const digests: PolicyDigests = {
  policy: (document) => policyDigest(JSON.stringify(document)).toString("hex"),
  incident: unsupportedDigest,
};

const routineText = JSON.stringify(routine);
const routineDigest = policyDigest(routineText);
const routineAnchor = Object.freeze({
  rp: rpId,
  head: null,
  policyDigest: routineDigest.toString("hex"),
});
export const routinePolicy = {
  policy: compilePolicy(routine, digests, routineAnchor),
  anchor: routineAnchor,
} as const;

let checked: { readonly document: string; readonly digest: Buffer } | undefined;

function unsupportedDigest(): never {
  throw new LabFault("LAB_POLICY_INIT_INVALID", 3);
}

function checkedInitialPolicy() {
  if (checked !== undefined) return checked;
  if (checkPolicyDocument(initial, digests) !== null)
    throw new LabFault("LAB_POLICY_INIT_INVALID", 3);
  const document = JSON.stringify(initial);
  checked = { document, digest: policyDigest(document) };
  return checked;
}

export async function matchesLabPolicyHead(
  client: Client,
  epoch: number,
  at: Date,
): Promise<boolean> {
  if (epoch !== initialEpoch && epoch !== routineEpoch) return false;
  const baseline = checkedInitialPolicy();
  const entry =
    epoch === initialEpoch
      ? baseline
      : { document: routineText, digest: routineDigest };
  const selectedRevision = epoch === initialEpoch ? revision : routineRevision;
  const selectedEffective =
    epoch === initialEpoch ? effective : routineEffective;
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
      AND history.prior_digest IS NOT DISTINCT FROM $9 AND history.effective_at <= $8`,
    [
      rpId,
      epoch,
      selectedRevision,
      entry.digest,
      selectedEffective,
      kind,
      entry.document,
      at,
      epoch === initialEpoch ? null : baseline.digest,
    ],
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

// The private test controller owns this transition. The HTTP role cannot write the policy.
export async function activateRoutinePolicy(
  owner: Client,
  now: () => Date,
): Promise<void> {
  const prior = checkedInitialPolicy().digest;
  const outcome = await inTransaction(postgresControl(owner), async () => {
    const state = await owner.query<{ epoch: number }>(
      "SELECT epoch FROM latchmap_rp.policy_state WHERE rp_id = $1 FOR UPDATE",
      [rpId],
    );
    const epoch = state.rows[0]?.epoch;
    const at = now();
    if (epoch === undefined || !(await matchesLabPolicyHead(owner, epoch, at)))
      return false;
    if (epoch === routineEpoch) return true;
    if (at < new Date(routineEffective)) return false;
    await owner.query(
      `INSERT INTO latchmap_rp.policy_history (rp_id,epoch,revision,digest,prior_digest,effective_at,kind,document)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        rpId,
        routineEpoch,
        routineRevision,
        routineDigest,
        prior,
        routineEffective,
        kind,
        routineText,
      ],
    );
    await owner.query(
      `UPDATE latchmap_rp.policy_state SET epoch = $2, head_revision = $3, head_digest = $4 WHERE rp_id = $1`,
      [rpId, routineEpoch, routineRevision, routineDigest],
    );
    return true;
  });
  if (outcome.kind !== "committed" || !outcome.value)
    throw new LabFault("LAB_ROUTINE_POLICY_UNAVAILABLE", 3);
}
