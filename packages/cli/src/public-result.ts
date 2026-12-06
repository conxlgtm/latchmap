import type {
  ProviderTotalsDocument,
  ScenarioDocument,
} from "@latchmap/adapters/contracts";
import type {
  AccountExplanation,
  AssessmentResult,
  AuditResult,
  AuditSourcePatternResult,
} from "@latchmap/auditor/public-result";
import type { AuditSourceSelection } from "@latchmap/core/audit-input";
import type {
  ExperimentReport,
  SimulationResult,
} from "@latchmap/simulator/public-result";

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
  readonly scopeBounds?: AssessmentScopeBounds;
  readonly providerRequests?: readonly ProviderEvidenceRequest[];
}

export interface PrivateAssessmentExplanation extends AccountExplanation {
  readonly kind: "result";
  readonly schemaVersion: "1.0";
  readonly command: "assess";
  readonly basis: "private-account-explanation";
}

export interface AssessmentScopeBounds {
  readonly basis: "declared-rp-scope";
  readonly newDirectLoss: { readonly min: number; readonly max: number | null };
  readonly withoutDirectAfterRefusal: {
    readonly min: number;
    readonly max: number | null;
  };
}

export interface ProviderEvidenceRequest {
  readonly code:
    | "account-roster"
    | "credential-mapping"
    | "qualifying-sign-in"
    | "alternative-methods"
    | "approved-recovery";
  readonly question: string;
}

export interface ProviderTotalsFacts {
  readonly kind: "result";
  readonly schemaVersion: "1.0";
  readonly basis: "provider-algorithm-totals";
  readonly asOf: string;
  readonly scope: AssessmentResult["scope"];
  readonly inventorySource: ProviderTotalsDocument["sourceClass"];
  readonly inputDigest: string;
  readonly population: {
    readonly declared: number | null;
    readonly included: null;
    readonly omitted: null;
  };
  readonly credentials: {
    readonly unit: "credential-rows";
    readonly rows: number;
    readonly algorithms: ReadonlyArray<
      Readonly<ProviderTotalsDocument["algorithms"][number]>
    >;
  };
  readonly accountMetrics: null;
  readonly unavailableReason: "account-mapping-not-supplied";
  readonly disposition: {
    readonly execution: "complete";
    readonly evidence: "partial";
    readonly decision: "unevaluated";
    readonly gate: "not-requested";
  };
  readonly providerRequests: readonly ProviderEvidenceRequest[];
}

export interface ProviderTotalsAssessment extends ProviderTotalsFacts {
  readonly command: "assess";
  readonly cutoff: AssessmentResult["cutoff"];
  readonly policy: AssessmentResult["policy"];
  readonly snapshotAgeMs: number | null;
}

export interface ProviderTotalsSimulation extends ProviderTotalsFacts {
  readonly command: "simulate";
  readonly scenario: string;
  readonly scenarioDigest: string;
  readonly strategy: SimulationResult["strategy"];
  readonly policy: SimulationResult["policy"];
  readonly start: string;
  readonly endExclusive: string;
  readonly requestedObservations: readonly string[];
  readonly replicates: null;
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

export interface SimulationInputArtifact {
  readonly role: "expanded-inventory";
  readonly sha256: string;
}

export interface SimulationInputReceipt {
  readonly population:
    "lazy-synthetic" | "expanded-synthetic" | "frozen-inventory";
  readonly historyAnchor: "not-supplied" | "verified-operator-input";
  readonly overrides: readonly SimulationInputArtifact[];
}

interface SimulationDisposition {
  readonly command: "simulate";
  readonly disposition: {
    readonly execution: "complete";
    readonly evidence: "not-applicable" | "partial" | "complete";
    readonly decision: "unevaluated";
    readonly gate: "not-requested";
  };
}

export type SimulationFileReport = SimulationDisposition &
  (
    | ExperimentReport
    | (SimulationResult & {
        readonly inputReceipt: SimulationInputReceipt;
        readonly providerRequests?: readonly ProviderEvidenceRequest[];
        readonly assumptions: {
          readonly calibration: "illustrative" | "frozen-snapshot";
          readonly capabilities: {
            readonly initial: string;
            readonly changes: readonly {
              readonly at: string;
              readonly digest: string;
            }[];
          };
        } & Readonly<
          Pick<
            ScenarioDocument,
            | "strategy"
            | "defaultProfile"
            | "strata"
            | "retry"
            | "rollout"
            | "outages"
            | "capacity"
            | "preWindow"
            | "observe"
            | "granularity"
            | "limits"
          >
        >;
      })
  );

export type AuditSourceReceipt = Pick<
  AuditSourceSelection,
  "id" | "component" | "language"
> &
  (
    | { readonly state: "not-selected" }
    | {
        readonly state: "inspected";
        readonly bytes: number;
        readonly sha256: string;
        readonly patterns: readonly AuditSourcePatternResult[];
      }
  );

export interface AuditFileReport extends AuditResult {
  readonly inputDigests: Readonly<{
    environment: string;
    inventory: string | null;
    policy: string | null;
    historyAnchor: string | null;
    capabilities: string | null;
    rules: string | null;
  }>;
  readonly sources: readonly AuditSourceReceipt[];
}
