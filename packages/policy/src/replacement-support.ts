import {
  resolveCapability,
  sameCapabilityScope,
  scopeFields,
  type CapabilityKey,
} from "@latchmap/core/capabilities";
import { policyInstant } from "@latchmap/core/policy-history";
import type {
  PolicyAction,
  PolicyAssurance,
  PolicyContext,
  PolicyDecision,
  PolicyKey,
  PolicyLineage,
  PolicyPath,
  PolicySubject,
} from "@latchmap/core/policy-types";
import type {
  Ceremony,
  CredentialIdentity,
  DeviceContext,
  Effect,
  Enrollment,
  ReplacementAttempt,
  ReplacementContext,
  ReplacementCredential,
  ReplacementState,
  StorageGrant,
  StorageReceipt,
  TransitionResult,
} from "@latchmap/core/replacement-types";
import { decidePolicy } from "./actions.ts";

export type DraftTransition = Omit<TransitionResult, "effects"> & {
  readonly effects: readonly Effect[];
};

export function decline(
  state: ReplacementState,
  reason: string,
): DraftTransition {
  return { state, reason, result: "declined", effects: [] };
}

export function outcome(
  state: ReplacementState,
  reason: string,
  effects: readonly Effect[] = [],
  result: "applied" | "unknown" = "applied",
): DraftTransition {
  return { state, reason, effects, result };
}

export function updateAttempt(
  state: ReplacementState,
  attempt: ReplacementAttempt,
): ReplacementState {
  const index = state.attempts.findIndex((item) => item.id === attempt.id);
  return {
    ...state,
    attempts:
      index === -1
        ? [...state.attempts, attempt]
        : state.attempts.with(index, attempt),
  };
}

export function updateCredential(
  state: ReplacementState,
  row: ReplacementCredential,
): ReplacementState {
  const index = state.credentials.findIndex((item) => sameSubject(item, row));
  return {
    ...state,
    credentials:
      index === -1
        ? [...state.credentials, row]
        : state.credentials.with(index, row),
  };
}

export function findStoredCredential(state: ReplacementState, subject: string) {
  return state.credentials.find(
    (row) =>
      row.rp === state.rp &&
      row.account === state.account &&
      row.subject === subject,
  );
}

export function findCredential(state: ReplacementState, subject: string) {
  const row = findStoredCredential(state, subject);
  return row && credentialView(state, row);
}

export function sameSubject(
  left: PolicySubject,
  right: PolicySubject,
): boolean {
  return (
    left.rp === right.rp &&
    left.account === right.account &&
    left.subject === right.subject
  );
}

export function sameDevice(left: DeviceContext, right: DeviceContext): boolean {
  return (
    left.lane === right.lane &&
    left.failureDomain === right.failureDomain &&
    sameCapabilityScope(left.scope, right.scope)
  );
}

export function sameKey(
  left: PolicyKey | null,
  right: PolicyKey | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.alg === right.alg &&
    left.type === right.type &&
    left.curve === right.curve &&
    left.modulusBits === right.modulusBits &&
    left.exponent === right.exponent
  );
}

export function sameLineage(
  left: PolicyLineage,
  right: PolicyLineage,
): boolean {
  return (
    sameSubject(left, right) &&
    left.complete === right.complete &&
    left.links.length === right.links.length &&
    left.links.every((link, index) => {
      const peer = right.links[index];
      return (
        peer !== undefined &&
        sameSubject(link, peer) &&
        link.at === peer.at &&
        (link.key === peer.key || sameKey(link.key, peer.key))
      );
    })
  );
}

export function sameEnrollmentIdentity(
  left: Enrollment | undefined,
  right: Enrollment | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.op === right.op &&
      left.transaction === right.transaction)
  );
}

