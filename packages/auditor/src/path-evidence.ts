import { matchesCredential } from "@latchmap/core/inventory-model";
import { policyInstant } from "@latchmap/core/policy-history";
import type {
  Credential,
  Evidence,
  EvidenceLookup,
  Method,
} from "./inventory-input.ts";

type Environment = Evidence["scope"]["environment"];
type Outcome = "yes" | "no" | "unknown";
type Fact = { readonly status: Outcome; readonly reason: string };
type TimedFact = Fact & { readonly at: number };

function matchesDimension<T extends string | number>(
  a: T | null | { readonly state: "not-applicable" },
  b: T | null | { readonly state: "not-applicable" },
) {
  return (
    a === b ||
    (a !== null && b !== null && typeof a === "object" && typeof b === "object")
  );
}

function local(record: Evidence, modeled: boolean) {
  return (
    record.class === "observed" ||
    record.class === "imported-account-fact" ||
    (modeled && record.class === "modeled-outcome")
  );
}

export function credentialScope(
  row: Credential,
  record: Evidence,
  modeled: boolean,
) {
  return (
    local(record, modeled) &&
    record.scope.rp === row.rp &&
    record.subject === row.credential &&
    (record.class === "modeled-outcome"
      ? record.account === row.account &&
        record.scope.environment === row.environment
      : record.account === undefined || record.account === row.account) &&
    typeof record.scope.environment === "string" &&
    matchesCredential(record, row)
  );
}

/** An unrecorded dimension is not an assertion of a different algorithm. */
export function evidenceForAlgorithm(
  evidence: readonly Evidence[],
  alg: number | null,
): readonly Evidence[] {
  const matches = (record: Evidence) =>
    record.scope.alg === null || record.scope.alg === alg;
  return evidence.every(matches) ? evidence : evidence.filter(matches);
}

export function methodScope(row: Method, record: Evidence, modeled: boolean) {
  return (
    local(record, modeled) &&
    record.scope.rp === row.rp &&
    record.subject === row.method &&
    record.account === row.account &&
    (record.class !== "modeled-outcome" ||
      typeof record.scope.environment === "string") &&
    record.scope.alg !== null &&
    typeof record.scope.alg === "object"
  );
}

export function linkedEvidence<
  Row extends { readonly evidence: readonly string[] },
>(
  row: Row,
  evidence: EvidenceLookup,
  inScope: (row: Row, record: Evidence, modeled: boolean) => boolean,
  modeled: boolean,
): readonly Evidence[] {
  const linked: Evidence[] = [];
  for (const id of row.evidence) {
    const record = evidence.get(id);
    if (record && inScope(row, record, modeled)) linked.push(record);
  }
  return linked;
}

function supportsClaim(record: Evidence, claim: string) {
  return (
    record.claim === claim &&
    ((record.subtype !== "server-only" && record.subtype !== "storage-only") ||
      claim === "persist-credential" ||
      claim === "approve-method")
  );
}

export function latestFact(
  evidence: readonly Evidence[],
  claim: string,
  now: number,
  matches?: (record: Evidence) => boolean,
  from = -Infinity,
  before = Infinity,
): TimedFact {
  let at = -Infinity;
  let positive = false;
  let negative = false;
  let inconclusive = false;
  let expired = false;
  let stalePositive = false;
  let staleOther = false;
  for (const record of evidence) {
    if (!supportsClaim(record, claim) || (matches && !matches(record)))
      continue;
    const time = policyInstant(record.at);
    if (!(time >= from && time <= now && time < before && time >= at)) continue;
    if (time > at) {
      at = time;
      positive = false;
      negative = false;
      inconclusive = false;
      expired = false;
      stalePositive = false;
      staleOther = false;
    }
    const end =
      record.expiresAt === null ? Infinity : policyInstant(record.expiresAt);
    if (!(end > now)) {
      expired = true;
      if (record.outcome === "positive" && end > time) stalePositive = true;
      else staleOther = true;
    } else if (record.outcome === "positive") positive = true;
    else if (record.outcome === "negative") negative = true;
    else inconclusive = true;
  }
  if ((positive && (negative || inconclusive)) || (negative && inconclusive))
    return { at, status: "unknown", reason: "CONFLICTING_EVIDENCE" };
  if (positive) return { at, status: "yes", reason: "SUPPORTED_EVIDENCE" };
  if (negative) return { at, status: "no", reason: "NEGATIVE_EVIDENCE" };
  if (inconclusive)
    return { at, status: "unknown", reason: "INCONCLUSIVE_EVIDENCE" };
  return {
    at,
    status: "unknown",
    reason:
      stalePositive && !staleOther
        ? "EXPIRED_POSITIVE_EVIDENCE"
        : expired
          ? "STALE_EVIDENCE"
          : "MISSING_EVIDENCE",
  };
}

export function environmentMatches(environment: Environment) {
  return (record: Evidence) =>
    matchesDimension(environment, record.scope.environment);
}

export function positiveWitness(record: Evidence, claim: string, at: number) {
  return (
    supportsClaim(record, claim) &&
    record.outcome === "positive" &&
    policyInstant(record.at) === at
  );
}

export function currentWitness(record: Evidence, now: number) {
  return record.expiresAt === null || policyInstant(record.expiresAt) > now;
}

export function companion(
  record: Evidence,
  claim: "user-verification" | "phishing-resistance",
  evidence: readonly Evidence[],
  now: number,
): boolean | null {
  if (record.account === undefined || record.artifactDigest === null)
    return null;
  const modeled = record.class === "modeled-outcome";
  const fact = latestFact(
    evidence,
    claim,
    now,
    (item) =>
      item.artifactDigest === record.artifactDigest &&
      item.source === record.source &&
      item.at === record.at &&
      (item.class === "modeled-outcome") === modeled &&
      item.account === record.account &&
      matchesDimension(item.scope.alg, record.scope.alg) &&
      matchesDimension(item.scope.environment, record.scope.environment),
  );
  return fact.status === "yes" ? true : fact.status === "no" ? false : null;
}
