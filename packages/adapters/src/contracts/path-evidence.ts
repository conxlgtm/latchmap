import type { InventoryData } from "./inventory-rows.ts";

type Credential = InventoryData["credentials"][number];
type Evidence = InventoryData["evidence"][number];

const credentialClaims = [
  "assert",
  "register",
  "persist-credential",
  "reachable-credential",
  "independent-authority",
] as const;
type CredentialClaim = (typeof credentialClaims)[number];
type PathClaim =
  | CredentialClaim
  | "verify-method"
  | "approve-method"
  | "available-method"
  | "independent-method";

export function isCredentialClaim(claim: string): claim is CredentialClaim {
  return credentialClaims.some((value) => claim === value);
}

export function localRecord(record: Evidence) {
  return (
    record.class === "observed" || record.class === "imported-account-fact"
  );
}

export function supports(
  record: Evidence,
  rp: string,
  subject: string,
  claim: PathClaim,
) {
  if (
    !localRecord(record) ||
    record.outcome !== "positive" ||
    record.claim !== claim ||
    record.scope.rp !== rp ||
    record.subject !== subject
  )
    return false;
  // An RP can record storage and approval without observing a working path.
  if (record.subtype === "storage-only" || record.subtype === "server-only") {
    return (
      claim === "persist-credential" ||
      claim === "register" ||
      claim === "approve-method"
    );
  }
  return true;
}

export function matchesCredential(record: Evidence, row: Credential) {
  const { alg, environment } = record.scope;
  if (
    (record.claim === "assert" || record.claim === "reachable-credential") &&
    ((alg !== null && typeof alg !== "number") ||
      (environment !== null && typeof environment !== "string"))
  )
    return false;
  return (
    (row.alg === null || row.alg === alg) &&
    (row.environment == null || row.environment === environment)
  );
}
