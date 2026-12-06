import { z } from "zod";
import { defaultLimits } from "./budgets.ts";
import { reportGate } from "./ci-gate.ts";
import { marginalSummary } from "./cohort-marginals.ts";
import { condition, type GateCondition, metricConditions } from "./controls.ts";
import { inventoryManifest } from "./documents.ts";
import { providerTotalsSummary } from "./provider-totals.ts";
import {
  count,
  coverage as coverageLevel,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

const structure = z.strictObject({ basis: z.literal("document-structure") });
const savedResultSummary = z.strictObject({
  basis: z.literal("saved-result"),
  command: z.enum(["assess", "audit", "simulate"]),
  payloadDigest: sha256Hex,
  savedEvidence: z.enum(["complete", "partial", "not-applicable"]),
});

const fingerprintSummary = structure.extend({ semanticDigest: sha256Hex });
const receiptSummary = structure.extend({
  inputArtifacts: count,
  outputArtifacts: count,
});
const gateSummary = z.union([
  structure.extend({ conditionCount: count.min(1).max(2) }),
  structure.extend({
    target: reportGate.shape.target,
    conditionCount: count.min(1).max(64),
  }),
]);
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

const inventorySummary = z
  .strictObject({
    basis: z.literal("inventory"),
    asOf: utc,
    declaredScopes: count.min(1),
    declaredAccountUniverse: count.nullable(),
    declaredCoverage,
    accountPathCoverage: coverageLevel,
    rows: z.strictObject({
      accounts: count.max(defaultLimits.maxAccounts),
      credentials: count.max(defaultLimits.maxRows),
      methods: count.max(defaultLimits.maxRows),
      evidence: count.max(defaultLimits.maxRows),
      sessions: count.max(defaultLimits.maxRows),
    }),
    semanticDigest: sha256Hex,
  })
  .superRefine((summary, ctx) => {
    const total = summary.declaredAccountUniverse;
    if (
      total !== null &&
      (summary.rows.accounts > total ||
        (summary.declaredCoverage.accounts === "complete" &&
          summary.rows.accounts < total))
    )
      ctx.addIssue({ code: "custom", path: ["rows", "accounts"] });
    if (
      Object.values(summary.rows).reduce((sum, rows) => sum + rows, 0) >
      defaultLimits.maxRows
    )
      ctx.addIssue({ code: "custom", path: ["rows"] });
    if (summary.rows.accounts === 0) {
      for (const name of ["credentials", "methods", "sessions"] as const)
        if (summary.rows[name] !== 0)
          ctx.addIssue({ code: "custom", path: ["rows", name] });
      if (summary.accountPathCoverage !== "complete")
        ctx.addIssue({ code: "custom", path: ["accountPathCoverage"] });
    }
  });

export type ValidationSummary = z.output<
  | typeof structure
  | typeof fingerprintSummary
  | typeof receiptSummary
  | typeof gateSummary
  | typeof manifestSummary
  | typeof savedResultSummary
  | typeof inventorySummary
  | typeof marginalSummary
  | typeof providerTotalsSummary
>;

const structuralNotice =
  "Document structure only. Evidence and readiness were not assessed.";
const marginalNotice =
  "Reported aggregate bounds only. No access forecast or readiness assessment.";
const totalsNotice =
  "Reported credential totals only. Account-level metrics are unavailable.";
const manifestNotice =
  "Manifest declarations only. No table files were opened. Readiness was not assessed.";
const partialNotice = `Incomplete evidence. ${manifestNotice}` as const;
const inventoryNotice =
  "Inventory structure and recorded coverage only. Readiness was not assessed.";
const partialInventoryNotice =
  `Incomplete evidence. ${inventoryNotice}` as const;
const savedResultNotice =
  "Saved result structure, digest, and totals verified. Readiness was not assessed.";

function validationNotice(basis: ValidationSummary["basis"], partial: boolean) {
  switch (basis) {
    case "saved-result":
      return savedResultNotice;
    case "inventory":
      return partial ? partialInventoryNotice : inventoryNotice;
    case "manifest-declarations":
      return partial ? partialNotice : manifestNotice;
    case "marginal-bounds":
      return marginalNotice;
    case "provider-totals":
      return totalsNotice;
    case "document-structure":
      return structuralNotice;
  }
}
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
  if (
    summary.basis === "manifest-declarations" ||
    summary.basis === "inventory"
  ) {
    const levels = Object.values(summary.declaredCoverage);
    if (summary.basis === "inventory") levels.push(summary.accountPathCoverage);
    coverage = levels.includes("partial")
      ? "partial"
      : levels.includes("unknown")
        ? "unknown"
        : "complete";
    knownUniverse = summary.declaredAccountUniverse !== null;
  } else if (summary.basis === "provider-totals") {
    coverage = "unknown";
    knownUniverse = summary.input.accountUniverse !== null;
  }
  const evidence =
    coverage === "not-applicable"
      ? "not-applicable"
      : coverage === "complete" && knownUniverse
        ? "complete"
        : "partial";
  const notice = validationNotice(summary.basis, evidence === "partial");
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
    inventoryNotice,
    partialInventoryNotice,
    marginalNotice,
    totalsNotice,
    savedResultNotice,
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
      inputKind: z.literal("inventory"),
      summary: inventorySummary,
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
      inputKind: z.literal("result"),
      summary: savedResultSummary,
      conditions: z.array(verdict).max(0),
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal([
        "scenario",
        "population",
        "scenario-grid",
        "environment",
        "rule-configuration",
        "lab-result",
        "comparison",
        "check-result",
      ]),
      summary: fingerprintSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal("cohort-marginals"),
      summary: marginalSummary,
    }),
    z.strictObject({
      ...fields,
      inputKind: z.literal("provider-totals"),
      summary: providerTotalsSummary,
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
