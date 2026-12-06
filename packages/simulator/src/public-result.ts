import type {
  ScenarioDocument,
  ScenarioGridDocument,
} from "@latchmap/adapters/contracts";
import type { Bucket, Status } from "@latchmap/auditor/public-result";
import type { CohortAllocationReceipt } from "@latchmap/core/population";
import type { Coverage } from "@latchmap/core/vocabulary";
import type { EventOrder } from "./event-order.ts";
import type { ObservationLabel, ObservationPoint } from "./virtual-clock.ts";

export interface SessionImpact {
  /** Counts of modeled snapshot sessions. A session is never a sign-in path. */
  readonly unaffected: number;
  readonly blocked: number;
  readonly review: number;
  readonly expired: number;
  readonly accountsWithoutInventory: number;
}

export interface WaveReview {
  readonly at: string;
  readonly stratum: string;
  readonly action: "expand" | "hold" | "resume";
  readonly basisPoints: number;
  readonly pausePrompts: boolean;
  readonly continuation?:
    | { readonly kind: "reviewed-schedule"; readonly review: string }
    | { readonly kind: "counterfactual" };
  readonly stratumAccounts: number;
  readonly admittedAccounts: number;
  readonly threshold: {
    readonly metric: "targetCoverage";
    readonly denominator: "snapshotAccounts" | "inScopeAccounts";
    readonly numerator: number;
    readonly total: number;
    readonly basisPoints: number;
    readonly result: "met" | "not-met" | "not-applicable";
  };
}

type Tally<Key extends string> = Readonly<Record<Key, number>>;

export interface SimulationRate {
  readonly numerator: number;
  readonly denominator: number;
  readonly basis:
    | "included-accounts"
    | "recently-active-accounts"
    | "known-initially-eligible-source-accounts"
    | "known-initially-source-bearing-accounts";
  readonly unknownOutcomes: number;
  readonly reason: "zero-denominator" | null;
}

export interface SimulationProgressCounts {
  readonly returns: number;
  readonly offers: number;
  readonly consented: number;
  readonly created: number;
  readonly persisted: number;
  readonly proved: number;
  readonly retired: number;
  readonly censored: number;
}

export interface SimulationPromptDay {
  readonly day: string;
  readonly observedMs: number;
  readonly returnEvents: number;
  readonly returningAccounts: number;
  readonly offers: number;
  readonly promptedAccounts: number;
}

export interface SimulationPromptWorkload {
  readonly days: readonly SimulationPromptDay[];
  readonly peaks: Readonly<
    Record<
      "returningAccounts" | "promptedAccounts" | "offers",
      RecoveryPeak | null
    >
  >;
}

export type SimulationGoalOutcome =
  | {
      readonly status: "reached";
      readonly at: string;
      readonly phase: ObservationPoint["phase"];
      readonly earlierUncertain: boolean;
    }
  | { readonly status: "not-reached-by-end" | "unknown" };

export interface SimulationGoal {
  readonly metric: "targetCoverage";
  readonly basisPoints: number;
  readonly basis: "observed-points";
  readonly first: SimulationGoalOutcome;
  readonly sustained: SimulationGoalOutcome;
}

interface AccessTallies {
  readonly buckets: Tally<Bucket>;
  readonly direct: Tally<Status>;
  readonly recovery: Tally<Status>;
  readonly uncertainty: Tally<"directOnly" | "recoveryOnly" | "both">;
}

interface AccessReason {
  readonly code: string;
  readonly status: "no" | "unknown";
  readonly accounts: number;
}