export function sameEnrollment(
  row: ReplacementCredential,
  attempt: ReplacementAttempt,
): boolean {
  const expected = attempt.enrollment;
  const actual = row.enrollment;
  return (
    expected !== undefined &&
    actual !== undefined &&
    expected.op === attempt.id &&
    sameSubject(row, attempt.candidate) &&
    row.keyIdentity === expected.keyIdentity &&
    sameEnrollmentIdentity(actual, expected) &&
    sameLineage(row.authority, expected.authority)
  );
}

const keyFields = ["alg", "type", "curve", "modulusBits", "exponent"] as const;

export function credentialIdentity(
  row: CredentialIdentity,
  expected: CredentialIdentity,
): "same" | "different" | "unknown" {
  const current =
    row.persistedAt === null ? NaN : policyInstant(row.persistedAt);
  const priorTime =
    expected.persistedAt === null ? NaN : policyInstant(expected.persistedAt);
  if (
    (Number.isFinite(current) &&
      Number.isFinite(priorTime) &&
      current !== priorTime) ||
    (row.keyIdentity !== null &&
      expected.keyIdentity !== null &&
      row.keyIdentity !== expected.keyIdentity) ||
    (row.enrollment !== undefined &&
      !sameEnrollmentIdentity(row.enrollment, expected.enrollment))
  )
    return "different";
  if (
    keyFields.some((field) => {
      const actual = row.key?.[field];
      const prior = expected.key?.[field];
      return actual != null && prior != null && actual !== prior;
    })
  )
    return "different";
  return Number.isFinite(current) &&
    Number.isFinite(priorTime) &&
    row.keyIdentity !== null &&
    row.keyIdentity === expected.keyIdentity &&
    sameKey(row.key, expected.key) &&
    sameEnrollmentIdentity(row.enrollment, expected.enrollment)
    ? "same"
    : "unknown";
}

export function withDeviceLoss(
  row: ReplacementCredential,
  loss: ReplacementAttempt["deviceLoss"],
): ReplacementCredential {
  if (!loss) return row;
  const observed = policyInstant(loss.at);
  if (row.lossAt !== undefined && policyInstant(row.lossAt) >= observed)
    return row;
  if (
    row.lifecycle === "active" &&
    row.usable === "yes" &&
    row.assurance.at !== null &&
    row.persistedAt !== null &&
    policyInstant(row.assurance.at) >
      Math.max(policyInstant(row.persistedAt), observed)
  )
    return row;
  return { ...row, usable: loss.usable, lossAt: loss.at };
}

/** Keep durable retirement and local loss visible when a read returns older row facts. */
export function credentialView(
  state: ReplacementState,
  row: ReplacementCredential,
): ReplacementCredential {
  if (row.rp !== state.rp || row.account !== state.account) return row;
  let current = row;
  for (const attempt of state.attempts) {
    const { candidate, stage } = attempt;
    if (candidate.rp !== row.rp || candidate.account !== row.account) continue;
    if (
      attempt.deviceLoss &&
      candidate.subject === row.subject &&
      row.enrollment?.op === attempt.id &&
      row.keyIdentity === attempt.enrollment?.keyIdentity &&
      sameEnrollmentIdentity(row.enrollment, attempt.enrollment)
    )
      current = withDeviceLoss(current, attempt.deviceLoss);
    if (
      stage.kind !== "closed" ||
      stage.cause !== "retired" ||
      attempt.source !== row.subject ||
      current.lifecycle === "retired" ||
      current.lifecycle === "revoked" ||
      current.lifecycle === "lost"
    )
      continue;
    const match = credentialIdentity(row, stage.sourceIdentity);
    if (match === "same") current = { ...current, lifecycle: "retired" };
    else if (match === "unknown" && current.lifecycle !== "unknown")
      current = { ...current, lifecycle: "unknown" };
  }
  return current;
}

export function grantMatchesReceipt(
  grant: StorageGrant,
  receipt: StorageReceipt & { readonly at: string },
): boolean {
  if (receipt.outcome !== "confirmed") return true;
  const committed = policyInstant(receipt.committedAt);
  return (
    committed === policyInstant(grant.decidedAt) &&
    committed <= policyInstant(receipt.at)
  );
}

