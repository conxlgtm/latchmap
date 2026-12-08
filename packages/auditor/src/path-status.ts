import {
  contradictoryPolicyKey,
  incidentLineageMembership,
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  PolicyAssurance,
  PolicyContext,
  PolicyIncident,
  PolicyKey,
  PolicyLineage,
  PolicyRevision,
  PolicySubject,
} from "@latchmap/core/policy-types";
import { decidePolicy, restrictionMatch } from "@latchmap/policy/actions";
import type {
  AccountBundle,
  Credential,
  Evidence,
  EvidenceLookup,
  Method,
} from "./inventory-input.ts";
import {
  companion,
  credentialScope,
  currentWitness,
  environmentMatches,
  evidenceForAlgorithm,
  latestFact,
  linkedEvidence,
  methodScope,
  positiveWitness,
} from "./path-evidence.ts";

export interface AssessmentContext {
  readonly mode?: "modeled";
  readonly policy: CompiledPolicy;
  readonly revision: PolicyRevision | undefined;
  readonly asOf: string;
  readonly refused: ReadonlySet<number>;
  readonly now: number;
  readonly incidents: readonly PolicyIncident[];
}

export interface RefusalChange {
  readonly refused: ReadonlySet<number>;
  readonly incidents: readonly PolicyIncident[];
}

export interface PathEvaluation {
  readonly pathType: "credential" | "method";
  readonly kind: "target" | "other" | "recovery" | "credential-unknown";
  readonly status: "yes" | "no" | "unknown";
  readonly reason: string;
  readonly subject: string;
  readonly candidates?: CredentialCandidates;
  readonly refusalExposure?: true;
}

type Outcome = Pick<
  PathEvaluation,
  "status" | "reason" | "candidates" | "refusalExposure"
>;
type CredentialCandidates = {
  readonly target: boolean;
  readonly other: boolean;
};
type Uv = PolicyAssurance["uv"];
type Proof = {
  readonly record: Evidence;
  readonly uv: Uv;
  readonly phishingResistant: PolicyAssurance["phishingResistant"];
};
type ResolveUncertainty = (outcome: Outcome, uv: Uv) => Outcome;
export interface RefusalExposure {
  readonly change: RefusalChange;
  readonly couldUseRefused: boolean;
  readonly cohort: string | null;
}
type ActionScope = Pick<PolicyContext, "action" | "cohort">;
type Link = PolicyLineage["links"][number];
type Request = Pick<PolicyContext, "action" | "method" | "key"> & PolicySubject;

const keyTypes: Readonly<Partial<Record<number, string>>> = {
  1: "OKP",
  2: "EC2",
  3: "RSA",
  4: "other",
  5: "other",
  6: "other",
  7: "other",
};
const curves: Readonly<Partial<Record<number, string>>> = {
  1: "P-256",
  2: "P-384",
  3: "P-521",
  4: "X25519",
  5: "X448",
  6: "Ed25519",
  7: "Ed448",
  8: "secp256k1",
};

// WebAuthn Level 3 §5.8.5 fixes the curves for the legacy IDs.
// RFC 9864 fixes the curves for ESP384, ESP512 and Ed25519.
const webAuthnCurveRules: Readonly<
  Partial<Record<number, readonly [type: string, curve: string]>>
> = {
  [-7]: ["EC2", "P-256"],
  [-35]: ["EC2", "P-384"],
  [-36]: ["EC2", "P-521"],
  [-8]: ["OKP", "Ed25519"],
  [-51]: ["EC2", "P-384"],
  [-52]: ["EC2", "P-521"],
  [-19]: ["OKP", "Ed25519"],
};

function contradictoryWebAuthnKey(key: PolicyKey): boolean {
  if (contradictoryPolicyKey(key)) return true;
  const rule = key.alg === null ? undefined : webAuthnCurveRules[key.alg];
  return (
    rule !== undefined &&
    ((key.type !== null && key.type !== rule[0]) ||
      (key.curve !== null && key.curve !== rule[1]))
  );
}

