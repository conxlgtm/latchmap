import { knownKeyRules } from "./capabilities.ts";
import {
  policyActions,
  type KeySelector,
  type PolicyDigests,
  type PolicyDocument,
  type PolicyKey,
  type PolicyRevision,
  type Restriction,
} from "./policy-types.ts";

type Path = readonly (string | number)[];
export interface PolicyIssue {
  readonly code: string;
  readonly path: Path;
}

function issue(code: string, ...path: Path): PolicyIssue {
  return { code, path };
}

/** UTC milliseconds, or NaN for an invalid or ambiguous instant. */
export function policyInstant(value: string): number {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) {
    return NaN;
  }
  const at = Date.parse(value);
  const canonical = `${value.slice(0, 19)}.${value.slice(20, -1).padEnd(3, "0")}Z`;
  return Number.isFinite(at) && new Date(at).toISOString() === canonical
    ? at
    : NaN;
}

const alias = (s: string) => /^[A-Za-z0-9_-]{1,96}$/.test(s);
const algId = (n: number) =>
  Number.isInteger(n) && n >= -(2 ** 31) && n < 2 ** 31;

function list<T>(
  values: readonly T[],
  valid: (value: T) => boolean,
  path: Path,
): PolicyIssue | null {
  const seen = new Set<T>();
  for (const [i, value] of values.entries()) {
    if (!valid(value)) return issue("INVALID_DOCUMENT", ...path, i);
    if (seen.has(value)) return issue("DUPLICATE_REFERENCE", ...path, i);
    seen.add(value);
  }
  return null;
}

function ids(entries: readonly { id: string }[], field: string) {
  const seen = new Set<string>();
  for (const [i, { id }] of entries.entries()) {
    if (!alias(id)) return issue("INVALID_DOCUMENT", field, i, "id");
    if (seen.has(id)) return issue("DUPLICATE_REFERENCE", field, i, "id");
    seen.add(id);
  }
  return null;
}

function cohorts(values: readonly string[] | null, path: Path) {
  if (values === null) return null;
  return values.length
    ? list(values, alias, path)
    : issue("POLICY_CONFLICT", ...path);
}

function intersects<T>(a: readonly T[] | null, b: readonly T[] | null) {
  return a === null || b === null || a.some((x) => b.includes(x));
}

function selectorIssue(s: KeySelector, path: Path) {
  if (s.kind === "algorithm") {
    return algId(s.alg) ? null : issue("INVALID_NUMBER", ...path, "alg");
  }
  if (s.curve !== null && (s.keyType === "RSA" || !alias(s.curve))) {
    return issue("POLICY_CONFLICT", ...path, "curve");
  }
  if (!s.algorithms.length)
    return issue("POLICY_CONFLICT", ...path, "algorithms");
  for (const field of ["algorithms", "unresolvedAlgorithms"] as const) {
    const error = list(s[field], algId, [...path, field]);
    if (error) return error;
  }
  if (intersects(s.algorithms, s.unresolvedAlgorithms)) {
    return issue("POLICY_CONFLICT", ...path, "unresolvedAlgorithms");
  }
  for (const [id, rule] of Object.entries(knownKeyRules)) {
    const covered = s.algorithms.includes(Number(id));
    const possible =
      rule.type === s.keyType &&
      (s.curve === null || rule.curve === undefined || rule.curve === s.curve);
    if (covered && !possible)
      return issue("POLICY_CONFLICT", ...path, "algorithms");
    if (possible && !covered && !s.unresolvedAlgorithms.includes(Number(id))) {
      return issue("POLICY_CONFLICT", ...path, "unresolvedAlgorithms");
    }
  }
  return null;
}

function coversAlgorithm(selector: KeySelector, alg: number): boolean {
  if (selector.kind === "algorithm") return selector.alg === alg;
  const rule = knownKeyRules[alg];
  return (
    rule?.type === selector.keyType &&
    (selector.curve === null || rule.curve === selector.curve) &&
    selector.algorithms.includes(alg)
  );
}

export function contradictoryPolicyKey(key: PolicyKey | null): boolean {
  if (!key) return false;
  const rule = key.alg === null ? undefined : knownKeyRules[key.alg];
  const type = key.type ?? rule?.type;
  return (
    (key.type !== null && rule !== undefined && key.type !== rule.type) ||
    (key.curve !== null &&
      (type === "RSA" ||
        (rule?.curve !== undefined && key.curve !== rule.curve))) ||
    ((type === "EC2" || type === "OKP") &&
      (key.modulusBits !== null || key.exponent !== null)) ||
    (key.modulusBits !== null &&
      rule?.minBits !== undefined &&
      key.modulusBits < rule.minBits)
  );
}

export function incidentMembership(
  selector: KeySelector,
  key: PolicyKey | null,
): true | false | null {
  if (selector.kind === "algorithm")
    return key?.alg == null ? null : key.alg === selector.alg;
  if (!key || contradictoryPolicyKey(key)) return null;
  if (key.alg !== null && coversAlgorithm(selector, key.alg)) return true;
  // Partial and unresolved aliases need key parameters, not just an ID.
  if (key.type === null) return null;
  if (key.type !== selector.keyType) return false;
  if (selector.curve === null) return true;
  return key.curve === null ? null : key.curve === selector.curve;
}

