import { createHash } from "node:crypto";
import type { Client } from "pg";
import type { PolicyDocument } from "../../../packages/core/src/policy-types.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import { inTransaction, postgresControl } from "./transaction.ts";

const revision = "lab-initial";
const effective = "2025-01-01T00:00:00.000Z";
const fresh = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 300_000,
};
const initial: PolicyDocument = {
  kind: "policy",
  schemaVersion: "1.0",
  rp: rpId,
  sources: [-7],
  targets: [-257],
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
      mode: "ordinary",
      register: [-7, -257],
      authenticate: [-7, -257],
      deprecatedForRegistration: [],
      distrust: [],
      restrictions: [],
      eligibleCohorts: null,
      retirement: "disabled",
    },
  ],
  incidents: [],
};

export async function installInitialPolicy(owner: Client): Promise<void> {
  const document = JSON.stringify(initial);
  const digest = createHash("sha256")
    .update("latchmap:local-policy:v1\n")
    .update(document)
    .digest();
  const outcome = await inTransaction(postgresControl(owner), () =>
    owner.query(
      `
    WITH fresh_rp AS (
      INSERT INTO latchmap_rp.policy_state (rp_id,epoch,head_revision,head_digest,restore_state)
      VALUES ($1,1,$2,$3,'verified') ON CONFLICT (rp_id) DO NOTHING RETURNING rp_id
    )
    INSERT INTO latchmap_rp.policy_history (rp_id,epoch,revision,digest,effective_at,kind,document)
    SELECT rp_id,1,$2,$3,$4,'ordinary',$5 FROM fresh_rp`,
      [rpId, revision, digest, effective, document],
    ),
  );
  if (outcome.kind !== "committed")
    throw new LabFault("LAB_POLICY_INIT_UNCONFIRMED", 3);
}