export function keyFor(row: Credential): PolicyKey {
  return {
    alg: row.alg,
    type:
      typeof row.keyType === "number" ? (keyTypes[row.keyType] ?? null) : null,
    curve: typeof row.curve === "number" ? (curves[row.curve] ?? null) : null,
    modulusBits: null,
    exponent: null,
  };
}

function keyGap(row: Credential, key: PolicyKey): string | undefined {
  if (key.type === "RSA")
    return row.curve != null && typeof row.curve === "object"
      ? undefined
      : "UNKNOWN_CURVE";
  if (key.type === "EC2")
    return key.curve === "P-256" ||
      key.curve === "P-384" ||
      key.curve === "P-521" ||
      key.curve === "secp256k1"
      ? undefined
      : "UNKNOWN_CURVE";
  if (key.type === "OKP")
    return key.curve === "Ed25519" || key.curve === "Ed448"
      ? undefined
      : "UNKNOWN_CURVE";
  return "UNKNOWN_KEY_TYPE";
}

function independentAuthority(
  row: Credential,
  records: EvidenceLookup,
  context: Pick<AssessmentContext, "now" | "mode">,
  key: PolicyKey,
): boolean {
  if (row.authority?.kind !== "independent") return false;
  const witness = records.get(row.authority.evidence);
  const at = policyInstant(row.authority.at);
  const modeled = context.mode === "modeled";
  if (
    !witness ||
    !credentialScope(row, witness, modeled) ||
    !positiveWitness(witness, "independent-authority", at) ||
    !currentWitness(witness, context.now)
  )
    return false;
  const alg = witness.scope.alg;
  if (alg === null) {
    if (contradictoryWebAuthnKey(key)) return false;
  } else if (
    typeof alg !== "number" ||
    (key.alg !== null && key.alg !== alg) ||
    contradictoryWebAuthnKey({ ...key, alg })
  )
    return false;
  // The authority field itself is a validated evidence link.
  const linked = linkedEvidence(row, records, credentialScope, modeled);
  const evidence = row.evidence.includes(witness.id)
    ? linked
    : [...linked, witness];
  const sameEnvironment = environmentMatches(witness.scope.environment);
  const independence = latestFact(
    evidence,
    "independent-authority",
    context.now,
    (record) => record.scope.alg === alg && sameEnvironment(record),
  );
  return independence.status === "yes" && independence.at >= at;
}

export function credentialLineage(
  row: Credential,
  find: (subject: string) => Credential | undefined,
  evidence: EvidenceLookup,
  context: Pick<AssessmentContext, "now" | "mode">,
  subjectKey: PolicyKey,
): PolicyLineage {
  const links: Link[] = [];
  const request = { rp: row.rp, account: row.account, subject: row.credential };
  let current = row;
  let currentKey = subjectKey;
  let complete = !contradictoryWebAuthnKey(subjectKey);
  while (current.authority?.kind === "credential") {
    const edge = current.authority;
    const ancestor = find(edge.credential);
    if (
      !ancestor ||
      edge.rp !== current.rp ||
      edge.account !== current.account ||
      ancestor.rp !== edge.rp ||
      ancestor.account !== edge.account
    )
      return { ...request, complete: false, links };
    currentKey = keyFor(ancestor);
    const contradictory = contradictoryWebAuthnKey(currentKey);
    if (contradictory) complete = false;
    links.push({
      rp: ancestor.rp,
      account: ancestor.account,
      subject: ancestor.credential,
      key: contradictory ? null : currentKey,
      at: edge.at,
    });
    current = ancestor;
  }
  return {
    ...request,
    complete:
      complete && independentAuthority(current, evidence, context, currentKey),
    links,
  };
}

