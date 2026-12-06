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

export interface HistoryFork {
  readonly baseline: CompiledPolicy;
  readonly at: string;
}
export interface CompiledPolicy {
  readonly document: PolicyDocument;
  readonly policyDigest: string;
  readonly head: string | null;
  readonly continuity: "verified" | "unverified" | "mismatch";
  readonly branch: PolicyBranch;
  readonly fork: {
    readonly at: string;
    readonly baselinePolicyDigest: string;
    readonly baselineHead: string | null;
    readonly prefixDigest: string;
  } | null;
}

export interface PolicySubject {
  readonly rp: string;
  readonly account: string;
  readonly subject: string;
}

export interface PolicyBinding extends PolicySubject {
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

export interface PolicyAssurance extends PolicySubject {
  readonly at: string | null;
  readonly uv: boolean | null;
  readonly phishingResistant: boolean | null;
  readonly approved: boolean | null;
  readonly independent: boolean | null;
}

/** Each link records when that same account used the ancestor key as authority. */
export interface PolicyLineage extends PolicySubject {
  readonly complete: boolean;
  readonly links: readonly (PolicySubject & {
    readonly key: PolicyKey | null;
    readonly at: string | null;
  })[];
}

export interface PolicyPath extends PolicySubject {
  readonly key: PolicyKey | null;
  readonly lifecycle:
    | "new"
    | "active"
    | "pendingProof"
    | "retired"
    | "revoked"
    | "lost"
    | "unknown";
  readonly assurance: PolicyAssurance;
  readonly authority: PolicyLineage;
}

export interface PolicyContext extends PolicyPath {
  readonly at: string;
  readonly action: PolicyAction;
  readonly mode: "model" | "execute";
  readonly profile: string;
  readonly cohort: string | null;
  /** Missing key material is not evidence for a noncredential recovery route. */
  readonly recoveryMethod?: "noncredential";
  /** Request options only. The verified result must supply its own assurance. */
  readonly registrationOptions?: { readonly uvRequired: boolean | null };
  /** Request options only. Never use these as assertion evidence. */
  readonly proofOptions?: { readonly uvRequired: boolean | null };
  readonly verifier: "simplewebauthn-14.1.0" | null;
  readonly use:
    | { readonly kind: "fresh" }
    | { readonly kind: "resumed"; readonly binding: PolicyBinding | null };
  readonly authorizer: PolicyPath | null;
  readonly retirement: {
    readonly consented: boolean;
    readonly continuity: "confirmed" | "failed" | "unknown";
    readonly replacement:
      | (PolicyPath & {
          readonly persistedAt: string | null;
          readonly usable: "yes" | "no" | "unknown";
        })
      | null;
  } | null;
}
export interface PolicyDecision {
  readonly verdict: "allow" | "deny" | "indeterminate";
  readonly reason: string;
  readonly binding: PolicyBinding | null;
}
