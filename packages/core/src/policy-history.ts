import { knownKeyRules } from "./capabilities.ts";
import {
  policyActions,
  type KeySelector,
  type PolicyContext,
  type PolicyDigests,
  type PolicyDocument,
  type PolicyIncident,
  type PolicyKey,
  type PolicyLineage,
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

const monthOffsets = [
  0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365,
];

function digit(value: string, index: number): number {
  const code = value.charCodeAt(index) - 48;
  return code >= 0 && code <= 9 ? code : NaN;
}

function pair(value: string, index: number): number {
  return digit(value, index) * 10 + digit(value, index + 1);
}

function leapYearsBefore(year: number): number {
  const previous = year - 1;
  return (
    Math.floor(previous / 4) -
    Math.floor(previous / 100) +
    Math.floor(previous / 400)
  );
}

const epochLeapYears = leapYearsBefore(1970);

const recentInstants = new Map<string, number>();
const maxRecentInstants = 256;

/** UTC milliseconds, or NaN for an invalid or ambiguous instant. */
export function policyInstant(value: string): number {
  if (value.length > 24) return NaN;
  const stored = recentInstants.get(value);
  if (stored !== undefined) return stored;

  const instant = parsePolicyInstant(value);
  if (Number.isFinite(instant)) {
    if (recentInstants.size === maxRecentInstants) recentInstants.clear();
    // The stored key must not retain a much larger input string.
    recentInstants.set(JSON.stringify(value).slice(1, -1), instant);
  }
  return instant;
}

function parsePolicyInstant(value: string): number {
  const { length } = value;
  if (
    (length !== 20 && (length < 22 || length > 24 || value[19] !== ".")) ||
    value[length - 1] !== "Z" ||
    value[4] !== "-" ||
    value[7] !== "-" ||
    value[10] !== "T" ||
    value[13] !== ":" ||
    value[16] !== ":"
  )
    return NaN;
  const year = pair(value, 0) * 100 + pair(value, 2);
  const month = pair(value, 5);
  const day = pair(value, 8);
  const hour = pair(value, 11);
  const minute = pair(value, 14);
  const second = pair(value, 17);
  const first = monthOffsets[month - 1];
  const next = monthOffsets[month];
  if (
    first === undefined ||
    next === undefined ||
    !(year >= 0 && day >= 1 && hour <= 23 && minute <= 59 && second <= 59)
  )
    return NaN;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day > next - first + Number(leap && month === 2)) return NaN;
  const days =
    (year - 1970) * 365 +
    leapYearsBefore(year) -
    epochLeapYears +
    first +
    Number(leap && month > 2) +
    day -
    1;
  const whole = ((days * 24 + hour) * 60 + minute) * 60 + second;
  if (length === 20) return whole * 1000;
  const ms =
    digit(value, 20) * 100 +
    (length >= 23 ? digit(value, 21) * 10 : 0) +
    (length === 24 ? digit(value, 22) : 0);
  return whole * 1000 + ms;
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
    (selector.curve === null || rule.curve === selector.curve)
  );
}

const knownAlgorithmIds = Object.keys(knownKeyRules).map(Number);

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
  if (selector.kind === "algorithm") {
    if (!key) return null;
    if (key.alg !== null) return key.alg === selector.alg;
    if (contradictoryPolicyKey(key)) return null;
    return contradictoryPolicyKey({ ...key, alg: selector.alg }) ? false : null;
  }
  if (!key || contradictoryPolicyKey(key)) return null;
  if (key.alg !== null && coversAlgorithm(selector, key.alg)) return true;
  // Partial and unresolved aliases need key parameters, not just an ID.
  if (key.type === null) return null;
  if (key.type !== selector.keyType) return false;
  if (selector.curve === null) return true;
  return key.curve === null ? null : key.curve === selector.curve;
}

function inSuspectWindow(
  member: boolean | null,
  usedAt: number,
  since: number | null,
  asOf: number,
): boolean | null {
  if (member === false) return false;
  if (!Number.isFinite(usedAt) || usedAt > asOf || since === null) return null;
  return usedAt < since ? false : member;
}

function suspectStart(incident: PolicyIncident) {
  return incident.suspectedSince === null
    ? null
    : policyInstant(incident.suspectedSince);
}

