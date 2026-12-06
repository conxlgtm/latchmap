import type { Coverage } from "@latchmap/core/vocabulary";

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