function start(r: Restriction) {
  return r.from === null ? -Infinity : policyInstant(r.from);
}
function end(r: Restriction) {
  return r.until === null ? Infinity : policyInstant(r.until);
}

type TargetAction = "register" | "proof" | "authenticate";
type TimedRevision = readonly [
  index: number,
  revision: PolicyRevision,
  from: number,
];
const targetActions: readonly TargetAction[] = [
  "register",
  "proof",
  "authenticate",
];
const afterLastInstant = Date.UTC(10000, 0, 1);

function lastOpportunity(
  revision: PolicyRevision,
  alg: number,
  action: TargetAction,
  cohort: string | null,
  from: number,
  until: number,
): number {
  if (from >= until) return -Infinity;
  let restricted = false;
  let latest = -Infinity;
  for (const rule of revision.restrictions) {
    if (rule.alg !== alg || !rule.actions.includes(action)) continue;
    restricted = true;
    if (
      rule.cohorts !== null &&
      (cohort === null || !rule.cohorts.includes(cohort))
    )
      continue;
    const hi = Math.min(until, end(rule));
    if (Math.max(from, start(rule)) < hi) latest = Math.max(latest, hi - 1);
  }
  return restricted ? latest : until - 1;
}

function targetIssue(
  doc: PolicyDocument,
  newestFirst: readonly TimedRevision[],
  cutoffByAlgorithm: ReadonlyMap<number, number>,
): PolicyIssue | null {
  const offered = new Set<number>();
  let firstMissing = -1;
  for (const [targetIndex, alg] of doc.targets.entries()) {
    // Null represents every cohort not named by a relevant predicate.
    const candidates = new Set<string | null>([null]);
    for (const revision of doc.revisions) {
      if (revision.register.includes(alg) && revision.eligibleCohorts)
        for (const cohort of revision.eligibleCohorts) candidates.add(cohort);
      for (const rule of revision.restrictions)
        if (
          rule.alg === alg &&
          rule.cohorts &&
          targetActions.some((action) => rule.actions.includes(action))
        )
          for (const cohort of rule.cohorts) candidates.add(cohort);
    }
    let reachable = false;
    const cutoff = cutoffByAlgorithm.get(alg) ?? afterLastInstant;
    for (const cohort of candidates) {
      let authentication = -Infinity;
      let proof = -Infinity;
      let until = cutoff;
      // Later opportunities can confirm a registration under an earlier revision.
      for (const [i, revision, from] of newestFirst) {
        if (revision.authenticate.includes(alg)) {
          authentication = Math.max(
            authentication,
            lastOpportunity(revision, alg, "authenticate", cohort, from, until),
          );
          proof = Math.max(
            proof,
            lastOpportunity(
              revision,
              alg,
              "proof",
              cohort,
              from,
              Math.min(until, authentication + 1),
            ),
          );
        }
        if (
          revision.register.includes(alg) &&
          (revision.eligibleCohorts === null ||
            (cohort !== null && revision.eligibleCohorts.includes(cohort))) &&
          lastOpportunity(
            revision,
            alg,
            "register",
            cohort,
            from,
            Math.min(until, proof),
          ) !== -Infinity
        ) {
          reachable = true;
          offered.add(i);
        }
        until = Math.min(until, from);
      }
    }
    if (!reachable && firstMissing === -1) firstMissing = targetIndex;
  }
  const closed = doc.revisions.findIndex(
    (revision, i) => revision.mode === "ordinary" && !offered.has(i),
  );
  if (closed >= 0)
    return issue("POLICY_CONFLICT", "revisions", closed, "register");
  return firstMissing < 0
    ? null
    : issue("POLICY_CONFLICT", "targets", firstMissing);
}

