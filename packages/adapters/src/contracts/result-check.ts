import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import {
  fraction,
  matchesFraction,
  matchesThreshold,
  reportCondition,
  severities,
} from "./ci-gate.ts";
import type { Fraction, ReportCondition, ReportGate } from "./ci-gate.ts";
import type { FindingFact, ReportFacts } from "./report-facts.ts";
import type { ComparisonDocument } from "./result-comparison.ts";
import { count, schemaVersion, sha256Hex } from "./wire.ts";

type CheckInput = { kind: "result"; facts: ReportFacts } | ComparisonDocument;
const evidenceSchema = z.enum(["complete", "partial", "not-applicable"]);
const inputKindSchema = z.enum(["result", "comparison"]);
const baselineReasonSchema = z.enum(["BASELINE_MISSING", "BASELINE_MISMATCH"]);
const unavailableReasons = {
  "account-coverage": ["OBSERVATION_MISSING", "ZERO_DENOMINATOR"],
  "audit-coverage": ["AUDIT_MISSING", "ZERO_DENOMINATOR"],
  "unknown-rate": ["OBSERVATION_MISSING", "ZERO_DENOMINATOR"],
  "direct-loss-rate-upper": ["OBSERVATION_MISSING", "ZERO_DENOMINATOR"],
  "unknown-accounts": ["OBSERVATION_MISSING"],
  "direct-loss-upper": ["OBSERVATION_MISSING"],
  "recovery-attempts": ["OBSERVATION_MISSING"],
  "recovery-peak-attempts": ["OBSERVATION_MISSING"],
  "recovery-backlog": ["OBSERVATION_MISSING"],
  "confirmed-findings": ["AUDIT_MISSING", "INCOMPLETE_FINDING_COUNT"],
  "new-blockers": [
    "BASELINE_MISSING",
    "BASELINE_MISMATCH",
    "FINDINGS_NOT_COMPARABLE",
    "INCOMPLETE_FINDING_COUNT",
  ],
  "required-rule": [
    "AUDIT_MISSING",
    "RULE_MISSING",
    "RULE_EXCLUDED",
    "RULE_UNEVALUATED",
    "RULE_NOT_APPLICABLE",
  ],
  "required-test": ["TEST_TARGET_UNDECLARED", "TEST_OBSERVATION_MISSING"],
} as const satisfies Record<ReportCondition["metric"], readonly string[]>;
const reasonSchema = z.enum([
  "SATISFIED",
  "THRESHOLD_NOT_MET",
  "OBSERVATION_MISSING",
  "ZERO_DENOMINATOR",
  "AUDIT_MISSING",
  "INCOMPLETE_FINDING_COUNT",
  "BASELINE_MISSING",
  "BASELINE_MISMATCH",
  "FINDINGS_NOT_COMPARABLE",
  "RULE_MISSING",
  "RULE_EXCLUDED",
  "RULE_UNEVALUATED",
  "RULE_NOT_APPLICABLE",
  "TEST_TARGET_UNDECLARED",
  "TEST_OBSERVATION_MISSING",
]);
const conditionResult = z.strictObject({
  requested: reportCondition,
  actual: z.union([count, fraction, z.boolean(), z.null()]),
  lowerBound: count.nullable(),
  status: z.enum(["pass", "fail", "unavailable"]),
  reason: reasonSchema,
});
const checkPayload = z.strictObject({
  inputKind: inputKindSchema,
  inputDigest: sha256Hex,
  baselineDigest: sha256Hex.nullable(),
  expectedBaselineDigest: sha256Hex.nullable(),
  baselineReason: baselineReasonSchema.nullable(),
  safetyBlockers: count,
  gateDigest: sha256Hex,
  conditions: z.array(conditionResult).min(1).max(64),
});
const dispositionSchema = z.strictObject({
  execution: z.literal("complete"),
  evidence: evidenceSchema,
  decision: z.enum([
    "blocked",
    "insufficient-evidence",
    "meets-stated-criteria",
  ]),
  gate: z.enum(["pass", "fail"]),
});

