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
