import type { AuditRuleId } from "@latchmap/core/audit-input";
import type {
  Coverage,
  EvidenceClass,
  confidenceLevels,
} from "@latchmap/core/vocabulary";

export type Bucket = "T" | "O" | "R" | "N" | "U";
export type Status = "yes" | "no" | "unknown";

type Counts<T extends string> = Readonly<Record<T, number>>;

type RateBasis =
  | "included-accounts"
  | "known-initially-eligible-source-accounts"
  | "known-initially-source-bearing-accounts";

export type CampaignUnavailableReason =
  "missing-baseline" | "incompatible-baseline-policy";

export interface ExactRate {
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly basis: RateBasis;
  readonly reason: CampaignUnavailableReason | "zero-denominator" | null;
  readonly unknownOutcomes: number | null;
}

export interface AssessmentView {
  readonly buckets: Counts<Bucket>;
  readonly direct: Counts<Status>;
  readonly recovery: Counts<Status>;
  readonly uncertainty: {
    readonly directOnly: number;
    readonly recoveryOnly: number;
    readonly both: number;
  };
  readonly targetCoverage: ExactRate;
  /** Counts of included accounts, not paths. An account may have several reasons. */
  readonly reasons: readonly {
    readonly code: string;
    readonly status: "no" | "unknown";
    readonly accounts: number;
  }[];
}

interface PolicyBasis {
  readonly revision: string | null;
  readonly digest: string;
  readonly history: "verified" | "unverified" | "mismatch";
  readonly branch: "prospective" | "alternate-history";
}

export interface AssessmentResult {
  readonly kind: "result";
  readonly schemaVersion: "1.0";
  readonly command: "assess";
  readonly basis: "point-in-time-model";
  readonly asOf: string;
  readonly scope: { readonly rp: string; readonly mappingRevision: string };
  readonly inventorySource: "synthetic" | "authorized-export";
  /** Ages of recorded assertions and method verifications at the snapshot, in milliseconds. */
  readonly verificationAge: {
    readonly newestMs: number | null;
    readonly oldestMs: number | null;
  };
  readonly cutoff: {
    readonly kind: "planned" | "emergency";
    readonly at: string | null;
    readonly refused: readonly number[];
  };
  readonly policy: {
    readonly current: PolicyBasis;
    readonly retireNow: PolicyBasis;
  };
  readonly population: {
    readonly included: number;
    readonly declared: number | null;
    readonly omitted: number | null;
    readonly excludedObserved: number;
    readonly coverage: Coverage;
    readonly paths: Readonly<
      Record<"credentials" | "alternatives" | "recovery", Counts<Coverage>>
    >;
  };
  readonly current: AssessmentView;
  readonly retireNow: AssessmentView;
  readonly transitions: Readonly<Record<Bucket, Counts<Bucket>>>;
  readonly loss: {
    readonly certain: number;
    readonly possible: number;
    readonly alreadyWithoutDirect: number;
    readonly retireNowWithoutDirect: {
      readonly min: number;
      readonly max: number;
    };
  };
  readonly migration: {
    readonly baselineAt: string | null;
    readonly baselineAccountsOmitted: number | null;
    readonly newlyQualified: number | null;
    readonly retained: number | null;
    readonly lost: number | null;
    readonly unknownEligibility: number | null;
    readonly campaignSuccess: ExactRate;
    readonly campaignGainsRetainedUnderRefusal: ExactRate;
    readonly allInitiallySourceBearing: ExactRate;
    readonly refusalDelta: number;
  };
  readonly credentials: {
    readonly rows: number;
    readonly sourceRows: number;
    readonly sourceBearingAccounts: number;
    readonly sourceOnlyOnFile: number;
    readonly mixedOnFile: number;
    readonly accountsWithoutRows: number;
    readonly completeEmptyLists: number;
    readonly accountsWithUnresolvedAlgorithm: number;
    readonly unreadableKeyRows: number;
    readonly unrecognizedAlgorithmRows: number;
    readonly unknownAlgorithmRows: number;
    readonly pendingProofRows: number;
  };
}

interface AccessFlags {
  readonly bucket: Bucket;
  readonly target: Status;
  readonly other: Status;
  readonly direct: Status;
  readonly recovery: Status;
}

interface ExplainedView extends AccessFlags {
  readonly paths: readonly {
    readonly kind: "target" | "other" | "recovery" | "credential-unknown";
    readonly status: Status;
    readonly reason: string;
    readonly subject: string;
    readonly candidates?: { readonly target: boolean; readonly other: boolean };
  }[];
  readonly omittedPaths: number;
  readonly incompleteLists: readonly (
    "credentials" | "alternatives" | "recovery"
  )[];
}