function algorithmIssue(
  alg: number,
  state: AssessmentContext,
  scope: ActionScope,
  uv: PolicyAssurance["uv"] = null,
): Outcome | undefined {
  if (state.refused.has(alg))
    return { status: "no", reason: "REFUSED_ALGORITHM" };
  const { revision } = state;
  if (!revision) return undefined;
  if (revision.distrust.includes(alg))
    return { status: "no", reason: "DISTRUSTED_KEY" };
  if (!revision.authenticate.includes(alg))
    return { status: "no", reason: "AUTHENTICATION_NOT_PERMITTED" };
  const allowed = restrictionMatch(revision, scope, alg, state.now, uv);
  if (allowed === false) return { status: "no", reason: "RESTRICTION_NOT_MET" };
  if (allowed === null)
    return { status: "unknown", reason: "MISSING_RESTRICTION_FACT" };
  return undefined;
}

function algorithmKey(alg: number): PolicyKey {
  return { alg, type: null, curve: null, modulusBits: null, exponent: null };
}

function mayAuthenticate(
  alg: number,
  state: AssessmentContext,
  cohort: string | null,
  knownKey?: PolicyKey,
  uv: Uv = null,
): boolean {
  if (
    algorithmIssue(alg, state, { action: "authenticate", cohort }, uv)
      ?.status === "no"
  )
    return false;
  const candidate = knownKey && { ...knownKey, alg };
  if (candidate && contradictoryWebAuthnKey(candidate)) return false;
  if (!state.incidents.length) return true;
  const key = candidate ?? algorithmKey(alg);
  return !state.incidents.some(
    (incident) => incidentMembership(incident.selector, key) === true,
  );
}

export function credentialPossibilities(
  context: AssessmentContext,
  cohort: string | null,
  key?: PolicyKey,
): CredentialCandidates {
  const { targets } = context.policy.document;
  const authenticate = context.revision?.authenticate;
  if (!authenticate)
    return {
      target: targets.some((alg) => mayAuthenticate(alg, context, cohort, key)),
      other: true,
    };
  let target = false;
  let other = false;
  for (const alg of authenticate) {
    if (!mayAuthenticate(alg, context, cohort, key)) continue;
    if (targets.includes(alg)) target = true;
    else other = true;
    if (target && other) break;
  }
  return { target, other };
}

function modelPath(
  bundle: AccountBundle,
  request: Request,
  authority: PolicyLineage,
  state: AssessmentContext,
  proof?: Proof,
): Outcome {
  const { rp, account, subject } = request;
  const decision = decidePolicy(state.policy, {
    ...request,
    mode: "model",
    at: state.asOf,
    profile: bundle.account.assurance,
    cohort: bundle.account.cohort ?? null,
    lifecycle: "active",
    authority,
    assurance: {
      rp,
      account,
      subject,
      at: proof?.record.at ?? null,
      uv: proof?.uv ?? null,
      phishingResistant: proof?.phishingResistant ?? null,
      approved: request.method === "noncredential" && proof ? true : null,
      independent: request.method === "noncredential" && proof ? true : null,
    },
    verifier: null,
    use: { kind: "fresh" },
    authorizer: null,
    retirement: null,
  });
  const status =
    decision.verdict === "allow"
      ? "yes"
      : decision.verdict === "deny"
        ? "no"
        : "unknown";
  return { status, reason: decision.reason };
}

function proofIssue(fact: Outcome): Outcome {
  return fact.reason === "EXPIRED_POSITIVE_EVIDENCE"
    ? { status: "no", reason: "PROOF_EXPIRED" }
    : fact;
}

function combineUncertainProofs(left: Outcome, right: Outcome): Outcome {
  const first = left.reason <= right.reason ? left : right;
  const second = first === left ? right : left;
  return !first.refusalExposure && second.refusalExposure
    ? { ...first, refusalExposure: true }
    : first;
}

