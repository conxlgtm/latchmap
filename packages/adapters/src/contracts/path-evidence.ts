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

type PathTable = "credentials" | "methods";

export function pathSubject(table: PathTable, subject: string): string {
  return `${table}:${subject}`;
}

export function adverseSubject(record: Evidence): string | undefined {
  if (
    record.outcome === "positive" ||
    !localRecord(record) ||
    storageOrServerOnly(record) ||
    typeof record.scope.rp !== "string"
  )
    return undefined;
  if (
    record.claim === "assert" ||
    record.claim === "persist-credential" ||
    record.claim === "reachable-credential"
  )
    return pathSubject("credentials", record.subject);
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

function claimScope(record: Evidence): string {
  // Aliases exclude ":" and "!". Null and not applicable are distinct.
  const { environment, alg } = record.scope;
  const key = (value: typeof environment | typeof alg) =>
    value === null ? "" : typeof value === "object" ? "!" : value;
  return `${record.claim}:${key(environment)}:${key(alg)}`;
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
  for (const candidate of candidates) {
    if (!current(candidate) || !inTime(candidate) || !inScope(candidate))
      continue;
    cited ??= new Set(ids);
    if (cited.has(candidate.id)) continue;
    if (latest === undefined) {
      latest = new Map();
      for (const id of ids) {
        const record = lookup(id);
        if (
          record === undefined ||
          !canWitness(record) ||
          !inTime(record) ||
          !inScope(record)
        )
          continue;
        const key = claimScope(record);
        const prior = latest.get(key);
        // A newer citation supersedes the witness. At equal times, a cited
        // adverse fact already cancels a positive witness.
        if (
          prior === undefined ||
          record.at > prior.at ||
          (record.at === prior.at &&
            (record.outcome !== "positive" ||
              (prior.outcome === "positive" && current(record))))
        )
          latest.set(key, record);
      }
    }
    const witness = latest.get(claimScope(candidate));
    if (
      witness !== undefined &&
      witness.outcome === "positive" &&
      current(witness) &&
      candidate.at >= witness.at
    )
      return true;
  }
  return false;
}
