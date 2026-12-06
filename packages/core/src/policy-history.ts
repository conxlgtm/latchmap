import { knownKeyRules } from "./capabilities.ts";
import {
  policyActions,
  type KeySelector,
  type PolicyDigests,
  type PolicyDocument,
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

function start(r: Restriction) {
  return r.from === null ? -Infinity : policyInstant(r.from);
}
function end(r: Restriction) {
  return r.until === null ? Infinity : policyInstant(r.until);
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

  const affectedAt = new Map<number, number>();
  const confirmedAt = new Map<number, number>();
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
      if (!confirmedAt.has(alg)) confirmedAt.set(alg, at);
      if (!affectedAt.has(alg)) affectedAt.set(alg, at);
    }
    if (s.kind === "key-family") {
      for (const alg of s.unresolvedAlgorithms) {
        if (!affectedAt.has(alg)) affectedAt.set(alg, at);
      }
    }
  }

  const reachable = new Set<number>();
  let ordinary = false;
  previous = -Infinity;
  for (const [i, r] of doc.revisions.entries()) {
    const path = ["revisions", i];
    const at = policyInstant(r.effective);
    if (Number.isNaN(at)) return issue("INVALID_UTC", ...path, "effective");
    if (at <= previous)
      return issue("INVALID_CHRONOLOGY", ...path, "effective");
    previous = at;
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
    if (
      r.distrust.some((a) => (confirmedAt.get(a) ?? Infinity) > at) ||
      doc.revisions[i - 1]?.distrust.some((a) => !r.distrust.includes(a))
    ) {
      return issue("POLICY_CONFLICT", ...path, "distrust");
    }
    for (const field of ["register", "authenticate"] as const) {
      for (const [j, alg] of r[field].entries()) {
        if (
          (affectedAt.get(alg) ?? Infinity) <= at ||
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
    if (r.mode === "ordinary") {
      ordinary = true;
      const next = doc.revisions[i + 1];
      const until = next ? policyInstant(next.effective) : Infinity;
      let targetOffered = false;
      for (const alg of r.register) {
        const rules = r.restrictions.filter(
          (rule) => rule.alg === alg && rule.actions.includes("register"),
        );
        const cutoff = Math.min(until, affectedAt.get(alg) ?? Infinity);
        if (
          !rules.length ||
          rules.some(
            (rule) =>
              intersects(rule.cohorts, r.eligibleCohorts) &&
              Math.max(at, start(rule)) < Math.min(cutoff, end(rule)),
          )
        ) {
          reachable.add(alg);
          targetOffered = true;
        }
      }
      if (!targetOffered) return issue("POLICY_CONFLICT", ...path, "register");
    }
  }
  if (ordinary) {
    const i = doc.targets.findIndex((alg) => !reachable.has(alg));
    if (i >= 0) return issue("POLICY_CONFLICT", "targets", i);
  }
  return null;
}