function withProof(
  evidence: readonly Evidence[],
  claim: "assert" | "verify-method",
  at: string | null | undefined,
  now: number,
  evaluate: (proof: Proof) => Outcome,
  resolveUncertainty?: ResolveUncertainty,
): Outcome {
  const expected = at == null ? NaN : policyInstant(at);
  let result: Outcome | undefined;
  if (Number.isFinite(expected) && expected <= now) {
    for (const witness of evidence) {
      if (!positiveWitness(witness, claim, expected)) continue;
      const latest = latestFact(
        evidence,
        claim,
        now,
        environmentMatches(witness.scope.environment),
      );
      let candidate: Outcome;
      let uv: Uv = null;
      if (latest.status !== "yes") candidate = proofIssue(latest);
      else if (latest.at !== expected)
        candidate = { status: "unknown", reason: "PROOF_TIME_MISMATCH" };
      else if (!currentWitness(witness, now)) continue;
      else {
        uv = companion(witness, "user-verification", evidence, now);
        candidate = evaluate({
          record: witness,
          uv,
          phishingResistant: companion(
            witness,
            "phishing-resistance",
            evidence,
            now,
          ),
        });
      }
      if (candidate.status === "unknown" && resolveUncertainty)
        candidate = resolveUncertainty(candidate, uv);
      if (candidate.status === "yes") return candidate;
      if (candidate.status === "unknown" && result?.status === "unknown")
        result = combineUncertainProofs(result, candidate);
      else if (
        !result ||
        candidate.status === "unknown" ||
        (candidate.status === result.status && candidate.reason < result.reason)
      )
        result = candidate;
    }
  }
  if (result) return result;
  const latest = latestFact(evidence, claim, now);
  const fallback: Outcome =
    latest.status === "yes"
      ? { status: "unknown", reason: "PROOF_TIME_MISMATCH" }
      : proofIssue(latest);
  return fallback.status === "unknown" && resolveUncertainty
    ? resolveUncertainty(fallback, null)
    : fallback;
}

function firstGap(facts: readonly Outcome[]): Outcome | undefined {
  let unknown: Outcome | undefined;
  for (const fact of facts) {
    if (fact.status === "no") return fact;
    if (fact.status === "unknown") unknown ??= fact;
  }
  return unknown;
}

function scopedNegative(
  evidence: readonly Evidence[],
  proofClaim: string,
  claims: readonly string[],
  now: number,
  from = -Infinity,
): Outcome | undefined {
  const relevant = (record: Evidence) =>
    record.claim === proofClaim || claims.includes(record.claim);
  const first = evidence.find(relevant);
  if (!first) return undefined;
  const matches = environmentMatches(first.scope.environment);
  if (evidence.some((record) => relevant(record) && !matches(record)))
    return undefined;
  for (const claim of claims) {
    const fact = latestFact(evidence, claim, now, matches, from);
    if (fact.status === "no") return fact;
  }
  return undefined;
}