export interface SimulationObservationMetrics {
  readonly included: number;
  readonly targetCoverage: SimulationRate;
  readonly currentUncertainty: AccessTallies["uncertainty"];
  readonly retireNow: AccessTallies & {
    readonly targetCoverage: SimulationRate;
  };
  readonly transitions: Readonly<Record<Bucket, Tally<Bucket>>>;
  readonly directLoss: {
    readonly certain: number;
    readonly possible: number;
    readonly alreadyWithoutDirect: number;
    readonly withoutDirect: { readonly min: number; readonly max: number };
  };
  readonly activity: {
    readonly recentlyActive: number;
    readonly dormant: number;
    readonly unknown: number;
    readonly device: Tally<"supported" | "unsupported" | "unknown">;
  };
  readonly active: {
    readonly current: AccessTallies & {
      readonly targetCoverage: SimulationRate;
    };
    readonly retireNow: AccessTallies & {
      readonly targetCoverage: SimulationRate;
    };
  };
  readonly campaign: {
    readonly baselineTransitions: Readonly<Record<Bucket, Tally<Bucket>>>;
    readonly alreadyTarget: number;
    readonly newlyQualified: number;
    readonly retained: number;
    readonly lost: number;
    readonly netTargetChange: number;
    readonly excluded: number;
    readonly unknownEligibility: number;
    readonly campaignSuccess: SimulationRate;
    readonly gainsRetainedUnderRefusal: SimulationRate;
    readonly allInitiallySourceBearing: SimulationRate;
  };
  readonly targetPaths: {
    readonly existing: number;
    readonly modeledReplacements: number;
    readonly both: number;
    readonly accountsWithFirstNewProof: number;
    readonly mappedReplacementRows: number;
    readonly distinctMappedSources: number;
  };
  readonly sources: {
    readonly registered: number;
    readonly allowedByPolicy: Tally<Status>;
    readonly reachability: Tally<Status>;
    readonly lastProofAge: Tally<
      "withinDay" | "withinWindow" | "older" | "unknown"
    >;
    readonly accountsWithUnknownLineage: number;
    readonly solelyDependent: number;
    readonly uncertainDependence: number;
  };
  readonly alternatives: {
    readonly confirmedAccounts: number;
    readonly onlyConfirmedDirect: number;
    readonly recoveryEligibleAccounts: number;
  };
  readonly qualifyingVerification: Tally<
    "importedSyntheticPaths" | "modeledPaths"
  > & { readonly authorizedExportPaths?: number };
  readonly reasons: {
    readonly current: readonly AccessReason[];
    readonly retireNow: readonly AccessReason[];
  };
}

export interface SimulationView {
  readonly at: string;
  readonly evaluatesAt: string;
  readonly phase: ObservationPoint["phase"];
  readonly labels: readonly ObservationLabel[];
  readonly buckets: Readonly<Record<Bucket, number>>;
  readonly direct: Readonly<Record<Status, number>>;
  readonly recovery: Readonly<Record<Status, number>>;
  readonly pendingProof: number;
  readonly sessionImpact: SessionImpact;
  readonly metrics: SimulationObservationMetrics;
  readonly progress: SimulationProgressCounts;
}

export interface SimulationTraceEvent {
  readonly at: string;
  readonly phase: EventOrder["phase"];
  readonly event: string;
  readonly reason: string;
}

export type SimulationStage =
  | "opportunity"
  | "offer"
  | "consent"
  | "create"
  | "commit"
  | "proof"
  | "retirement"
  | "recovery-contact"
  | "recovery-complete";

export interface SimulationFaults {
  readonly enrollmentRefusals: number;
  readonly abandonedPrompts: number;
  readonly localSourceLosses: number;
  readonly registrationCommitFailures: number;
  readonly creationFailures: number;
  readonly proofFailures: number;
  readonly uncommittedDeviceCreations: number;
  readonly visibilityWaits: number;
  readonly secondaryDeviceUnavailable: number;
  readonly stageOutages: Readonly<Partial<Record<SimulationStage, number>>>;
}

export type RecoveryMetric =
  | "firstNeeds"
  | "firstContacts"
  | "repeatContacts"
  | "attempts"
  | "failedAttempts"
  | "completed"
  | "directRestored"
  | "unresolvedAtHorizon";