/** A separate local result. Never embed it in an aggregate assessment. */
export interface AccountExplanation {
  readonly rp: string;
  readonly account: string;
  readonly asOf: string;
  readonly current: ExplainedView;
  readonly retireNow: ExplainedView;
}

export interface AuditInventoryFacts {
  readonly asOf: string;
  readonly rp: string;
  readonly included: number;
  readonly declared: number | null;
  readonly omitted: number | null;
  readonly coverage: Coverage;
}

export type AuditFactKind =
  | "policy-revision"
  | "capability-evidence"
  | "configuration"
  | "observed-configuration"
  | "roster-omitted-count";

export type AuditMissingReason =
  | "policy-absent"
  | "policy-rp-mismatch"
  | "policy-revision-absent"
  | "capabilities-absent"
  | "capability-scope-mismatch"
  | "capability-outside-snapshot"
  | "components-unknown"
  | "operations-unknown"
  | "configuration-absent"
  | "configuration-value-unknown"
  | "configuration-comparison-absent"
  | "observed-configuration-absent"
  | "inventory-absent"
  | "inventory-rp-mismatch"
  | "inventory-snapshot-mismatch"
  | "roster-omitted-count-unknown";

export type AuditEvidence =
  | {
      readonly kind: "policy-revision";
      readonly id: string;
      readonly effective: string;
    }
  | {
      readonly kind: "capability";
      readonly id: string;
      readonly source: string;
      readonly at: string;
      readonly evidenceClass: EvidenceClass;
    }
  | {
      readonly kind: "configuration";
      readonly id: string;
      readonly source: string;
      readonly at: string;
      readonly provenance: "declared" | "observed" | "static-source";
      readonly version: string | null;
      readonly artifactDigest: string | null;
      readonly coverage: Coverage;
      /** Records in the same value group agree. Null means the value is unknown. */
      readonly valueGroup: number | null;
    };

type AuditScope = {
  readonly rule: AuditRuleId;
  readonly revision: "1";
  readonly component: string | null;
  readonly rp: string;
  readonly condition: string;
};

export type AuditWaiver = AuditScope & {
  readonly component: string;
  readonly owner: string;
  readonly issue: string;
  readonly id: string;
  readonly state: "active" | "expired";
  readonly expiresAt: string;
};

export type AuditDisposition =
  | {
      readonly disposition: "evaluated";
      readonly status: "pass" | "confirmed-finding" | "potential-finding";
      readonly applicability: "applicable";
    }
  | {
      readonly disposition: "unresolved";
      readonly status: "not-evaluated";
      readonly applicability: "applicable" | "unknown";
    }
  | {
      readonly disposition: "excluded";
      readonly status: "not-evaluated";
      readonly applicability: "not-assessed";
    }
  | {
      readonly disposition: "not-applicable";
      readonly status: "not-applicable";
      readonly applicability: "not-applicable";
    };

export type AuditOutcome = AuditScope &
  AuditDisposition & {
    readonly severity: "info" | "low" | "medium";
    readonly confidence: {
      readonly level: (typeof confidenceLevels)[number];
      readonly reason: string;
    };
    readonly requiredFacts: readonly AuditFactKind[];
    readonly missingReasons: readonly AuditMissingReason[];
    readonly evidence: readonly AuditEvidence[];
    readonly limitation: string;
    readonly ownerRole: string;
    readonly remediation: string;
    readonly retest: string;
    readonly waiver: AuditWaiver | null;
  };

/** Counts of checks, not accounts or inspected source locations. */
export interface AuditCoverage {
  readonly evaluated: number;
  readonly applicableOrUnresolved: number;
  readonly excluded: number;
  readonly notApplicable: number;
}

export interface AuditResult {
  readonly kind: "result";
  readonly schemaVersion: "1.0";
  readonly command: "audit";
  readonly basis: "declared-evidence";
  readonly disposition: {
    readonly execution: "complete";
    readonly evidence: "complete" | "partial";
    readonly decision: "unevaluated";
    readonly gate: "not-requested";
  };
  readonly asOf: string;
  readonly rp: string;
  readonly environment: string;
  readonly gateAt: string;
  readonly catalogVersion: "1";
  readonly outcomes: readonly AuditOutcome[];
  readonly coverage: {
    readonly global: AuditCoverage;
    readonly byRule: Readonly<Record<AuditRuleId, AuditCoverage>>;
  };
  readonly population?: AuditInventoryFacts;
  readonly expiredWaivers: readonly AuditWaiver[];
}