function credentialOutcome(
  bundle: AccountBundle,
  row: Credential,
  evidence: EvidenceLookup,
  state: AssessmentContext,
  find: (subject: string) => Credential | undefined,
  exposure?: RefusalExposure,
): Outcome {
  if (row.alg !== null) {
    const block = algorithmIssue(row.alg, state, {
      action: "authenticate",
      cohort: bundle.account.cohort ?? null,
    });
    if (block?.status === "no") return block;
  }
  if (row.state === "pendingProof")
    return { status: "no", reason: "PENDING_PROOF" };
  if (row.state !== "active" || row.persisted === false || row.usable === "no")
    return { status: "no", reason: "CREDENTIAL_UNAVAILABLE" };
  const recordedKey = keyFor(row);
  if (contradictoryWebAuthnKey(recordedKey)) {
    const cohort = bundle.account.cohort ?? null;
    return {
      status: "unknown",
      reason: "CONTRADICTORY_WEBAUTHN_KEY",
      ...(row.alg === null
        ? { candidates: credentialPossibilities(state, cohort) }
        : {}),
      ...(exposure &&
      ((row.alg !== null && exposure.change.refused.has(row.alg)) ||
        (row.alg === null && exposure.couldUseRefused) ||
        exposure.change.incidents.length > 0)
        ? { refusalExposure: true }
        : {}),
    };
  }
  const linked = linkedEvidence(
    row,
    evidence,
    credentialScope,
    state.mode === "modeled",
  );
  const created =
    row.createdAt ??
    (row.authority?.kind !== "unknown" ? row.authority?.at : null);
  const from = created == null ? -Infinity : policyInstant(created);
  const identity = {
    rp: row.rp,
    account: row.account,
    subject: row.credential,
  };
  function assessKey(key: PolicyKey, records: readonly Evidence[]): Outcome {
    const request: Request = { ...identity, key, action: "authenticate" };
    const authority: PolicyLineage = state.incidents.length
      ? credentialLineage(row, find, evidence, state, key)
      : { ...identity, complete: true, links: [] };
    if (state.incidents.length) {
      const incident = modelPath(bundle, request, authority, state);
      if (incident.status === "no") return incident;
    }
    const negative = scopedNegative(
      records,
      "assert",
      ["persist-credential", "reachable-credential"],
      state.now,
      from,
    );
    if (negative) return negative;
    const missingKeyFact = keyGap(row, key);
    return withProof(
      records,
      "assert",
      row.lastAssertion,
      state.now,
      (proof) => {
        const policy = modelPath(bundle, request, authority, state, proof);
        if (policy.status === "no") return policy;
        const environment = environmentMatches(proof.record.scope.environment);
        const assertionAt = policyInstant(proof.record.at);
        const currentPersistence = latestFact(
          records,
          "persist-credential",
          state.now,
          environment,
          from,
        );
        const reachable = latestFact(
          records,
          "reachable-credential",
          state.now,
          environment,
          from,
        );
        const factGap = firstGap([currentPersistence, reachable]);
        if (factGap?.status === "no") return factGap;
        if (row.alg === null)
          return policy.status === "unknown"
            ? policy
            : { status: "unknown", reason: "MISSING_ALGORITHM" };
        if (missingKeyFact)
          return { status: "unknown", reason: missingKeyFact };
        if (row.persisted !== true)
          return { status: "unknown", reason: "UNKNOWN_PERSISTENCE" };
        if (row.usable !== "yes")
          return { status: "unknown", reason: "UNKNOWN_REACHABILITY" };
        const beforeAssertion = latestFact(
          records,
          "persist-credential",
          state.now,
          environment,
          from,
          assertionAt,
        );
        if (beforeAssertion.status !== "yes")
          return {
            status: "unknown",
            reason: "PERSISTENCE_BEFORE_PROOF_UNVERIFIED",
          };
        return factGap ?? policy;
      },
      exposure
        ? (outcome, uv) =>
            credentialExposed(row, exposure, state, evidence, find, key, uv)
              ? { ...outcome, refusalExposure: true }
              : outcome
        : undefined,
    );
  }

  if (row.alg !== null) return assessKey(recordedKey, linked);
  const cohort = bundle.account.cohort ?? null;
  if (!state.revision) {
    const outcome = assessKey(recordedKey, evidenceForAlgorithm(linked, null));
    return outcome.status === "unknown"
      ? {
          ...outcome,
          candidates: credentialPossibilities(state, cohort, recordedKey),
        }
      : outcome;
  }

  // A scoped assertion can rule out one interpretation. It cannot fill the row's algorithm field.
  let unresolved: Outcome | undefined;
  let denied: Outcome | undefined;
  let target = false;
  let other = false;
  for (const alg of state.revision.authenticate) {
    if (!mayAuthenticate(alg, state, cohort, recordedKey)) continue;
    const outcome = assessKey(
      { ...recordedKey, alg },
      evidenceForAlgorithm(linked, alg),
    );
    if (outcome.status === "no") {
      denied ??= outcome;
      continue;
    }
    if (state.policy.document.targets.includes(alg)) target = true;
    else other = true;
    unresolved = unresolved
      ? combineUncertainProofs(unresolved, outcome)
      : outcome;
  }
  return unresolved
    ? { ...unresolved, candidates: { target, other } }
    : (denied ?? { status: "no", reason: "NO_COMPATIBLE_ALLOWED_ALGORITHM" });
}

