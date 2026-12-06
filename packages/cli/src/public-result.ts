import type {
  AccountExplanation,
  AssessmentResult,
} from "@latchmap/auditor/public-result";
import type { SimulationResult } from "@latchmap/simulator/public-result";

export interface AssessmentNextAction {
  readonly group:
    | "recovery-only"
    | "missing-direct"
    | "missing-recovery"
    | "missing-direct-and-recovery"
    | "missing-credential-lists"
    | "unresolved-key-metadata"
    | "no-eligible-method";
  readonly accounts: number;
  readonly action: string;
}

export interface AssessmentReport extends AssessmentResult {
  readonly snapshotAgeMs: number | null;
  readonly disposition: {
    readonly execution: "complete";
    readonly evidence: "partial" | "complete";
    readonly decision: "unevaluated";
    readonly gate: "not-requested";
  };
  readonly nextActions: readonly AssessmentNextAction[];
}

export interface PrivateAssessmentExplanation extends AccountExplanation {
  readonly kind: "result";
  readonly schemaVersion: "1.0";
  readonly command: "assess";
  readonly basis: "private-account-explanation";
}

export type SimulationExample = "deadline" | "emergency";

interface SimulationProfileAssumptions {
  readonly id: string;
  /** Return rates are in basis points per opportunity, or per day for `perDay`. */
  readonly return:
    | { readonly kind: "never" }
    | {
        readonly kind: "oneOpportunity";
        readonly opportunityAt: string;
        readonly returnBps: number;
      }
    | {
        readonly kind: "schedule";
        readonly opportunities: readonly string[];
        readonly returnBps: number;
      }
    | {
        readonly kind: "perDay";
        readonly start: string;
        readonly endExclusive: string;
        readonly dailyReturnBps: number;
      };
  /** Enrollment rates are in basis points for each modeled stage. */
  readonly enrollment:
    | { readonly mode: "disabled" }
    | {
        readonly mode: "enabled";
        readonly compatibleBps: number;
        readonly consentBps: number;
        readonly createBps: number;
        readonly commitBps: number;
        readonly proveBps: number;
        readonly proofDelaySeconds: number;
        readonly visibilityDelaySeconds: number;
        readonly coexistence: "assumedGuaranteed" | "capabilities";
      };
  readonly recovery: "disabled" | "enabled";
}

export interface SimulationExampleReport extends SimulationResult {
  readonly command: "simulate";
  readonly example: SimulationExample;
  readonly disposition: {
    readonly execution: "complete";
    readonly evidence: "not-applicable";
    readonly decision: "unevaluated";
    readonly gate: "not-requested";
  };
  readonly boundary: {
    readonly kind: "planned" | "emergency";
    readonly at: string;
  };
  readonly assumptions: {
    readonly calibration: "none";
    /** Default profile first, then the scenario strata in priority order. */
    readonly profiles: readonly SimulationProfileAssumptions[];
  };
}
