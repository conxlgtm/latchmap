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
  Method,
} from "./inventory-input.ts";
import {
  companion,
  credentialScope,
  currentWitness,
  environmentMatches,
  latestFact,
  linkedEvidence,
  methodScope,
  positiveWitness,
} from "./path-evidence.ts";

export interface AssessmentContext {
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
  readonly kind: "target" | "other" | "recovery" | "credential-unknown";
  readonly status: "yes" | "no" | "unknown";
  readonly reason: string;
  readonly subject: string;
  readonly candidates?: CredentialCandidates;
  readonly refusalExposure?: true;
}

type Outcome = Pick<PathEvaluation, "status" | "reason">;
type CredentialCandidates = {
  readonly target: boolean;
  readonly other: boolean;
};
type CredentialOutcome = Outcome & {
  readonly candidates?: CredentialCandidates;
};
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

function keyFor(row: Credential): PolicyKey {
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
  records: ReadonlyMap<string, Evidence>,
  now: number,
): boolean {
  if (row.authority?.kind !== "independent") return false;
  const witness = records.get(row.authority.evidence);
  const at = policyInstant(row.authority.at);
  if (
    !witness ||
    !credentialScope(row, witness) ||
    !positiveWitness(witness, "independent-authority", at) ||
    !currentWitness(witness, now)
  )
    return false;
  // The authority field itself is a validated evidence link.
  const linked = linkedEvidence(row, records, credentialScope);
  const evidence = row.evidence.includes(witness.id)
    ? linked
    : [...linked, witness];
  const independence = latestFact(
    evidence,
    "independent-authority",
    now,
    environmentMatches(witness.scope.environment),
  );
  return independence.status === "yes" && independence.at === at;
}

function credentialLineage(
  row: Credential,
  find: (subject: string) => Credential | undefined,
  evidence: ReadonlyMap<string, Evidence>,
  now: number,
): PolicyLineage {
  const links: Link[] = [];
  const request = { rp: row.rp, account: row.account, subject: row.credential };
  let current = row;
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
    links.push({
      rp: ancestor.rp,
      account: ancestor.account,
      subject: ancestor.credential,
      key: keyFor(ancestor),
      at: edge.at,
    });
    current = ancestor;
  }
  return {
    ...request,
    complete: independentAuthority(current, evidence, now),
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
): boolean {
  if (
    algorithmIssue(alg, state, { action: "authenticate", cohort })?.status ===
    "no"
  )
    return false;
  const candidate = knownKey && { ...knownKey, alg };
  if (candidate && contradictoryPolicyKey(candidate)) return false;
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
  witness?: Evidence,
  evidence: readonly Evidence[] = [],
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
      at: witness?.at ?? null,
      uv: witness
        ? companion(witness, "user-verification", evidence, state.now)
        : null,
      phishingResistant: witness
        ? companion(witness, "phishing-resistance", evidence, state.now)
        : null,
      approved: request.method === "noncredential" && witness ? true : null,
      independent: request.method === "noncredential" && witness ? true : null,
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

function withProof(
  evidence: readonly Evidence[],
  claim: "assert" | "verify-method",
  at: string | null | undefined,
  now: number,
  evaluate: (witness: Evidence) => Outcome,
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
      if (latest.status !== "yes") candidate = proofIssue(latest);
      else if (latest.at !== expected)
        candidate = { status: "unknown", reason: "PROOF_TIME_MISMATCH" };
      else if (!currentWitness(witness, now)) continue;
      else candidate = evaluate(witness);
      if (candidate.status === "yes") return candidate;
      if (
        !result ||
        (candidate.status === "unknown" && result.status === "no") ||
        (candidate.status === result.status && candidate.reason < result.reason)
      )
        result = candidate;
    }
  }
  if (result) return result;
  const latest = latestFact(evidence, claim, now);
  return latest.status === "yes"
    ? { status: "unknown", reason: "PROOF_TIME_MISMATCH" }
    : proofIssue(latest);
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
  evidence: ReadonlyMap<string, Evidence>,
  state: AssessmentContext,
  find: (subject: string) => Credential | undefined,
): CredentialOutcome {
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
  const key = keyFor(row);
  const request: Request = {
    rp: row.rp,
    account: row.account,
    subject: row.credential,
    key,
    action: "authenticate",
  };
  const authority: PolicyLineage = state.incidents.length
    ? credentialLineage(row, find, evidence, state.now)
    : { ...request, complete: true, links: [] };
  if (state.incidents.length) {
    const incident = modelPath(bundle, request, authority, state);
    if (incident.status === "no") return incident;
  }
  if (contradictoryPolicyKey(key))
    return { status: "no", reason: "CONTRADICTORY_KEY" };
  const linked = linkedEvidence(row, evidence, credentialScope);
  const created =
    row.createdAt ??
    (row.authority?.kind !== "unknown" ? row.authority?.at : null);
  const from = created == null ? -Infinity : policyInstant(created);
  const negative = scopedNegative(
    linked,
    "assert",
    ["persist-credential", "reachable-credential"],
    state.now,
    from,
  );
  if (negative) return negative;
  const candidates =
    row.alg === null
      ? credentialPossibilities(state, bundle.account.cohort ?? null, key)
      : undefined;
  if (candidates && !candidates.target && !candidates.other)
    return { status: "no", reason: "NO_COMPATIBLE_ALLOWED_ALGORITHM" };
  const missingKeyFact = keyGap(row, key);
  const outcome = withProof(
    linked,
    "assert",
    row.lastAssertion,
    state.now,
    (witness) => {
      const environment = environmentMatches(witness.scope.environment);
      const policy = modelPath(
        bundle,
        request,
        authority,
        state,
        witness,
        linked,
      );
      if (policy.status === "no") return policy;
      const assertionAt = policyInstant(witness.at);
      const currentPersistence = latestFact(
        linked,
        "persist-credential",
        state.now,
        environment,
        from,
      );
      const beforeAssertion = latestFact(
        linked,
        "persist-credential",
        state.now,
        environment,
        from,
        assertionAt,
      );
      const reachable = latestFact(
        linked,
        "reachable-credential",
        state.now,
        environment,
        from,
      );
      const factGap = firstGap([currentPersistence, reachable]);
      if (factGap?.status === "no") return factGap;
      if (row.alg === null) return policy;
      if (missingKeyFact) return { status: "unknown", reason: missingKeyFact };
      if (row.persisted !== true)
        return { status: "unknown", reason: "UNKNOWN_PERSISTENCE" };
      if (row.usable !== "yes")
        return { status: "unknown", reason: "UNKNOWN_REACHABILITY" };
      if (beforeAssertion.status !== "yes")
        return {
          status: "unknown",
          reason: "PERSISTENCE_BEFORE_PROOF_UNVERIFIED",
        };
      return factGap ?? policy;
    },
  );
  return candidates && outcome.status === "unknown"
    ? { ...outcome, candidates }
    : outcome;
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
  evidence: ReadonlyMap<string, Evidence>,
  state: AssessmentContext,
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
  const linked = linkedEvidence(row, evidence, methodScope);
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
    (witness) => {
      const policy = modelPath(
        bundle,
        request,
        authority,
        state,
        witness,
        linked,
      );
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
          ? dependencyGap(
              row,
              scope,
              state,
              companion(witness, "user-verification", linked, state.now),
            )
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
  );
}

