import { createHash } from "node:crypto";
import type { Client } from "pg";
import {
  checkPolicyDocument,
  policyInstant,
} from "../../../packages/core/src/policy-history.ts";
import type {
  PolicyDigests,
  PolicyDocument,
  PolicyIncident,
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
export const incidentEpoch = 3;
const incidentRevision = "lab-emergency-es256-distrust";
export const rotationEpoch = 4;
export const rotationCohort = "lab-credential-rotation";
const rotationEffective = routineEffective;
const incidentAlgorithms = [-257] as const;
const unknownAlgorithms: readonly number[] = [];
export const baselineRegistrationAlgorithms = [-7, -257] as const;
export const baselineAuthenticationAlgorithms = baselineRegistrationAlgorithms;

export function replacementAlgorithm(epoch: number): -7 | -257 | undefined {
  if (epoch === routineEpoch) return -257;
  if (epoch === rotationEpoch) return -7;
  return undefined;
}

export function authenticationAlgorithms(epoch: number): readonly number[] {
  if (epoch === incidentEpoch) return incidentAlgorithms;
  if (epoch === initialEpoch || replacementAlgorithm(epoch) !== undefined)
    return baselineAuthenticationAlgorithms;
  return unknownAlgorithms;
}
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

const rotation: PolicyDocument = {
  ...initial,
  targets: [-7],
  revisions: [
    {
      id: rotationCohort,
      effective: rotationEffective,
      mode: kind,
      register: [-7],
      authenticate: baselineAuthenticationAlgorithms,
      deprecatedForRegistration: [],
      distrust: [],
      restrictions: [],
      eligibleCohorts: [rotationCohort],
      retirement: "disabled",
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
  incident: (rp, entry) =>
    createHash("sha256")
      .update("latchmap:local-incident:v1\n")
      .update(JSON.stringify([rp, entry]))
      .digest("hex"),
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

const rotationText = JSON.stringify(rotation);
const rotationDigest = policyDigest(rotationText);
const rotationAnchor = Object.freeze({
  rp: rpId,
  head: null,
  policyDigest: rotationDigest.toString("hex"),
});
export const rotationPolicy = {
  policy: compilePolicy(rotation, digests, rotationAnchor),
  anchor: rotationAnchor,
} as const;

let checked: { readonly document: string; readonly digest: Buffer } | undefined;

function checkedInitialPolicy() {
  if (checked !== undefined) return checked;
  if (checkPolicyDocument(initial, digests) !== null)
    throw new LabFault("LAB_POLICY_INIT_INVALID", 3);
  const document = JSON.stringify(initial);
  checked = { document, digest: policyDigest(document) };
  return checked;
}

export function baselinePolicyDigest(): string {
  return checkedInitialPolicy().digest.toString("hex");
}

interface IncidentSeal {
  readonly document: string;
  readonly digest: Buffer;
  readonly head: string;
}

function sealedIncident(effective: string): IncidentSeal | undefined {
  const at = policyInstant(effective);
  const ordinary = routine.revisions[0];
  if (
    !Number.isFinite(at) ||
    at <= Date.parse(routineEffective) ||
    new Date(at).toISOString() !== effective ||
    ordinary === undefined
  )
    return undefined;
  const incident: PolicyIncident = {
    id: incidentRevision,
    effective,
    suspectedSince: null,
    selector: { kind: "algorithm", alg: -7 },
    priorDigest: null,
    rationale: "Synthetic ES256 emergency distrust.",
  };
  const policy: PolicyDocument = {
    ...routine,
    revisions: [
      ordinary,
      {
        id: incidentRevision,
        effective,
        mode: "freeze",
        register: [],
        authenticate: incidentAlgorithms,
        deprecatedForRegistration: [-7],
        distrust: [-7],
        restrictions: [],
        eligibleCohorts: null,
        retirement: "disabled",
      },
    ],
    incidents: [incident],
  };
  if (checkPolicyDocument(policy, digests) !== null) return undefined;
  const document = JSON.stringify(policy);
  return {
    document,
    digest: policyDigest(document),
    head: digests.incident(rpId, incident),
  };
}

export function incidentPolicyPin(
  effective: string,
): { readonly head: string; readonly digest: string } | undefined {
  const seal = sealedIncident(effective);
  return seal === undefined
    ? undefined
    : { head: seal.head, digest: seal.digest.toString("hex") };
}

function ordinaryValues(
  epoch: typeof initialEpoch | typeof routineEpoch | typeof rotationEpoch,
) {
  const baseline = checkedInitialPolicy();
  if (epoch === initialEpoch)
    return [
      rpId,
      initialEpoch,
      revision,
      baseline.digest,
      effective,
      kind,
      baseline.document,
      null,
    ];
  if (epoch === rotationEpoch)
    return [
      rpId,
      rotationEpoch,
      rotationCohort,
      rotationDigest,
      rotationEffective,
      kind,
      rotationText,
      baseline.digest,
    ];
  return [
    rpId,
    routineEpoch,
    routineRevision,
    routineDigest,
    routineEffective,
    kind,
    routineText,
    baseline.digest,
  ];
}

function incidentValues(effective: string, seal: IncidentSeal) {
  return [
    rpId,
    incidentEpoch,
    incidentRevision,
    seal.digest,
    effective,
    "incident",
    seal.document,
    routineDigest,
  ];
}

const exactHistory = `
  history.rp_id = $1 AND history.epoch = $2 AND history.revision = $3
  AND history.digest = $4 AND history.effective_at = $5
  AND history.kind = $6 AND history.document = $7::jsonb
  AND history.prior_digest IS NOT DISTINCT FROM $8`;

export async function matchesOrdinaryPrefix(
  client: Client,
  epoch: number,
): Promise<boolean> {
  if (
    epoch !== initialEpoch &&
    epoch !== routineEpoch &&
    epoch !== incidentEpoch &&
    epoch !== rotationEpoch
  )
    return false;
  const count = await client.query(
    "SELECT 1 FROM latchmap_rp.policy_history WHERE rp_id = $1 HAVING count(*) = $2::integer",
    [rpId, epoch === rotationEpoch ? 2 : epoch],
  );
  if (count.rows.length !== 1) return false;
  const tail = epoch === rotationEpoch ? rotationEpoch : routineEpoch;
  const prefix =
    epoch === initialEpoch
      ? ([initialEpoch] as const)
      : ([initialEpoch, tail] as const);
  for (const i of prefix) {
    const result = await client.query(
      `SELECT 1 FROM latchmap_rp.policy_history AS history WHERE ${exactHistory}`,
      ordinaryValues(i),
    );
    if (result.rows.length !== 1) return false;
  }
  return true;
}

async function appendPolicy(owner: Client, values: unknown[]): Promise<void> {
  await owner.query(
    `INSERT INTO latchmap_rp.policy_history (rp_id,epoch,revision,digest,effective_at,kind,document,prior_digest)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    values,
  );
  await owner.query(
    "UPDATE latchmap_rp.policy_state SET epoch = $2, head_revision = $3, head_digest = $4 WHERE rp_id = $1",
    values.slice(0, 4),
  );
}

// The owner must hold the exclusive policy lock and validate the old prefix.
export async function appendIncidentPolicy(
  owner: Client,
  epoch: number,
  effective: string,
): Promise<void> {
  const seal = sealedIncident(effective);
  if (seal === undefined || (epoch !== initialEpoch && epoch !== routineEpoch))
    throw new LabFault("LAB_DISTRUST_HISTORY_MISMATCH", 3);
  if (epoch === initialEpoch)
    await appendPolicy(owner, ordinaryValues(routineEpoch));
  await appendPolicy(owner, incidentValues(effective, seal));
}

export async function matchesLabPolicyHead(
  client: Client,
  epoch: number,
  at: Date,
  pinnedIncidentEffective?: string,
): Promise<boolean> {
  let values: unknown[];
  if (epoch === initialEpoch || epoch === routineEpoch)
    values = ordinaryValues(epoch);
  else if (epoch === rotationEpoch) {
    if (!(await matchesOrdinaryPrefix(client, epoch))) return false;
    values = ordinaryValues(epoch);
  } else if (epoch === incidentEpoch) {
    let effective = pinnedIncidentEffective;
    if (effective === undefined) {
      const { rows } = await client.query<{ effective: string }>(
        `SELECT to_char(effective_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS effective
         FROM latchmap_rp.policy_history WHERE rp_id = $1 AND epoch = $2`,
        [rpId, incidentEpoch],
      );
      effective = rows[0]?.effective;
    }
    if (effective === undefined) return false;
    const seal = sealedIncident(effective);
    if (seal === undefined || !(await matchesOrdinaryPrefix(client, epoch)))
      return false;
    values = incidentValues(effective, seal);
  } else return false;
  if (!Number.isFinite(at.getTime())) return false;
  const result = await client.query(
    `
    SELECT 1
    FROM latchmap_rp.policy_state AS state
    JOIN latchmap_rp.policy_history AS history
      ON history.rp_id = state.rp_id AND history.epoch = state.epoch
      AND history.revision = state.head_revision AND history.digest = state.head_digest
    WHERE ${exactHistory} AND state.restore_state = 'verified' AND history.effective_at <= $9`,
    [...values, at],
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
  checkFloor?: () => Promise<void>,
): Promise<void> {
  const outcome = await inTransaction(postgresControl(owner), async () => {
    const state = await owner.query<{ epoch: number }>(
      "SELECT epoch FROM latchmap_rp.policy_state WHERE rp_id = $1 FOR UPDATE",
      [rpId],
    );
    await checkFloor?.();
    const epoch = state.rows[0]?.epoch;
    const at = now();
    if (
      (epoch !== initialEpoch && epoch !== routineEpoch) ||
      !(await matchesLabPolicyHead(owner, epoch, at)) ||
      !(await matchesOrdinaryPrefix(owner, epoch))
    )
      return false;
    if (epoch === routineEpoch) return true;
    if (at < new Date(routineEffective)) return false;
    await appendPolicy(owner, ordinaryValues(routineEpoch));
    return true;
  });
  if (outcome.kind === "rolled-back" && outcome.failure instanceof LabFault)
    throw outcome.failure;
  if (outcome.kind !== "committed" || !outcome.value)
    throw new LabFault("LAB_ROUTINE_POLICY_UNAVAILABLE", 3);
}

export async function activateRotationPolicy(
  owner: Client,
  now: () => Date,
  checkFloor: () => Promise<void>,
): Promise<void> {
  const outcome = await inTransaction(postgresControl(owner), async () => {
    const {
      rows: [state],
    } = await owner.query<{ epoch: number }>(
      "SELECT epoch FROM latchmap_rp.policy_state WHERE rp_id = $1 FOR UPDATE",
      [rpId],
    );
    if (state?.epoch !== initialEpoch) return false;
    await checkFloor();
    const at = now();
    if (
      at < new Date(rotationEffective) ||
      !(await matchesLabPolicyHead(owner, initialEpoch, at)) ||
      !(await matchesOrdinaryPrefix(owner, initialEpoch))
    )
      return false;
    await appendPolicy(owner, ordinaryValues(rotationEpoch));
    return true;
  });
  if (outcome.kind === "rolled-back" && outcome.failure instanceof LabFault)
    throw outcome.failure;
  if (outcome.kind !== "committed" || !outcome.value)
    throw new LabFault("LAB_ROTATION_POLICY_UNAVAILABLE", 3);
}