/** Check interactions in a structurally typed policy. Digest functions come from the caller. */
export function checkPolicyDocument(
  doc: PolicyDocument,
  digests: PolicyDigests,
): PolicyIssue | null {
  if (!alias(doc.rp)) return issue("INVALID_DOCUMENT", "rp");
  if (!doc.sources.length) return issue("POLICY_CONFLICT", "sources");
  for (const field of ["sources", "targets"] as const) {
    const error = list(doc[field], algId, [field]);
    if (error) return error;
  }
  if (intersects(doc.sources, doc.targets))
    return issue("POLICY_CONFLICT", "targets");
  for (const field of ["profiles", "revisions", "incidents"] as const) {
    if (field !== "incidents" && !doc[field].length)
      return issue("INVALID_DOCUMENT", field);
    const error = ids(doc[field], field);
    if (error) return error;
  }
  for (const [i, profile] of doc.profiles.entries()) {
    for (const action of policyActions) {
      const age = profile.requirements[action].maxAgeMs;
      if (!Number.isSafeInteger(age) || age <= 0) {
        return issue(
          "INVALID_LIMIT",
          "profiles",
          i,
          "requirements",
          action,
          "maxAgeMs",
        );
      }
    }
  }

  const cutoffByAlgorithm = new Map<number, number>();
  let previous = -Infinity;
  for (const [i, incident] of doc.incidents.entries()) {
    const path = ["incidents", i];
    const at = policyInstant(incident.effective);
    if (Number.isNaN(at)) return issue("INVALID_UTC", ...path, "effective");
    if (at <= previous)
      return issue("INVALID_CHRONOLOGY", ...path, "effective");
    previous = at;
    if (incident.suspectedSince !== null) {
      const since = policyInstant(incident.suspectedSince);
      if (Number.isNaN(since))
        return issue("INVALID_UTC", ...path, "suspectedSince");
      if (since > at)
        return issue("INVALID_CHRONOLOGY", ...path, "suspectedSince");
    }
    if (
      !incident.rationale.trim() ||
      !incident.rationale.isWellFormed() ||
      [...incident.rationale].length > 256
    ) {
      return issue("INVALID_DOCUMENT", ...path, "rationale");
    }
    const prior = doc.incidents[i - 1];
    if (
      incident.priorDigest !== (prior ? digests.incident(doc.rp, prior) : null)
    ) {
      return issue("HISTORY_DIVERGED", ...path, "priorDigest");
    }
    const s = incident.selector;
    const error = selectorIssue(s, [...path, "selector"]);
    if (error) return error;
    for (const alg of s.kind === "algorithm" ? [s.alg] : s.algorithms) {
      if (coversAlgorithm(s, alg) && !cutoffByAlgorithm.has(alg))
        cutoffByAlgorithm.set(alg, at);
    }
  }

  const timeline: TimedRevision[] = [];
  let ordinary = false;
  previous = -Infinity;
  for (const [i, r] of doc.revisions.entries()) {
    const path = ["revisions", i];
    const at = policyInstant(r.effective);
    if (Number.isNaN(at)) return issue("INVALID_UTC", ...path, "effective");
    if (at <= previous)
      return issue("INVALID_CHRONOLOGY", ...path, "effective");
    previous = at;
    timeline.push([i, r, at]);
    for (const field of [
      "register",
      "authenticate",
      "deprecatedForRegistration",
      "distrust",
    ] as const) {
      const error = list(r[field], algId, [...path, field]);
      if (error) return error;
    }
    const error = cohorts(r.eligibleCohorts, [...path, "eligibleCohorts"]);
    if (error) return error;
    if ((r.mode === "ordinary") !== r.register.length > 0) {
      return issue("POLICY_CONFLICT", ...path, "register");
    }
    ordinary ||= r.mode === "ordinary";
    if (
      r.distrust.some((a) => (cutoffByAlgorithm.get(a) ?? Infinity) > at) ||
      doc.revisions[i - 1]?.distrust.some((a) => !r.distrust.includes(a))
    ) {
      return issue("POLICY_CONFLICT", ...path, "distrust");
    }
    for (const field of ["register", "authenticate"] as const) {
      for (const [j, alg] of r[field].entries()) {
        if (
          (cutoffByAlgorithm.get(alg) ?? Infinity) <= at ||
          (field === "register" &&
            (!doc.targets.includes(alg) ||
              r.deprecatedForRegistration.includes(alg)))
        ) {
          return issue("POLICY_CONFLICT", ...path, field, j);
        }
      }
    }
    for (const [j, rule] of r.restrictions.entries()) {
      const p = [...path, "restrictions", j];
      if (!algId(rule.alg)) return issue("INVALID_NUMBER", ...p, "alg");
      if (!rule.actions.length)
        return issue("INVALID_DOCUMENT", ...p, "actions");
      const e =
        list(rule.actions, (a) => policyActions.includes(a), [
          ...p,
          "actions",
        ]) ?? cohorts(rule.cohorts, [...p, "cohorts"]);
      if (e) return e;
      const lo = start(rule);
      const hi = end(rule);
      if (Number.isNaN(lo)) return issue("INVALID_UTC", ...p, "from");
      if (Number.isNaN(hi)) return issue("INVALID_UTC", ...p, "until");
      if (lo >= hi) return issue("INVALID_CHRONOLOGY", ...p, "until");
      if (
        rule.cohorts === null &&
        rule.from === null &&
        rule.until === null &&
        !rule.requireUV
      ) {
        return issue("POLICY_CONFLICT", ...p);
      }
      for (const [k, other] of r.restrictions.entries()) {
        if (k === j) break;
        if (
          other.alg === rule.alg &&
          intersects(other.actions, rule.actions) &&
          intersects(other.cohorts, rule.cohorts) &&
          start(other) < hi &&
          lo < end(other)
        ) {
          return issue("POLICY_CONFLICT", ...p);
        }
      }
    }
  }
  return ordinary
    ? targetIssue(doc, timeline.reverse(), cutoffByAlgorithm)
    : null;
}