export function incidentLineageMembership(
  incident: PolicyIncident,
  lineage: PolicyLineage,
  asOf: number,
): boolean | null {
  const since = suspectStart(incident);
  let gap = !lineage.complete;
  for (const link of lineage.links) {
    const member = inSuspectWindow(
      incidentMembership(incident.selector, link.key),
      link.at === null ? NaN : policyInstant(link.at),
      since,
      asOf,
    );
    if (member === true) return true;
    if (member === null) gap = true;
  }
  return gap ? null : false;
}

function start(r: Restriction) {
  return r.from === null ? -Infinity : policyInstant(r.from);
}
function end(r: Restriction) {
  return r.until === null ? Infinity : policyInstant(r.until);
}

type WindowAction = "register" | "proof" | "authenticate" | "enroll-authority";
const afterLastInstant = Date.UTC(10000, 0, 1);

function lastOpportunity(
  revision: PolicyRevision,
  alg: number,
  action: WindowAction,
  cohort: string | null,
  from: number,
  until: number,
  overlaps?: (from: number, until: number) => boolean,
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
    const lo = Math.max(from, start(rule));
    const hi = Math.min(until, end(rule));
    if (lo < hi && (!overlaps || overlaps(lo, hi)))
      latest = Math.max(latest, hi - 1);
  }
  if (restricted) return latest;
  return overlaps && !overlaps(from, until) ? -Infinity : until - 1;
}

function revisionEnd(doc: PolicyDocument, index: number): number {
  const next = doc.revisions[index + 1];
  return next ? policyInstant(next.effective) : afterLastInstant;
}

function proofDeadline(
  doc: PolicyDocument,
  alg: number,
  cohort: string | null,
  cutoff: number,
): number {
  let authentication = -Infinity;
  let latestProof = -Infinity;
  doc.revisions.findLast((revision, index) => {
    const from = policyInstant(revision.effective);
    if (!revision.authenticate.includes(alg) || from >= cutoff) return false;
    const until = Math.min(cutoff, revisionEnd(doc, index));
    authentication = Math.max(
      authentication,
      lastOpportunity(revision, alg, "authenticate", cohort, from, until),
    );
    latestProof = lastOpportunity(
      revision,
      alg,
      "proof",
      cohort,
      from,
      Math.min(until, authentication + 1),
    );
    return latestProof !== -Infinity;
  });
  return latestProof;
}

function candidateCohorts(
  doc: PolicyDocument,
  alg: number,
  includeEnrollment: boolean,
) {
  // The unlisted class is possible only where no rule requires a named cohort.
  const candidates = new Set<string | null>([null]);
  for (const revision of doc.revisions) {
    if (
      includeEnrollment &&
      revision.register.includes(alg) &&
      revision.eligibleCohorts
    )
      for (const cohort of revision.eligibleCohorts) candidates.add(cohort);
    for (const rule of revision.restrictions) {
      if (!rule.cohorts) continue;
      if (
        (rule.alg === alg &&
          (rule.actions.includes("proof") ||
            rule.actions.includes("authenticate") ||
            (includeEnrollment && rule.actions.includes("register")))) ||
        (includeEnrollment &&
          revision.authenticate.includes(rule.alg) &&
          rule.actions.includes("enroll-authority"))
      )
        for (const cohort of rule.cohorts) candidates.add(cohort);
    }
  }
  return candidates;
}

/** A registration must leave a proof and sign-in path for the key and its enrollment lineage. */
export function registrationHasProofPath(
  doc: PolicyDocument,
  { key, cohort, authority, authorizer }: PolicyContext,
  at: number,
): boolean | null {
  const alg = key?.alg;
  if (alg == null || !authorizer) return null;
  let supportedUntil = afterLastInstant;
  let uncertainUntil = afterLastInstant;
  for (const incident of doc.incidents) {
    const member = incidentMembership(incident.selector, key);
    const enrollment = inSuspectWindow(
      incidentMembership(incident.selector, authorizer.key),
      at,
      suspectStart(incident),
      at,
    );
    const prior = incidentLineageMembership(incident, authority, at);
    const inherited = incidentLineageMembership(
      incident,
      authorizer.authority,
      at,
    );
    if (
      member === false &&
      enrollment === false &&
      prior === false &&
      inherited === false
    )
      continue;
    const effective = policyInstant(incident.effective);
    if (
      member === true ||
      enrollment === true ||
      prior === true ||
      inherited === true
    ) {
      supportedUntil = effective;
      break;
    }
    uncertainUntil = Math.min(uncertainUntil, effective);
  }
  const deadline = proofDeadline(doc, alg, cohort, supportedUntil);
  if (deadline > at) {
    if (supportedUntil <= uncertainUntil) return true;
    return proofDeadline(doc, alg, cohort, uncertainUntil) > at ? true : null;
  }
  if (cohort === null) {
    for (const possible of candidateCohorts(doc, alg, false)) {
      if (
        possible !== null &&
        proofDeadline(doc, alg, possible, supportedUntil) > at
      )
        return null;
    }
  }
  return false;
}

