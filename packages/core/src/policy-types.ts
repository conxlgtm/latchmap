export const policyActions = [
  "register",
  "authenticate",
  "proof",
  "enroll-authority",
  "sensitive-session",
  "retire",
  "recover",
] as const;
export type PolicyAction = (typeof policyActions)[number];
export type PolicyMode = "ordinary" | "freeze" | "retirement-only";
export type PolicyBranch = "prospective" | "alternate-history";
export interface AssuranceRequirement {
  readonly requireUV: boolean;
  readonly requirePhishingResistance: boolean;
  readonly maxAgeMs: number;
}
export interface PolicyProfile {
  readonly id: string;
  readonly requirements: Readonly<Record<PolicyAction, AssuranceRequirement>>;
  readonly requireIndependentRecovery: boolean;
}
export interface Restriction {
  readonly alg: number;
  readonly actions: readonly PolicyAction[];
  readonly cohorts: readonly string[] | null;
  readonly from: string | null;
  readonly until: string | null;
  readonly requireUV: boolean;
}
export interface PolicyRevision {
  readonly id: string;
  readonly effective: string;
  readonly mode: PolicyMode;
  readonly register: readonly number[];
  readonly authenticate: readonly number[];
  readonly deprecatedForRegistration: readonly number[];
  readonly distrust: readonly number[];
  readonly restrictions: readonly Restriction[];
  readonly eligibleCohorts: readonly string[] | null;
  readonly retirement: "after-proof" | "disabled";
}
export type KeySelector =
  | { readonly kind: "algorithm"; readonly alg: number }
  | {
      readonly kind: "key-family";
      readonly keyType: "EC2" | "RSA" | "OKP";
      readonly curve: string | null;
      readonly algorithms: readonly number[];
      readonly unresolvedAlgorithms: readonly number[];
    };
export interface PolicyIncident {
  readonly id: string;
  readonly effective: string;
  readonly suspectedSince: string | null;
  readonly selector: KeySelector;
  readonly priorDigest: string | null;
  readonly rationale: string;
}
export interface PolicyDocument {
  readonly kind: "policy";
  readonly schemaVersion: "1.0";
  readonly rp: string;
  readonly sources: readonly number[];
  readonly targets: readonly number[];
  readonly profiles: readonly PolicyProfile[];
  readonly revisions: readonly PolicyRevision[];
  readonly incidents: readonly PolicyIncident[];
}
export interface PolicyDigests {
  readonly policy: (document: PolicyDocument) => string;
  readonly incident: (rp: string, entry: PolicyIncident) => string;
}
/** Supply this from a separate, trusted source when an action can change state. */
export interface HistoryAnchor {
  readonly rp: string;
  readonly head: string | null;
  readonly policyDigest: string;
}
export interface CompiledPolicy {
  readonly document: PolicyDocument;
  readonly policyDigest: string;
  readonly head: string | null;
  readonly continuity: "verified" | "unverified" | "mismatch";
  readonly branch: PolicyBranch;
}
export interface PolicyBinding {
  readonly revision: string;
  readonly policyDigest: string;
  readonly historyHead: string | null;
}
export interface PolicyKey {
  readonly alg: number | null;
  readonly type: string | null;
  readonly curve: string | null;
  readonly modulusBits: number | null;
  readonly exponent: number | null;
}
/** Each link records when that key authorized its descendant or session. */
export interface PolicyLineage {
  readonly complete: boolean;
  readonly links: readonly {
    readonly key: PolicyKey | null;
    readonly at: string | null;
  }[];
}
export interface PolicyContext {
  readonly rp: string;
  readonly at: string;
  readonly action: PolicyAction;
  readonly mode: "model" | "execute";
  readonly profile: string;
  readonly cohort: string | null;
  readonly key: PolicyKey | null;
  /** Missing key material is not evidence for a noncredential recovery route. */
  readonly recoveryMethod?: "noncredential";
  readonly lifecycle:
    | "new"
    | "active"
    | "pendingProof"
    | "retired"
    | "revoked"
    | "lost"
    | "unknown";
  readonly assurance: {
    readonly at: string | null;
    readonly uv: boolean | null;
    readonly phishingResistant: boolean | null;
    readonly approved: boolean | null;
    readonly independent: boolean | null;
  };
  readonly authority: PolicyLineage;
  readonly verifier: "simplewebauthn-14.1.0" | null;
  readonly binding: PolicyBinding | null;
  readonly retirement: {
    readonly consented: boolean;
    readonly provedReplacement: boolean;
    readonly continuity: boolean;
  } | null;
}
export interface PolicyDecision {
  readonly verdict: "allow" | "deny" | "indeterminate";
  readonly reason: string;
  readonly binding: PolicyBinding | null;
}