export function deviceEnvironment(
  device: DeviceContext,
  mode: ReplacementState["mode"],
  verifier: ReplacementContext["verifier"],
): string | null {
  const { lane, scope } = device;
  if (
    lane === "server-only" ||
    lane === "storage-only" ||
    scope.assertionMode !== "allowlisted" ||
    scopeFields.some((field) => scope[field] === null) ||
    typeof scope.environment !== "string" ||
    !scope.environment.trim() ||
    typeof scope.verifier !== "string" ||
    typeof scope.verifierBuild !== "string" ||
    (mode === "execute" &&
      `${scope.verifier}-${scope.verifierBuild}` !== verifier)
  )
    return null;
  return scope.environment;
}

export function mayBeRetired(
  state: ReplacementState,
  subject: string,
): boolean {
  return state.attempts.some(
    ({ stage }) =>
      (stage.kind === "retirement-writing" ||
        stage.kind === "retirement-unresolved") &&
      stage.source === subject,
  );
}

export function inCeremony(ceremony: Ceremony, at: string): boolean {
  const instant = policyInstant(at);
  return (
    policyInstant(ceremony.issuedAt) <= instant &&
    instant < policyInstant(ceremony.expiresAt)
  );
}

type ActionEvidence = Partial<
  Pick<
    PolicyContext,
    | "authorizer"
    | "retirement"
    | "use"
    | "method"
    | "registrationOptions"
    | "proofOptions"
  >
>;

export function decidePath(
  state: ReplacementState,
  context: ReplacementContext,
  path: PolicyPath,
  action: PolicyAction,
  at: string,
  extra: ActionEvidence = {},
): PolicyDecision {
  if (path.rp !== state.rp || path.account !== state.account)
    return { verdict: "deny", reason: "PATH_OWNER_MISMATCH", binding: null };
  return decidePolicy(
    context.policy,
    {
      ...path,
      at,
      action,
      profile: state.profile,
      cohort: state.cohort,
      mode: state.mode,
      verifier: context.verifier,
      authorizer: null,
      retirement: null,
      use: { kind: "fresh" },
      ...extra,
    },
    context.currentAnchor,
  );
}

export function requestedUV(device: DeviceContext): boolean | null {
  const { uv } = device.scope;
  return uv === "required" ? true : uv === "not-required" ? false : null;
}

export function registrationDecision(
  state: ReplacementState,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  at: string,
  verified?: {
    readonly assurance: PolicyAssurance;
    readonly ceremony: Ceremony;
  },
): PolicyDecision {
  const authorizer = findCredential(state, attempt.authorizer);
  const environment = authorizer?.device
    ? deviceEnvironment(authorizer.device, state.mode, context.verifier)
    : null;
  if (
    !authorizer ||
    !proved(authorizer) ||
    environment === null ||
    authorizer.contexts?.includes(environment) !== true ||
    mayBeRetired(state, authorizer.subject)
  )
    return {
      verdict: "deny",
      reason: "ENROLLMENT_AUTHORITY_NOT_USABLE",
      binding: null,
    };
  const { rp, account, subject, key, device } = attempt.candidate;
  if (verified?.ceremony.uvRequired === true && verified.assurance.uv !== true)
    return { verdict: "deny", reason: "CREATION_UV_REQUIRED", binding: null };
  const scope = { rp, account, subject };
  return decidePath(
    state,
    context,
    {
      ...scope,
      key,
      lifecycle: "new",
      assurance: verified?.assurance ?? {
        ...scope,
        at: null,
        uv: null,
        phishingResistant: null,
        approved: null,
        independent: null,
      },
      authority: {
        ...scope,
        complete: authorizer.authority.complete,
        links: [],
      },
    },
    "register",
    at,
    {
      authorizer,
      ...(verified
        ? { use: { kind: "resumed", binding: verified.ceremony.binding } }
        : { registrationOptions: { uvRequired: requestedUV(device) } }),
    },
  );
}

