import type { Bucket, Status } from "@latchmap/auditor/public-result";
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
}

export interface SimulationTraceEvent {
  readonly at: string;
  readonly phase: EventOrder["phase"];
  readonly event: string;
  readonly reason: string;
}

export interface SimulationResult {
  readonly kind: "simulation";
  readonly schemaVersion: "1.0";
  readonly basis: "modeled";
  readonly sourceClass: "synthetic";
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
  readonly start: string;
  readonly endExclusive: string;
  readonly replicates: readonly {
    readonly replicate: number;
    readonly views: readonly SimulationView[];
    readonly waves: readonly WaveReview[];
    /** Zero-based wave index. Null means no review missed its threshold. */
    readonly firstFailedWave: number | null;
    readonly counts: {
      readonly returns: number;
      readonly offers: number;
      readonly consented: number;
      readonly created: number;
      readonly persisted: number;
      readonly proved: number;
      readonly retired: number;
      readonly censored: number;
    };
    readonly trace?: {
      readonly rp: string;
      readonly account: string;
      readonly events: readonly SimulationTraceEvent[];
    };
  }[];
}