type Evidence = z.output<typeof evidenceSchema>;
type BaselineReason = z.output<typeof baselineReasonSchema> | null;
type ConditionResult = z.output<typeof conditionResult>;
type Actual = ConditionResult["actual"];
type MissingReason =
  (typeof unavailableReasons)[keyof typeof unavailableReasons][number];

function baselineProblem(
  actual: string | null,
  expected: string | null,
): BaselineReason {
  if (expected === null || actual === expected) return null;
  return actual === null ? "BASELINE_MISSING" : "BASELINE_MISMATCH";
}

function decide(
  evidence: Evidence,
  baseline: BaselineReason,
  safetyBlockers: number,
  conditions: readonly ConditionResult[],
): z.output<typeof dispositionSchema> {
  const blocked =
    baseline === "BASELINE_MISMATCH" ||
    safetyBlockers > 0 ||
    conditions.some(({ status }) => status === "fail");
  const failed =
    blocked ||
    baseline !== null ||
    conditions.some(({ status }) => status !== "pass");
  return {
    execution: "complete",
    evidence,
    decision: blocked
      ? "blocked"
      : failed || evidence === "partial"
        ? "insufficient-evidence"
        : "meets-stated-criteria",
    gate: failed ? "fail" : "pass",
  };
}

function testActual(
  requested: ReportCondition,
  actual: Exclude<Actual, null>,
): boolean | null {
  const { expected, operator } = requested;
  if (typeof expected === "number")
    return typeof actual === "number"
      ? matchesThreshold(actual, operator, expected)
      : null;
  if (typeof expected === "boolean")
    return typeof actual === "boolean" ? actual === expected : null;
  return typeof actual === "object"
    ? matchesFraction(actual, operator, expected)
    : null;
}

function measured(
  requested: ReportCondition,
  actual: Exclude<Actual, null>,
): ConditionResult {
  const pass = testActual(requested, actual);
  return {
    requested,
    actual,
    lowerBound: null,
    status: pass ? "pass" : "fail",
    reason: pass ? "SATISFIED" : "THRESHOLD_NOT_MET",
  };
}

function missing(
  requested: ReportCondition,
  reason: MissingReason,
): ConditionResult {
  return {
    requested,
    actual: null,
    lowerBound: null,
    status: "unavailable",
    reason,
  };
}

function incompleteCount(
  requested: Extract<
    ReportCondition,
    { metric: "confirmed-findings" | "new-blockers" }
  >,
  lowerBound: number,
): ConditionResult {
  // A lower bound can prove a maximum or equality condition failed. It cannot prove a pass.
  const fails = requested.operator !== "gte" && lowerBound > requested.expected;
  return {
    requested,
    actual: null,
    lowerBound,
    status: fails ? "fail" : "unavailable",
    reason: "INCOMPLETE_FINDING_COUNT",
  };
}

function digest(
  disposition: z.output<typeof dispositionSchema>,
  payload: z.output<typeof checkPayload>,
) {
  return payloadDigest("check-result", { disposition, payload });
}

function gateConfigDigest(
  expectedBaselineDigest: string | null,
  conditions: ReportCondition[],
) {
  return payloadDigest("gate", {
    kind: "gate",
    schemaVersion: "1.0",
    target: "saved-report",
    ...(expectedBaselineDigest === null
      ? {}
      : { baselineDigest: expectedBaselineDigest }),
    conditions,
  });
}

function validCondition(
  result: ConditionResult,
  baseline: BaselineReason,
): boolean {
  const { requested, actual, lowerBound, status, reason } = result;
  if (requested.metric === "new-blockers" && baseline !== null)
    return (
      actual === null &&
      lowerBound === null &&
      status === "unavailable" &&
      reason === baseline
    );
  if (reason === "BASELINE_MISSING" || reason === "BASELINE_MISMATCH")
    return false;
  if (actual !== null) {
    if (
      requested.metric === "required-test" ||
      (requested.metric === "required-rule" && actual !== true)
    )
      return false;
    const pass = testActual(requested, actual);
    return (
      pass !== null &&
      lowerBound === null &&
      status === (pass ? "pass" : "fail") &&
      reason === (pass ? "SATISFIED" : "THRESHOLD_NOT_MET")
    );
  }
  if (reason === "INCOMPLETE_FINDING_COUNT") {
    return (
      lowerBound !== null &&
      (requested.metric === "confirmed-findings" ||
        requested.metric === "new-blockers") &&
      status === incompleteCount(requested, lowerBound).status
    );
  }
  const allowed: readonly string[] = unavailableReasons[requested.metric];
  return (
    lowerBound === null && status === "unavailable" && allowed.includes(reason)
  );
}

