import type { AuditInput } from "./audit.ts";
import type {
  AuditDisposition,
  AuditEvidence,
  AuditInventoryFacts,
  AuditMissingReason,
  AuditOutcome,
} from "./public-result.ts";

export const compareAlias = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

export interface AuditContext {
  readonly input: AuditInput;
  readonly at: number;
  readonly configExclusions: ReadonlySet<string>;
}

export type AuditCheck = Pick<
  AuditOutcome,
  | "component"
  | "condition"
  | "confidence"
  | "requiredFacts"
  | "missingReasons"
  | "evidence"
  | "impact"
> &
  AuditDisposition;

export type CompiledRule = Pick<
  AuditOutcome,
  | "revision"
  | "severity"
  | "ownerRole"
  | "remediation"
  | "retest"
  | "limitation"
> & {
  evaluate(context: AuditContext): {
    checks: AuditCheck[];
    inventory?: AuditInventoryFacts;
  };
};

export type Target = Pick<
  AuditCheck,
  "component" | "condition" | "requiredFacts"
>;

export function unresolved(
  target: Target,
  reason: string,
  missingReasons: readonly AuditMissingReason[],
  evidence: readonly AuditEvidence[] = [],
  applicability: "applicable" | "unknown" = "applicable",
): AuditCheck {
  return {
    ...target,
    disposition: "unresolved",
    applicability,
    status: "not-evaluated",
    confidence: { level: "low", reason },
    missingReasons,
    evidence,
  };
}

export function evaluated(
  target: Target,
  status: "pass" | "confirmed-finding" | "potential-finding",
  level: AuditCheck["confidence"]["level"],
  reason: string,
  evidence: readonly AuditEvidence[] = [],
  missingReasons: readonly AuditMissingReason[] = [],
): AuditCheck {
  return {
    ...target,
    disposition: "evaluated",
    applicability: "applicable",
    status,
    confidence: { level, reason },
    missingReasons,
    evidence,
  };
}

export function notApplicable(
  target: Target,
  reason: string,
  evidence: readonly AuditEvidence[] = [],
): AuditCheck {
  return {
    ...target,
    disposition: "not-applicable",
    applicability: "not-applicable",
    status: "not-applicable",
    confidence: { level: "high", reason },
    missingReasons: [],
    evidence,
  };
}