function enrollmentCutoff(
  doc: PolicyDocument,
  authorizer: number,
  at: number,
  until: number,
): number {
  for (const incident of doc.incidents) {
    const effective = policyInstant(incident.effective);
    if (effective >= until) break;
    if (
      coversAlgorithm(incident.selector, authorizer) &&
      inSuspectWindow(true, at, suspectStart(incident), at) !== false
    )
      return effective;
  }
  return until;
}

function targetIssue(
  doc: PolicyDocument,
  cutoffByAlgorithm: ReadonlyMap<number, number>,
): PolicyIssue | null {
  const viable = new Map<number, Set<number>>();
  let firstMissing = -1;
  for (const [targetIndex, alg] of doc.targets.entries()) {
    const cutoff = cutoffByAlgorithm.get(alg) ?? afterLastInstant;
    const pending = new Set<number>();
    for (const [i, revision] of doc.revisions.entries())
      if (revision.register.includes(alg)) pending.add(i);
    if (!pending.size) {
      if (firstMissing < 0) firstMissing = targetIndex;
      continue;
    }
    let reachable = false;
    for (const cohort of candidateCohorts(doc, alg, true)) {
      if (!pending.size) break;
      const proof = proofDeadline(doc, alg, cohort, cutoff);
      if (proof === -Infinity) continue;
      for (const [i, revision] of doc.revisions.entries()) {
        if (
          !pending.has(i) ||
          (revision.eligibleCohorts !== null &&
            (cohort === null || !revision.eligibleCohorts.includes(cohort)))
        )
          continue;
        const from = policyInstant(revision.effective);
        const until = Math.min(revisionEnd(doc, i), proof);
        const register = lastOpportunity(
          revision,
          alg,
          "register",
          cohort,
          from,
          until,
          (lo, hi) =>
            revision.authenticate.some(
              (authorizer) =>
                lastOpportunity(
                  revision,
                  authorizer,
                  "enroll-authority",
                  cohort,
                  lo,
                  Math.min(
                    hi,
                    cutoffByAlgorithm.get(authorizer) ?? afterLastInstant,
                  ),
                  (earliest) => {
                    const until = enrollmentCutoff(
                      doc,
                      authorizer,
                      earliest,
                      cutoff,
                    );
                    return (
                      (until === cutoff
                        ? proof
                        : proofDeadline(doc, alg, cohort, until)) > earliest
                    );
                  },
                ) !== -Infinity,
            ),
        );
        if (register === -Infinity) continue;
        reachable = true;
        pending.delete(i);
        const listed = viable.get(i);
        if (listed) listed.add(alg);
        else viable.set(i, new Set([alg]));
      }
    }
    if (!reachable && firstMissing < 0) firstMissing = targetIndex;
  }
  for (const [i, revision] of doc.revisions.entries()) {
    if (revision.mode !== "ordinary") continue;
    const listed = viable.get(i);
    if (!listed) return issue("POLICY_CONFLICT", "revisions", i, "register");
    const missing = revision.register.findIndex((alg) => !listed.has(alg));
    if (missing >= 0)
      return issue("POLICY_CONFLICT", "revisions", i, "register", missing);
  }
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
    const identities = s.kind === "algorithm" ? [s.alg] : knownAlgorithmIds;
    for (const alg of identities) {
      if (coversAlgorithm(s, alg) && !cutoffByAlgorithm.has(alg))
        cutoffByAlgorithm.set(alg, at);
    }
  }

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
  return ordinary ? targetIssue(doc, cutoffByAlgorithm) : null;
}