export const checkResult = z
  .strictObject({
    kind: z.literal("check-result"),
    schemaVersion,
    disposition: dispositionSchema,
    payload: checkPayload,
    payloadDigest: sha256Hex,
  })
  .superRefine((doc, ctx) => {
    const issue = (message: string, path: (string | number)[]) =>
      ctx.addIssue({ code: "custom", message, path });
    const { disposition, payload } = doc;
    const { baselineDigest, expectedBaselineDigest, conditions, inputKind } =
      payload;
    const baseline = baselineProblem(baselineDigest, expectedBaselineDigest);
    if (
      (inputKind === "result") !== (baselineDigest === null) ||
      payload.baselineReason !== baseline
    )
      issue("INVALID_BASELINE_STATUS", ["payload", "baselineReason"]);
    const ids = new Set<string>();
    for (const [i, result] of conditions.entries()) {
      const { id, scope } = result.requested;
      if (ids.has(id))
        issue("DUPLICATE_GATE_CONDITION", [
          "payload",
          "conditions",
          i,
          "requested",
          "id",
        ]);
      ids.add(id);
      if (scope === "comparison" && expectedBaselineDigest === null)
        issue("BASELINE_REQUIRED", ["payload", "expectedBaselineDigest"]);
      if (!validCondition(result, baseline))
        issue("INVALID_CONDITION_RESULT", ["payload", "conditions", i]);
    }
    if (
      payload.gateDigest !==
      gateConfigDigest(
        expectedBaselineDigest,
        conditions.map(({ requested }) => requested),
      )
    )
      issue("RESULT_DIGEST_MISMATCH", ["payload", "gateDigest"]);
    const expected = decide(
      disposition.evidence,
      baseline,
      payload.safetyBlockers,
      conditions,
    );
    if (
      disposition.decision !== expected.decision ||
      disposition.gate !== expected.gate
    )
      issue("INVALID_DISPOSITION", ["disposition"]);
    if (doc.payloadDigest !== digest(disposition, payload))
      issue("RESULT_DIGEST_MISMATCH", ["payloadDigest"]);
  });

export type CheckResult = z.output<typeof checkResult>;

function ratio(
  requested: ReportCondition,
  numerator: number | null,
  denominator: number | null,
): ConditionResult {
  if (denominator === 0) return missing(requested, "ZERO_DENOMINATOR");
  if (numerator === null || denominator === null)
    return missing(requested, "OBSERVATION_MISSING");
  const actual: Fraction = { numerator, denominator };
  return measured(requested, actual);
}

function observedCount(
  requested: ReportCondition,
  actual: number | null,
): ConditionResult {
  return actual === null
    ? missing(requested, "OBSERVATION_MISSING")
    : measured(requested, actual);
}

function rank(finding: FindingFact): number {
  return severities.indexOf(finding.severity);
}

