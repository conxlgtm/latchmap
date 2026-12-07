import { z } from "zod";
import {
  defaultLimits,
  maxInventoryRows,
  maxInventoryStreamBytes,
} from "./budgets.ts";
import { reportGate } from "./ci-gate.ts";
import { schemaVersion } from "./wire.ts";

function budget(ceiling: number, defaultValue = ceiling) {
  return z.number().int().min(1).max(ceiling).default(defaultValue);
}

export const limits = z.strictObject({
  kind: z.literal("limits"),
  schemaVersion,
  maxInputBytes: budget(defaultLimits.maxInputBytes),
  maxInventoryBytes: budget(defaultLimits.maxInventoryBytes),
  maxRecordBytes: budget(defaultLimits.maxRecordBytes),
  maxStreamBytes: budget(maxInventoryStreamBytes, defaultLimits.maxStreamBytes),
  maxDepth: budget(defaultLimits.maxDepth),
  maxRows: budget(maxInventoryRows, defaultLimits.maxRows),
  maxAccounts: budget(defaultLimits.maxAccounts),
  maxOutputBytes: budget(defaultLimits.maxOutputBytes),
  maxScratchBytes: budget(defaultLimits.maxScratchBytes),
  maxImportMs: budget(defaultLimits.maxImportMs),
  maxImportErrors: budget(defaultLimits.maxImportErrors),
});

const metrics = ["complete-coverage", "known-account-universe"] as const;
export const condition = z.strictObject({
  metric: z.enum(metrics),
  operator: z.literal("eq"),
  expected: z.literal(true),
  scope: z.literal("input-snapshot"),
  missing: z.literal("fail"),
});

export type GateCondition = z.output<typeof condition>;

export function metricConditions<
  T extends z.ZodType<{ metric: GateCondition["metric"] }>,
>(item: T, minimum: 0 | 1) {
  return z
    .array(item)
    .min(minimum)
    .max(metrics.length)
    .superRefine((conditions, ctx) => {
      for (const [index, item] of conditions.entries()) {
        if (conditions.findIndex((c) => c.metric === item.metric) !== index) {
          ctx.addIssue({ code: "custom", path: [index, "metric"] });
          return;
        }
      }
    })
    .meta({
      allOf: metrics.map((metric) => ({
        contains: {
          type: "object",
          properties: { metric: { const: metric } },
          required: ["metric"],
        },
        type: "array",
        minContains: 0,
        maxContains: 1,
      })),
    });
}

export const coverageGate = z.strictObject({
  kind: z.literal("gate"),
  schemaVersion,
  conditions: metricConditions(
    condition.extend({
      scope: condition.shape.scope.default("input-snapshot"),
      missing: condition.shape.missing.default("fail"),
    }),
    1,
  ),
});

export const gate = z.union([coverageGate, reportGate]);