function opaqueDependencies(row: Method): boolean {
  return (
    row.algorithms == null ||
    row.factors == null ||
    row.factors.length > 0 ||
    row.dependencyGroup != null
  );
}

function dependencyGap(
  row: Method,
  scope: ActionScope,
  state: AssessmentContext,
  uv: PolicyAssurance["uv"] = null,
): Outcome | undefined {
  let unknown = false;
  for (const alg of row.algorithms ?? []) {
    const issue = algorithmIssue(alg, state, scope, uv);
    if (issue?.status === "no") {
      return issue.reason === "RESTRICTION_NOT_MET"
        ? issue
        : { status: "no", reason: "METHOD_DEPENDENCY_DISALLOWED" };
    }
    unknown ||= issue?.status === "unknown";
    if (!state.incidents.length) continue;
    const key = algorithmKey(alg);
    for (const incident of state.incidents) {
      const member = incidentMembership(incident.selector, key);
      if (member === true)
        return { status: "no", reason: "METHOD_DEPENDENCY_DISTRUSTED" };
      unknown ||= member === null;
    }
  }
  if (unknown)
    return { status: "unknown", reason: "METHOD_DEPENDENCY_UNVERIFIED" };
  if (!opaqueDependencies(row)) return undefined;
  if (state.incidents.length)
    return { status: "unknown", reason: "METHOD_DEPENDENCY_UNVERIFIED" };
  for (const alg of state.refused)
    if (
      !state.revision ||
      restrictionMatch(state.revision, scope, alg, state.now, uv) !== false
    )
      return { status: "unknown", reason: "METHOD_DEPENDENCY_UNVERIFIED" };
  return undefined;
}

function methodOutcome(
  bundle: AccountBundle,
  row: Method,
  evidence: EvidenceLookup,
  state: AssessmentContext,
  exposure?: RefusalExposure,
): Outcome {
  if (
    row.status === "unavailable" ||
    row.status === "revoked" ||
    row.available === "no" ||
    row.independent === "no"
  )
    return { status: "no", reason: "METHOD_UNAVAILABLE" };
  if (row.expiresAt != null) {
    const end = policyInstant(row.expiresAt);
    if (!Number.isFinite(end))
      return { status: "unknown", reason: "INVALID_METHOD_EXPIRY" };
    if (end <= state.now) return { status: "no", reason: "METHOD_EXPIRED" };
  }
  const request: Request = {
    rp: row.rp,
    account: row.account,
    subject: row.method,
    key: null,
    action: row.kind === "direct" ? "authenticate" : "recover",
    method: "noncredential",
  };
  const authority: PolicyLineage = { ...request, complete: true, links: [] };
  const scope = {
    action: request.action,
    cohort: bundle.account.cohort ?? null,
  };
  const dependency = dependencyGap(row, scope, state);
  if (dependency?.status === "no") return dependency;
  const linked = linkedEvidence(
    row,
    evidence,
    methodScope,
    state.mode === "modeled",
  );
  const negative = scopedNegative(
    linked,
    "verify-method",
    ["approve-method", "available-method", "independent-method"],
    state.now,
  );
  if (negative) return negative;
  return withProof(
    linked,
    "verify-method",
    row.lastVerified,
    state.now,
    (proof) => {
      const witness = proof.record;
      const policy = modelPath(bundle, request, authority, state, proof);
      if (policy.status === "no") return policy;
      const environment = environmentMatches(witness.scope.environment);
      const gap = firstGap([
        latestFact(linked, "approve-method", state.now, environment),
        latestFact(linked, "available-method", state.now, environment),
        latestFact(linked, "independent-method", state.now, environment),
      ]);
      if (gap?.status === "no") return gap;
      const verifiedDependency =
        dependency?.status === "unknown" &&
        (row.algorithms?.length || state.refused.size) &&
        state.revision?.restrictions.length
          ? dependencyGap(row, scope, state, proof.uv)
          : dependency;
      if (verifiedDependency?.status === "no") return verifiedDependency;
      if (
        row.status !== "approved" ||
        row.available !== "yes" ||
        row.independent !== "yes" ||
        row.assurance === null
      )
        return { status: "unknown", reason: "METHOD_FACTS_UNVERIFIED" };
      if (gap) return gap;
      return verifiedDependency ?? policy;
    },
    exposure && row.kind === "direct"
      ? (outcome, uv) =>
          methodExposed(row, exposure, state, uv)
            ? { ...outcome, refusalExposure: true }
            : outcome
      : undefined,
  );
}