function proved(row: ReplacementCredential): boolean {
  return (
    row.lifecycle === "active" &&
    row.keyIdentity !== null &&
    row.usable === "yes" &&
    row.persistedAt !== null &&
    row.assurance.at !== null &&
    policyInstant(row.assurance.at) > policyInstant(row.persistedAt)
  );
}

function usableIn(
  state: ReplacementState,
  context: ReplacementContext,
  recorded: ReplacementCredential,
  environment: string,
  at: string,
): boolean {
  const row = credentialView(state, recorded);
  return (
    proved(row) &&
    !mayBeRetired(state, row.subject) &&
    row.contexts?.includes(environment) === true &&
    decidePath(state, context, row, "authenticate", at).verdict === "allow"
  );
}

function independentOfDevice(
  state: ReplacementState,
  row: ReplacementCredential,
  domain: string | null,
): boolean {
  if (
    domain === null ||
    row.device?.failureDomain == null ||
    row.device.failureDomain === domain ||
    !row.authority.complete
  )
    return false;
  return row.authority.links.every((link) => {
    const ancestor = state.credentials.find((item) => sameSubject(item, link));
    return (
      ancestor?.device?.failureDomain != null &&
      ancestor.device.failureDomain !== domain
    );
  });
}

function keyParameters(key: PolicyKey | null): CapabilityKey | null {
  if (!key) return null;
  if ((key.type === "EC2" || key.type === "OKP") && key.curve !== null)
    return { type: key.type, curve: key.curve };
  if (key.type === "RSA" && key.modulusBits !== null && key.exponent !== null)
    return {
      type: "RSA",
      modulusBits: key.modulusBits,
      exponent: key.exponent,
    };
  return null;
}

function canCoexist(
  row: ReplacementCredential,
  attempt: ReplacementAttempt,
  context: ReplacementContext,
  environment: string,
  at: string,
): boolean {
  const { candidate } = attempt;
  const { device } = candidate;
  const oldAlg = row.key?.alg;
  const alg = candidate.key.alg;
  const old = keyParameters(row.key);
  const key = keyParameters(candidate.key);
  if (
    oldAlg == null ||
    alg === null ||
    !old ||
    !key ||
    !row.device ||
    row.device.scope.environment !== environment
  )
    return false;
  return (
    resolveCapability(context.capabilities, {
      alg,
      operation: "coexist",
      lane: device.lane,
      scope: device.scope,
      key,
      peer: {
        alg: oldAlg,
        key: old,
        lane: row.device.lane,
        scope: row.device.scope,
      },
      asOf: at,
      maxAgeMs: context.maxCapabilityAgeMs,
      required: "observed",
    }).state === "supported"
  );
}

export function canOpenCreation(
  state: ReplacementState,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  at: string,
): boolean {
  const { device } = attempt.candidate;
  if (deviceEnvironment(device, state.mode, context.verifier) === null)
    return false;
  return (
    state.requiredContexts.length > 0 &&
    state.requiredContexts.every((environment) =>
      state.credentials.some(
        (row) =>
          usableIn(state, context, row, environment, at) &&
          ((state.mode === "model" &&
            context.modeledCoexistence === "guaranteed" &&
            device.scope.environment === environment) ||
            independentOfDevice(state, row, device.failureDomain) ||
            canCoexist(row, attempt, context, environment, at)),
      ),
    )
  );
}

export function continuesWithout(
  state: ReplacementState,
  context: ReplacementContext,
  source: string,
  at: string,
): boolean {
  return (
    state.requiredContexts.length > 0 &&
    state.requiredContexts.every((environment) =>
      state.credentials.some(
        (row) =>
          row.subject !== source &&
          usableIn(state, context, row, environment, at),
      ),
    )
  );
}
