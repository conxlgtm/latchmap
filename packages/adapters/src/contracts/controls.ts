import { z } from "zod";
import { defaultLimits } from "./budgets.ts";
import { schemaVersion } from "./wire.ts";

function budget(ceiling: number) {
  return z.number().int().min(1).max(ceiling).default(ceiling);
}

export const limits = z.strictObject({
  kind: z.literal("limits"),
  schemaVersion,
  maxInputBytes: budget(defaultLimits.maxInputBytes),
  maxDepth: budget(defaultLimits.maxDepth),
  maxOutputBytes: budget(defaultLimits.maxOutputBytes),
});

const metrics = ["complete-coverage", "known-account-universe"] as const;
const condition = z.strictObject({
  metric: z.enum(metrics),
  operator: z.literal("eq"),
  expected: z.literal(true),
  scope: z.literal("input-snapshot").default("input-snapshot"),
  missing: z.literal("fail").default("fail"),
});

export const gate = z.strictObject({
  kind: z.literal("gate"),
  schemaVersion,
  conditions: z
    .array(condition)
    .min(1)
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
    }),
});
