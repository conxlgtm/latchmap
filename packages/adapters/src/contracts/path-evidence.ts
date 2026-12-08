import type { InventoryData } from "./inventory-rows.ts";

type Evidence = InventoryData["evidence"][number];

const credentialClaims = [
  "assert",
  "register",
  "persist-credential",
  "reachable-credential",
  "independent-authority",
] as const;
type CredentialClaim = (typeof credentialClaims)[number];
const methodClaims = [
  "verify-method",
  "approve-method",
  "available-method",
  "independent-method",
] as const;
type MethodClaim = (typeof methodClaims)[number];
type PathClaim = CredentialClaim | MethodClaim;
type AssuranceClaim = "user-verification" | "phishing-resistance";
type CitedVerification = {
  proof: boolean;
} & Partial<Record<AssuranceClaim, "positive" | "adverse">>;

type PathTable = "credentials" | "methods";

export function pathSubject(table: PathTable, subject: string): string {
  return `${table}:${subject}`;
}

export function adverseSubject(record: Evidence): string | undefined {
  if (
    record.outcome === "positive" ||
    !canWitness(record) ||
    typeof record.scope.rp !== "string"
  )
    return undefined;
  if (
    record.claim === "assert" ||
    record.claim === "persist-credential" ||
    record.claim === "reachable-credential"
  )
    return pathSubject("credentials", record.subject);
  if (isAssuranceClaim(record.claim)) {
    if (record.account === undefined || record.artifactDigest === null)
      return undefined;
    const { alg } = record.scope;
    return pathSubject(
      alg !== null && typeof alg === "object" ? "methods" : "credentials",
      record.subject,
    );
  }
  if (record.account !== undefined && isMethodClaim(record.claim))
    return pathSubject("methods", record.subject);
  return undefined;
}

export function isCredentialClaim(claim: string): claim is CredentialClaim {
  return credentialClaims.some((value) => claim === value);
}

export function isMethodClaim(claim: string): claim is MethodClaim {
  return methodClaims.some((value) => claim === value);
}

export function isAssuranceClaim(claim: string): claim is AssuranceClaim {
  return claim === "user-verification" || claim === "phishing-resistance";
}

export function localRecord(record: Evidence) {
  return (
    record.class === "observed" || record.class === "imported-account-fact"
  );
}

function storageOrServerOnly(record: Evidence): boolean {
  return record.subtype === "storage-only" || record.subtype === "server-only";
}

function canWitness(record: Evidence): boolean {
  return (
    localRecord(record) &&
    (!storageOrServerOnly(record) ||
      record.claim === "persist-credential" ||
      record.claim === "register" ||
      record.claim === "approve-method")
  );
}

export function supports(
  record: Evidence,
  rp: string,
  subject: string,
  claim: PathClaim,
) {
  return (
    canWitness(record) &&
    record.outcome === "positive" &&
    record.claim === claim &&
    record.scope.rp === rp &&
    record.subject === subject
  );
}

function dimension(value: Evidence["scope"]["environment" | "alg"]) {
  return value === null ? "" : typeof value === "object" ? "!" : value;
}

function claimScope(record: Evidence): string {
  const { environment, alg } = record.scope;
  return `${record.claim}:${dimension(environment)}:${dimension(alg)}`;
}

function verificationScope(record: Evidence): string | undefined {
  const { account, source, at, artifactDigest, scope } = record;
  if (account === undefined || artifactDigest === null) return undefined;
  // The path fixes RP and subject. Aliases exclude ":" and the UTC instant has fixed width.
  return `${account}:${source}:${at}:${artifactDigest}:${dimension(scope.environment)}:${dimension(scope.alg)}`;
}

export function hasUnlinkedAdverseEvidence(
  ids: readonly string[],
  candidates: Iterable<Evidence>,
  lookup: (id: string) => Evidence | undefined,
  inScope: (record: Evidence) => boolean,
  asOf: string,
  from: string | null = null,
): boolean {
  if (ids.length === 0) return false;
  const current = (record: Evidence) =>
    record.expiresAt === null || record.expiresAt > asOf;
  const inTime = (record: Evidence) =>
    record.at <= asOf && (from === null || record.at >= from);
  let cited: Set<string> | undefined;
  let latest: Map<string, Evidence> | undefined;
  let verifications: Map<string, CitedVerification> | undefined;
  function* citedFacts() {
    for (const id of ids) {
      const record = lookup(id);
      if (record && canWitness(record) && inTime(record) && inScope(record))
        yield record;
    }
  }
  function citedVerifications() {
    const index = new Map<string, CitedVerification>();
    for (const record of citedFacts()) {
      if (!current(record)) continue;
      const { claim, outcome } = record;
      const assurance = isAssuranceClaim(claim) ? claim : undefined;
      if (
        assurance === undefined &&
        ((claim !== "assert" && claim !== "verify-method") ||
          outcome !== "positive")
      )
        continue;
      const key = verificationScope(record);
      if (key === undefined) continue;
      let verification = index.get(key);
      if (verification === undefined) {
        verification = { proof: false };
        index.set(key, verification);
      }
      if (assurance === undefined) verification.proof = true;
      else if (verification[assurance] !== "adverse")
        verification[assurance] =
          outcome === "positive" ? "positive" : "adverse";
    }
    return index;
  }

  for (const candidate of candidates) {
    if (!inTime(candidate) || !inScope(candidate)) continue;
    cited ??= new Set(ids);
    if (cited.has(candidate.id)) continue;
    if (isAssuranceClaim(candidate.claim)) {
      if (!current(candidate)) continue;
      const key = verificationScope(candidate);
      if (key === undefined) continue;
      verifications ??= citedVerifications();
      const verification = verifications.get(key);
      if (verification?.proof && verification[candidate.claim] === "positive")
        return true;
      continue;
    }
    if (latest === undefined) {
      latest = new Map();
      for (const record of citedFacts()) {
        const key = claimScope(record);
        const prior = latest.get(key);
        // A later citation takes precedence even after it expires.
        // At the same instant, only current evidence can supersede a live fact.
        if (
          prior === undefined ||
          record.at > prior.at ||
          (record.at === prior.at &&
            current(record) &&
            (!current(prior) || record.outcome !== "positive"))
        )
          latest.set(key, record);
      }
    }
    const witness = latest.get(claimScope(candidate));
    if (
      witness !== undefined &&
      witness.outcome === "positive" &&
      current(witness) &&
      (candidate.at > witness.at ||
        (candidate.at === witness.at && current(candidate)))
    )
      return true;
  }
  return false;
}