export function aRefusedAlgorithmMayWork(
  change: RefusalChange,
  context: AssessmentContext,
  cohort: string | null,
  key?: PolicyKey,
): boolean {
  for (const alg of change.refused)
    if (mayAuthenticate(alg, context, cohort, key)) return true;
  return false;
}

function credentialExposed(
  row: Credential,
  exposure: RefusalExposure,
  context: AssessmentContext,
  evidence: ReadonlyMap<string, Evidence>,
  find: (subject: string) => Credential | undefined,
): boolean {
  const { change, couldUseRefused, cohort } = exposure;
  if (row.alg !== null && change.refused.has(row.alg)) return true;
  if (!change.incidents.length && !(row.alg === null && couldUseRefused))
    return false;
  const key = keyFor(row);
  if (
    row.alg === null &&
    couldUseRefused &&
    aRefusedAlgorithmMayWork(change, context, cohort, key)
  )
    return true;
  if (!change.incidents.length) return false;
  if (
    change.incidents.some(
      (incident) => incidentMembership(incident.selector, key) !== false,
    )
  )
    return true;
  const lineage = credentialLineage(row, find, evidence, context.now);
  return change.incidents.some(
    (incident) =>
      incidentLineageMembership(incident, lineage, context.now) !== false,
  );
}

function methodExposed(
  row: Method,
  change: RefusalChange,
  couldUseRefused: boolean,
): boolean {
  return (
    (opaqueDependencies(row) &&
      (couldUseRefused || change.incidents.length > 0)) ||
    row.algorithms?.some(
      (alg) =>
        change.refused.has(alg) ||
        change.incidents.some(
          (incident) =>
            incidentMembership(incident.selector, algorithmKey(alg)) !== false,
        ),
    ) === true
  );
}

export function* evaluatePaths(
  bundle: AccountBundle,
  evidence: ReadonlyMap<string, Evidence>,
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
    const kind =
      row.alg === null
        ? "credential-unknown"
        : context.policy.document.targets.includes(row.alg)
          ? "target"
          : "other";
    const outcome = credentialOutcome(bundle, row, evidence, context, find);
    const exposed =
      exposure &&
      outcome.status === "unknown" &&
      credentialExposed(row, exposure, context, evidence, find);
    yield {
      kind,
      subject: row.credential,
      ...outcome,
      ...(exposed && { refusalExposure: true as const }),
    };
  }
  for (const row of bundle.methods) {
    const kind = row.kind === "direct" ? "other" : "recovery";
    const outcome = methodOutcome(bundle, row, evidence, context);
    const exposed =
      exposure &&
      row.kind === "direct" &&
      outcome.status === "unknown" &&
      methodExposed(row, exposure.change, exposure.couldUseRefused);
    yield {
      kind,
      subject: row.method,
      ...outcome,
      ...(exposed && { refusalExposure: true as const }),
    };
  }
}
