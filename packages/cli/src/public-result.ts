import type {
  AccountExplanation,
  AssessmentResult,
} from "@latchmap/auditor/public-result";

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
