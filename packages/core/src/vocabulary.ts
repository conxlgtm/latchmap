export const schemaRevision = "1.0";
export const drawRevision = "1";
export const maxAliasLength = 96;
export const aliasPattern = /^[A-Za-z0-9_-]+$/;

export const documentKinds = [
  "inventory",
  "population",
  "policy",
  "capabilities",
  "environment",
  "scenario",
  "limits",
  "gate",
  "lab-result",
  "validation",
  "result",
  "comparison",
  "check-result",
  "rule-configuration",
  "inventory-manifest",
  "receipt",
  "registry",
  "cohort-marginals",
  "provider-totals",
  "scenario-grid",
  "policy-history-anchor",
] as const;

export const evidenceClasses = [
  "standard",
  "vendor-documentation",
  "observed",
  "experimental",
  "assumption",
  "imported-account-fact",
  "modeled-outcome",
] as const;
export const observationTypes = [
  "physical",
  "virtual-browser",
  "software-protocol",
  "server-only",
  "storage-only",
] as const;
export const confidenceLevels = ["low", "medium", "high"] as const;
export const coverageLevels = ["complete", "partial", "unknown"] as const;
export const accountActivities = ["active", "dormant", "unknown"] as const;
export const supportStates = [
  "supported",
  "unsupported",
  "unknown",
  "conflict",
] as const;

export const evidenceReasons = [
  "OBSERVED_MATCH",
  "DOCUMENTED_ONLY",
  "ASSUMPTION_ONLY",
  "IMPORTED_FACT",
  "MODELED_ONLY",
  "MISSING_EVIDENCE",
  "STALE_EVIDENCE",
  "SCOPE_MISMATCH",
  "CONFLICTING_EVIDENCE",
] as const;
export type EvidenceClass = (typeof evidenceClasses)[number];
export type EvidenceReason = (typeof evidenceReasons)[number];
export type Coverage = (typeof coverageLevels)[number];