type RecoveryCounts = Readonly<Record<RecoveryMetric, number>>;

export interface RecoveryWorkloadDay extends RecoveryCounts {
  readonly day: string;
  readonly observedMs: number;
}

export interface RecoveryPeak {
  readonly day: string;
  readonly count: number;
}

export interface RecoveryCapacityDay {
  readonly day: string;
  readonly observedMs: number;
  readonly coverage: "complete-utc-day" | "partial-utc-day";
  readonly starting: number;
  readonly arrivals: number;
  readonly capacity: number;
  readonly served: number;
  readonly carryover: number;
}

export interface RecoveryWorkload {
  readonly basis: "modeled";
  readonly accountsWithRecoveryModel: number;
  readonly totals: RecoveryCounts;
  readonly days: readonly RecoveryWorkloadDay[];
  readonly peaks: Readonly<
    Record<"firstContacts" | "attempts", RecoveryPeak | null>
  >;
  readonly capacity?: {
    readonly kind: "dailyBacklog";
    readonly unit: "recoveryCase";
    readonly initialBacklog: number;
    readonly casesPerDay: number;
    readonly days: readonly RecoveryCapacityDay[];
  };
}

export interface SimulationResult {
  readonly kind: "simulation";
  readonly schemaVersion: "1.0";
  readonly basis: "modeled";
  readonly sourceClass: "synthetic" | "authorized-export";
  readonly scenario: string;
  readonly scenarioDigest: string;
  readonly strategy:
    "opportunistic" | "phased" | "deadline-driven" | "emergency" | "no-change";
  readonly policy: {
    readonly digest: string;
    readonly branch: "prospective" | "alternate-history";
    readonly continuity: "verified" | "unverified" | "mismatch";
  };
  readonly populationDigest: string;
  readonly scope: readonly string[];
  readonly seed: string;
  readonly drawVersion: "1";
  readonly modelVersion: "1";
  readonly accounts: number;
  readonly population?: {
    readonly included: number;
    readonly declared: number | null;
    readonly omitted: number | null;
    readonly coverage: Coverage;
  };
  readonly start: string;
  readonly endExclusive: string;
  readonly analysis: {
    readonly snapshot: string;
    readonly activeWindowMs: number;
    readonly refusal: readonly number[];
    readonly sampling: "reported-observations";
    readonly populationAllocation?: CohortAllocationReceipt;
  };
  readonly replicates: readonly {
    readonly replicate: number;
    readonly views: readonly SimulationView[];
    readonly waves: readonly WaveReview[];
    /** Zero-based wave index. Null means no review missed its threshold. */
    readonly firstFailedWave: number | null;
    readonly counts: SimulationProgressCounts;
    readonly activity: SimulationPromptWorkload;
    readonly goal: SimulationGoal & {
      readonly denominator: "snapshotAccounts" | "inScopeAccounts";
      readonly reason?: "INCOMPLETE_ACCOUNT_ROSTER";
    };
    readonly faults: SimulationFaults;
    readonly recoveryWorkload?: RecoveryWorkload;
    readonly trace?: {
      readonly rp: string;
      readonly account: string;
      readonly events: readonly SimulationTraceEvent[];
    };
  }[];
}

export type ExperimentRun =
  | {
      readonly status: "complete";
      readonly scenarioDigest: string;
      readonly at: string;
      readonly buckets: Tally<Bucket>;
      readonly goal: SimulationGoal;
      readonly counts: SimulationProgressCounts;
      readonly faults: SimulationFaults;
      readonly recoveryWorkload?: Pick<
        RecoveryWorkload,
        "accountsWithRecoveryModel"
      > &
        Pick<
          RecoveryWorkload["totals"],
          "firstNeeds" | "attempts" | "completed" | "unresolvedAtHorizon"
        >;
    }
  | {
      readonly status: "missing";
      readonly scenarioDigest: string;
      readonly reason: "event-limit" | "time-limit";
    };

