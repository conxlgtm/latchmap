import { z } from "zod";
import { marginalSummary } from "./cohort-marginals.ts";
import { condition, type GateCondition, metricConditions } from "./controls.ts";
import { inventoryManifest } from "./documents.ts";
import { count, schemaVersion, sha256Hex } from "./wire.ts";

const structure = z.strictObject({ basis: z.literal("document-structure") });
const fingerprintSummary = structure.extend({ semanticDigest: sha256Hex });
const receiptSummary = structure.extend({
  inputArtifacts: count,
  outputArtifacts: count,
});
const gateSummary = structure.extend({ conditionCount: count.min(1).max(2) });
const declaredCoverage = inventoryManifest.shape.snapshot.shape.coverage;
const manifestSummary = z
  .strictObject({
    basis: z.literal("manifest-declarations"),
    declaredScopes: count.min(1),
    declaredFileCount: count
      .min(1)
      .max(Object.keys(declaredCoverage.shape).length),
    declaredAccountUniverse: count.nullable(),
    declaredCoverage,
  })
  .superRefine((summary, ctx) => {
    // Accounts always has a file. Each other complete table needs one too.
    let required = 1;
    for (const [table, level] of Object.entries(summary.declaredCoverage)) {
      if (table !== "accounts" && level === "complete") required++;
    }
    if (summary.declaredFileCount < required)
      ctx.addIssue({ code: "custom", path: ["declaredFileCount"] });
  });

export type ValidationSummary = z.output<
  | typeof structure
  | typeof fingerprintSummary
  | typeof receiptSummary
  | typeof gateSummary
  | typeof manifestSummary
  | typeof marginalSummary
>;

const structuralNotice =
  "Document structure only. Evidence and readiness were not assessed.";
const marginalNotice =
  "Reported aggregate bounds only. No access forecast or readiness assessment.";
const manifestNotice =
  "Manifest declarations only. No table files were opened. Readiness was not assessed.";
const partialNotice = `Incomplete evidence. ${manifestNotice}` as const;
const verdict = condition.extend({
  actual: z.union([z.boolean(), z.enum(["unknown", "not-applicable"])]),
  reason: z.enum([
    "not-applicable",
    "unknown-account-universe",
    "known-account-universe",
    "unknown-coverage",
    "partial-coverage",
    "complete-coverage",
  ]),
  verdict: z.enum(["pass", "fail"]),
});

export function validationFacts(
  summary: ValidationSummary,
  requestedConditions: readonly GateCondition[],
) {
  let coverage: "partial" | "unknown" | "complete" | "not-applicable" =
    "not-applicable";
  let knownUniverse = false;
  if (summary.basis === "manifest-declarations") {
    const levels = Object.values(summary.declaredCoverage);
    coverage = levels.includes("partial")
      ? "partial"
      : levels.includes("unknown")
        ? "unknown"
        : "complete";
    knownUniverse = summary.declaredAccountUniverse !== null;
  }
  const evidence =
    coverage === "not-applicable"
      ? "not-applicable"
      : coverage === "complete" && knownUniverse
        ? "complete"
        : "partial";
  const notice =
    summary.basis === "marginal-bounds"
      ? marginalNotice
      : evidence === "not-applicable"
        ? structuralNotice
        : evidence === "partial"
          ? partialNotice
          : manifestNotice;
  const conditions = requestedConditions.map(
    (criterion): z.output<typeof verdict> => {
      let actual: z.output<typeof verdict>["actual"];
      let reason: z.output<typeof verdict>["reason"];
      if (coverage === "not-applicable") {
        actual = reason = "not-applicable";
      } else if (criterion.metric === "known-account-universe") {
        actual = knownUniverse ? true : "unknown";
        reason = knownUniverse
          ? "known-account-universe"
          : "unknown-account-universe";
      } else {
        actual = coverage === "unknown" ? "unknown" : coverage === "complete";
        reason =
          coverage === "unknown"
            ? "unknown-coverage"
            : coverage === "partial"
              ? "partial-coverage"
              : "complete-coverage";
      }
      return {
        ...criterion,
        actual,
        reason,
        verdict: actual === true ? "pass" : "fail",
      };
    },
  );
  const disposition = {
    execution: "complete",
    evidence,
    decision: "unevaluated",
    gate:
      conditions.length === 0
        ? "not-requested"
        : conditions.some((c) => c.verdict === "fail")
          ? "fail"
          : "pass",
  } as const;
  return { notice, disposition, conditions } as const;
}

const fields = {
  kind: z.literal("validation"),
  schemaVersion,
  notice: z.enum([
    structuralNotice,
    manifestNotice,
    partialNotice,
    marginalNotice,
  ]),
  disposition: z.strictObject({
    execution: z.literal("complete"),
    decision: z.literal("unevaluated"),
    evidence: z.enum(["complete", "partial", "not-applicable"]),
    gate: z.enum(["not-requested", "fail", "pass"]),
  }),
  conditions: metricConditions(verdict, 0),
};

export const validation = z
  .discriminatedUnion("inputKind", [
    z.strictObject({
      ...fields,
      inputKind: z.literal("inventory-manifest"),
      summary: manifestSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal("receipt"),
      summary: receiptSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal("gate"),
      summary: gateSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal(["scenario", "population", "scenario-grid"]),
      summary: fingerprintSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal("cohort-marginals"),
      summary: marginalSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal([
        "limits",
        "validation",
        "registry",
        "capabilities",
        "policy",
        "policy-history-anchor",
      ]),
      summary: structure,
    }),
  ])
  .superRefine((report, ctx) => {
    const facts = validationFacts(report.summary, report.conditions);
    if (report.notice !== facts.notice)
      ctx.addIssue({ code: "custom", path: ["notice"] });
    for (const field of ["gate", "evidence"] as const) {
      if (report.disposition[field] !== facts.disposition[field])
        ctx.addIssue({ code: "custom", path: ["disposition", field] });
    }
    for (const [index, expected] of facts.conditions.entries()) {
      const given = report.conditions[index];
      for (const field of ["actual", "reason", "verdict"] as const) {
        if (given?.[field] !== expected[field])
          ctx.addIssue({ code: "custom", path: ["conditions", index, field] });
      }
    }
  });