export function aRefusedAlgorithmMayWork(
  change: RefusalChange,
  context: AssessmentContext,
  cohort: string | null,
  key?: PolicyKey,
  uv: Uv = null,
): boolean {
  for (const alg of change.refused)
    if (mayAuthenticate(alg, context, cohort, key, uv)) return true;
  return false;
}

function credentialExposed(
  row: Credential,
  exposure: RefusalExposure,
  context: AssessmentContext,
  evidence: EvidenceLookup,
  find: (subject: string) => Credential | undefined,
  key: PolicyKey,
  uv: Uv,
): boolean {
  const { change, couldUseRefused, cohort } = exposure;
  if (key.alg !== null && change.refused.has(key.alg)) return true;
  if (!change.incidents.length && !(key.alg === null && couldUseRefused))
    return false;
  if (
    key.alg === null &&
    couldUseRefused &&
    aRefusedAlgorithmMayWork(change, context, cohort, key, uv)
  )
    return true;
  if (!change.incidents.length) return false;
  if (
    change.incidents.some(
      (incident) => incidentMembership(incident.selector, key) !== false,
    )
  )
    return true;
  const lineage = credentialLineage(row, find, evidence, context, key);
  return change.incidents.some(
    (incident) =>
      incidentLineageMembership(incident, lineage, context.now) !== false,
  );
}

function methodExposed(
  row: Method,
  exposure: RefusalExposure,
  context: AssessmentContext,
  uv: Uv,
): boolean {
  const { change, couldUseRefused, cohort } = exposure;
  return (
    (opaqueDependencies(row) &&
      (change.incidents.length > 0 ||
        (couldUseRefused &&
          (uv !== false ||
            aRefusedAlgorithmMayWork(
              change,
              context,
              cohort,
              undefined,
              uv,
            ))))) ||
    row.algorithms?.some(
      (alg) =>
        (change.refused.has(alg) &&
          mayAuthenticate(alg, context, cohort, undefined, uv)) ||
        change.incidents.some(
          (incident) =>
            incidentMembership(incident.selector, algorithmKey(alg)) !== false,
        ),
    ) === true
  );
}

export function* evaluatePaths(
  bundle: AccountBundle,
  evidence: EvidenceLookup,
  context: AssessmentContext,
  exposure?: RefusalExposure,
): Iterable<PathEvaluation> {
  let bySubject: ReadonlyMap<string, Credential> | undefined;
  function find(subject: string) {
    if (!bySubject) {
      const indexed = new Map<string, Credential>();
      for (const row of bundle.credentials) indexed.set(row.credential, row);
      bySubject = indexed;
    }
    return bySubject.get(subject);
  }
  for (const row of bundle.credentials) {
    if (row.rp !== bundle.account.rp || row.account !== bundle.account.account)
      continue;
    const kind =
      row.alg === null
        ? "credential-unknown"
        : context.policy.document.targets.includes(row.alg)
          ? "target"
          : "other";
    const outcome = credentialOutcome(
      bundle,
      row,
      evidence,
      context,
      find,
      exposure,
    );
    yield {
      pathType: "credential",
      kind,
      subject: row.credential,
      ...outcome,
    };
  }
  for (const row of bundle.methods) {
    if (row.rp !== bundle.account.rp || row.account !== bundle.account.account)
      continue;
    const kind = row.kind === "direct" ? "other" : "recovery";
    const outcome = methodOutcome(bundle, row, evidence, context, exposure);
    yield {
      pathType: "method",
      kind,
      subject: row.method,
      ...outcome,
    };
  }
}