export type ExperimentPair =
  | { readonly status: "paired"; readonly buckets: Tally<Bucket> }
  | { readonly status: "missing" };

export interface ExperimentDistribution {
  readonly min: number;
  readonly max: number;
  readonly sum: number;
  readonly p05: number | null;
  readonly median: number | null;
  readonly p95: number | null;
}

type ExperimentBucketDistributions = Readonly<
  Record<Bucket, ExperimentDistribution | null>
>;

export interface ExperimentArmSummary {
  readonly requested: number;
  readonly completed: number;
  readonly missing: number;
  readonly buckets: ExperimentBucketDistributions;
  readonly goal: {
    readonly reached: number;
    readonly censored: number;
    readonly unknown: number;
    readonly missing: number;
    readonly firstConfirmationMs: ExperimentDistribution | null;
  };
}

export interface ExperimentPairSummary {
  readonly requested: number;
  readonly paired: number;
  readonly missing: number;
  readonly buckets: ExperimentBucketDistributions;
}

export interface ExperimentMeanEndpoint {
  readonly setting: string;
  readonly sum: number;
  readonly runs: number;
}

export interface ExperimentAcrossSummary {
  readonly includedSettings: readonly string[];
  readonly excludedSettings: readonly {
    readonly setting: string;
    readonly reason: "missing" | "incomplete";
  }[];
  readonly buckets: Readonly<
    Record<
      Bucket,
      {
        readonly min: ExperimentMeanEndpoint;
        readonly max: ExperimentMeanEndpoint;
      } | null
    >
  >;
}

export interface ExperimentArm {
  readonly id: string;
  readonly templateDigest: string;
  readonly strategy: ScenarioDocument["strategy"];
  readonly policy: SimulationResult["policy"];
  readonly assumptions: Readonly<
    Pick<
      ScenarioDocument,
      | "defaultProfile"
      | "strata"
      | "retry"
      | "rollout"
      | "outages"
      | "capacity"
      | "granularity"
      | "observe"
      | "limits"
    >
  > & {
    readonly capabilities: {
      readonly initial: string;
      readonly changes: readonly {
        readonly at: string;
        readonly digest: string;
      }[];
    };
  };
}

export type ExperimentSeedResult =
  | { readonly seed: string; readonly control: ExperimentRun }
  | {
      readonly seed: string;
      readonly control: ExperimentRun;
      readonly variant: ExperimentRun;
      readonly paired: ExperimentPair;
    };

export interface ExperimentSettingResult {
  readonly id: string;
  readonly control: ExperimentArm;
  readonly controlSummary: ExperimentArmSummary;
  readonly perSeed: readonly ExperimentSeedResult[];
  readonly variant?: ExperimentArm;
  readonly variantSummary?: ExperimentArmSummary;
  readonly pairedSummary?: ExperimentPairSummary;
}

export interface ExperimentReport {
  readonly kind: "simulation-experiment";
  readonly schemaVersion: "1.0";
  readonly basis: "modeled";
  readonly sourceClass: "synthetic";
  readonly calibration: "illustrative";
  readonly grid: string;
  readonly gridDigest: string;
  readonly populationDigest: string;
  readonly accounts: number;
  readonly scope: readonly string[];
  readonly snapshot: string;
  readonly start: string;
  readonly endExclusive: string;
  readonly drawVersion: SimulationResult["drawVersion"];
  readonly modelVersion: SimulationResult["modelVersion"];
  readonly goal: ScenarioDocument["goal"];
  readonly seeds: readonly string[];
  readonly limits: ScenarioGridDocument["limits"];
  readonly runs: {
    readonly requested: number;
    readonly completed: number;
    readonly missing: number;
  };
  readonly settings: readonly ExperimentSettingResult[];
  readonly acrossAssumptions: {
    readonly control: ExperimentAcrossSummary;
    readonly variant?: ExperimentAcrossSummary;
  };
}