function evaluate(
  input: CheckInput,
  facts: ReportFacts,
  requested: ReportCondition,
  baseline: BaselineReason,
): ConditionResult {
  const { audit, roster, results } = facts;
  switch (requested.metric) {
    case "account-coverage":
      return ratio(requested, roster.included, roster.declared);
    case "audit-coverage":
      return audit === null
        ? missing(requested, "AUDIT_MISSING")
        : ratio(
            requested,
            audit.evaluated,
            audit.applicableOrUnresolved + audit.excluded,
          );
    case "unknown-rate":
      return ratio(requested, results.unresolvedAccounts, roster.included);
    case "direct-loss-rate-upper":
      return ratio(
        requested,
        results.directLossUpper,
        results.directLossDenominator,
      );
    case "unknown-accounts":
      return observedCount(requested, results.unresolvedAccounts);
    case "direct-loss-upper":
      return observedCount(requested, results.directLossUpper);
    case "recovery-attempts":
      return observedCount(requested, results.recoveryAttempts);
    case "recovery-peak-attempts":
      return observedCount(requested, results.recoveryPeakAttempts);
    case "recovery-backlog":
      return observedCount(requested, results.recoveryBacklog);
    case "required-test":
      return missing(
        requested,
        facts.testEvidence?.targets.includes(requested.target)
          ? "TEST_OBSERVATION_MISSING"
          : "TEST_TARGET_UNDECLARED",
      );
    case "required-rule": {
      if (audit === null) return missing(requested, "AUDIT_MISSING");
      let found = false;
      let evaluated = false;
      let excluded = false;
      for (const row of audit.checks) {
        if (row.rule !== requested.rule) continue;
        found = true;
        switch (row.disposition) {
          case "excluded":
            excluded = true;
            break;
          case "unresolved":
            return missing(requested, "RULE_UNEVALUATED");
          case "evaluated":
            evaluated = true;
            break;
          case "not-applicable":
            break;
        }
      }
      if (excluded) return missing(requested, "RULE_EXCLUDED");
      if (!found) return missing(requested, "RULE_MISSING");
      if (!evaluated) return missing(requested, "RULE_NOT_APPLICABLE");
      return measured(requested, true);
    }
    case "confirmed-findings": {
      if (audit === null) return missing(requested, "AUDIT_MISSING");
      const minimum = severities.indexOf(requested.minimumSeverity);
      let total = 0;
      let incomplete = false;
      for (const row of audit.checks) {
        if (rank(row) < minimum) continue;
        if (row.status === "confirmed-finding") total++;
        if (row.status === "not-evaluated") incomplete = true;
      }
      return incomplete
        ? incompleteCount(requested, total)
        : measured(requested, total);
    }
    case "new-blockers": {
      if (baseline !== null) return missing(requested, baseline);
      if (input.kind !== "comparison")
        return missing(requested, "BASELINE_MISSING");
      if (!input.payload.comparability.findings)
        return missing(requested, "FINDINGS_NOT_COMPARABLE");
      const minimum = severities.indexOf(requested.minimumSeverity);
      let total = 0;
      let incomplete = false;
      for (const { change, before, after } of input.payload.findings) {
        if (change === "expired-waiver") continue;
        if (after === null) {
          if (
            change === "newly-unevaluated" &&
            before !== null &&
            rank(before) >= minimum
          )
            incomplete = true;
          continue;
        }
        if (rank(after) < minimum) continue;
        if (
          after.status === "not-evaluated" ||
          (after.status === "confirmed-finding" &&
            before?.status === "not-evaluated")
        ) {
          incomplete = true;
        } else if (
          after.status === "confirmed-finding" &&
          (before?.status !== "confirmed-finding" || rank(before) < minimum)
        ) {
          total++;
        }
      }
      return incomplete
        ? incompleteCount(requested, total)
        : measured(requested, total);
    }
  }
}

export function checkFacts(input: CheckInput, gate: ReportGate): CheckResult {
  const facts = input.kind === "result" ? input.facts : input.payload.after;
  const baselineDigest =
    input.kind === "result" ? null : input.payload.before.digest;
  const expectedBaselineDigest = gate.baselineDigest ?? null;
  const baselineReason = baselineProblem(
    baselineDigest,
    expectedBaselineDigest,
  );
  const conditions = gate.conditions.map((requested) =>
    evaluate(input, facts, requested, baselineReason),
  );
  let safetyBlockers = 0;
  for (const check of facts.audit?.checks ?? [])
    if (check.severity === "critical" && check.status === "confirmed-finding")
      safetyBlockers++;
  const disposition = decide(
    input.kind === "result" ? facts.evidence : input.disposition.evidence,
    baselineReason,
    safetyBlockers,
    conditions,
  );
  const payload = {
    inputKind: input.kind,
    inputDigest: input.kind === "result" ? facts.digest : input.payloadDigest,
    baselineDigest,
    expectedBaselineDigest,
    baselineReason,
    safetyBlockers,
    gateDigest: gateConfigDigest(expectedBaselineDigest, gate.conditions),
    conditions,
  };
  return {
    kind: "check-result",
    schemaVersion: "1.0",
    disposition,
    payload,
    payloadDigest: digest(disposition, payload),
  };
}
