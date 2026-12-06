import { auditRuleIds } from "@latchmap/core/audit-input";
import { z } from "zod";
import { invalidArithmetic } from "./result-fields.ts";
import { alias, count, schemaVersion, sha256Hex } from "./wire.ts";

export const severities = [
  "info",
  "low",
  "medium",
  "high",
  "critical",
] as const;
export const severity = z.enum(severities);
const operator = z.enum(["eq", "lte", "gte"]);
export const fraction = z
  .strictObject({ numerator: count, denominator: count.min(1) })
  .superRefine(({ numerator, denominator }, ctx) => {
    if (numerator > denominator) invalidArithmetic(ctx, ["numerator"]);
  });
const common = { id: alias, missing: z.literal("fail") };
const reportScope = { ...common, scope: z.literal("report") };
const countCondition = { operator, expected: count };

export const reportCondition = z.discriminatedUnion("metric", [
  z.strictObject({
    ...reportScope,
    ...countCondition,
    metric: z.enum([
      "unknown-accounts",
      "direct-loss-upper",
      "recovery-attempts",
      "recovery-peak-attempts",
      "recovery-backlog",
    ]),
  }),
  z.strictObject({
    ...reportScope,
    operator,
    expected: fraction,
    metric: z.enum([
      "account-coverage",
      "audit-coverage",
      "unknown-rate",
      "direct-loss-rate-upper",
    ]),
  }),
  z.strictObject({
    ...reportScope,
    ...countCondition,
    metric: z.literal("confirmed-findings"),
    minimumSeverity: severity,
  }),
  z.strictObject({
    ...common,
    ...countCondition,
    scope: z.literal("comparison"),
    metric: z.literal("new-blockers"),
    minimumSeverity: severity,
  }),
  z.strictObject({
    ...reportScope,
    metric: z.literal("required-rule"),
    rule: z.enum(auditRuleIds),
    operator: z.literal("eq"),
    expected: z.literal(true),
  }),
  z.strictObject({
    ...reportScope,
    metric: z.literal("required-test"),
    target: alias,
    operator: z.literal("eq"),
    expected: z.literal(true),
  }),
]);

export const reportGate = z
  .strictObject({
    kind: z.literal("gate"),
    schemaVersion,
    target: z.literal("saved-report"),
    baselineDigest: sha256Hex.optional(),
    conditions: z.array(reportCondition).min(1).max(64),
  })
  .superRefine((doc, ctx) => {
    if (
      doc.baselineDigest === undefined &&
      doc.conditions.some(({ scope }) => scope === "comparison")
    )
      ctx.addIssue({
        code: "custom",
        message: "BASELINE_REQUIRED",
        path: ["baselineDigest"],
      });
    const ids = new Set<string>();
    for (const [i, condition] of doc.conditions.entries()) {
      if (ids.has(condition.id))
        ctx.addIssue({
          code: "custom",
          message: "DUPLICATE_GATE_CONDITION",
          path: ["conditions", i, "id"],
        });
      ids.add(condition.id);
    }
  });

export type ReportCondition = z.output<typeof reportCondition>;
export type ReportGate = z.output<typeof reportGate>;
export type Fraction = z.output<typeof fraction>;

export function matchesThreshold<T extends number | bigint>(
  value: T,
  comparison: z.output<typeof operator>,
  expected: T,
): boolean {
  switch (comparison) {
    case "eq":
      return value === expected;
    case "lte":
      return value <= expected;
    case "gte":
      return value >= expected;
  }
}

export function matchesFraction(
  value: Fraction,
  comparison: z.output<typeof operator>,
  expected: Fraction,
): boolean {
  return matchesThreshold(
    BigInt(value.numerator) * BigInt(expected.denominator),
    comparison,
    BigInt(expected.numerator) * BigInt(value.denominator),
  );
}
