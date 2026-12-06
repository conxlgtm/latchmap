import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { validation } from "../src/contracts/validation.ts";

const portable = new Ajv2020({ strict: true }).compile(
  z.toJSONSchema(validation, { target: "draft-2020-12", io: "input" }),
);
const structure = {
  kind: "validation",
  schemaVersion: "1.0",
  inputKind: "limits",
  summary: { basis: "document-structure" },
  notice: "Document structure only. Evidence and readiness were not assessed.",
  disposition: {
    execution: "complete",
    evidence: "not-applicable",
    decision: "unevaluated",
    gate: "not-requested",
  },
  conditions: [],
};
const coverage = {
  metric: "complete-coverage",
  operator: "eq",
  expected: true,
  scope: "input-snapshot",
  missing: "fail",
  actual: true,
  reason: "complete-coverage",
  verdict: "pass",
};
const universe = {
  ...coverage,
  metric: "known-account-universe",
  reason: "known-account-universe",
};
const complete = {
  ...structure,
  inputKind: "inventory-manifest",
  notice:
    "Manifest declarations only. No table files were opened. Readiness was not assessed.",
  summary: {
    basis: "manifest-declarations",
    declaredScopes: 1,
    declaredFileCount: 5,
    declaredAccountUniverse: 0,
    declaredCoverage: {
      accounts: "complete",
      credentials: "complete",
      methods: "complete",
      evidence: "complete",
      sessions: "complete",
    },
  },
  disposition: { ...structure.disposition, evidence: "complete", gate: "pass" },
  conditions: [universe, coverage],
};
const partial = {
  ...complete,
  notice: `Incomplete evidence. ${complete.notice}`,
  summary: {
    ...complete.summary,
    declaredAccountUniverse: null,
    declaredCoverage: {
      ...complete.summary.declaredCoverage,
      accounts: "unknown",
      sessions: "partial",
    },
  },
  disposition: { ...complete.disposition, evidence: "partial", gate: "fail" },
  conditions: [
    { ...coverage, actual: false, verdict: "fail", reason: "partial-coverage" },
    {
      ...universe,
      actual: "unknown",
      verdict: "fail",
      reason: "unknown-account-universe",
    },
  ],
};

describe("saved validation reports", () => {
  test.each([
    structure,
    { ...structure, inputKind: "validation" },
    {
      ...structure,
      inputKind: "gate",
      summary: { ...structure.summary, conditionCount: 2 },
    },
    {
      ...structure,
      inputKind: "receipt",
      summary: { ...structure.summary, inputArtifacts: 0, outputArtifacts: 1 },
    },
    {
      ...structure,
      disposition: { ...structure.disposition, gate: "fail" },
      conditions: [
        {
          ...coverage,
          actual: "not-applicable",
          verdict: "fail",
          reason: "not-applicable",
        },
      ],
    },
    complete,
    partial,
    {
      ...partial,
      summary: { ...complete.summary, declaredAccountUniverse: null },
      disposition: { ...partial.disposition, gate: "pass" },
      conditions: [coverage],
    },
    {
      ...partial,
      summary: {
        ...complete.summary,
        declaredCoverage: {
          ...complete.summary.declaredCoverage,
          methods: "unknown",
        },
      },
      conditions: [
        {
          ...coverage,
          actual: "unknown",
          reason: "unknown-coverage",
          verdict: "fail",
        },
        universe,
      ],
    },
  ])(
    "accepts declared facts without inferring readiness (case %#)",
    (report) => {
      expect(portable(report)).toBe(true);
      expect(validation.parse(report)).toEqual(report);
    },
  );

  test.each([
    { ...complete, inputKind: "validation" },
    { ...structure, inputKind: "receipt" },
    {
      ...structure,
      inputKind: "gate",
      summary: { ...structure.summary, conditionCount: 3 },
    },
    { ...complete, summary: { ...complete.summary, declaredScopes: 0 } },
    { ...complete, summary: { ...complete.summary, declaredFileCount: 6 } },
    {
      ...structure,
      summary: { ...structure.summary, privateAlias: "synthetic" },
    },
    { ...complete, notice: "Readiness verified" },
    {
      ...complete,
      disposition: { ...complete.disposition, decision: "ready" },
    },
    { ...complete, conditions: [{ ...universe, reason: "invented" }] },
    { ...complete, conditions: [{ ...universe, metric: "invented" }] },
    { ...complete, conditions: [coverage, coverage] },
    { ...complete, conditions: [{ ...coverage, missing: "pass" }] },
  ])("refuses invalid structure in both schemas (case %#)", (report) => {
    expect(portable(report)).toBe(false);
    expect(validation.safeParse(report).success).toBe(false);
  });

  test.each([
    [{ ...structure, notice: complete.notice }, ["notice"]],
    [
      { ...structure, disposition: { ...structure.disposition, gate: "pass" } },
      ["disposition", "gate"],
    ],
    [
      {
        ...partial,
        disposition: { ...partial.disposition, evidence: "complete" },
      },
      ["disposition", "evidence"],
    ],
    [
      {
        ...partial,
        disposition: { ...partial.disposition, gate: "not-requested" },
      },
      ["disposition", "gate"],
    ],
    [
      { ...partial, disposition: { ...partial.disposition, gate: "pass" } },
      ["disposition", "gate"],
    ],
    [
      { ...complete, summary: { ...complete.summary, declaredFileCount: 4 } },
      ["summary", "declaredFileCount"],
    ],
    [
      { ...complete, conditions: [{ ...coverage, actual: false }] },
      ["conditions", 0, "actual"],
    ],
    [
      {
        ...complete,
        conditions: [{ ...coverage, reason: "known-account-universe" }],
      },
      ["conditions", 0, "reason"],
    ],
    [
      {
        ...partial,
        conditions: [{ ...partial.conditions[0], verdict: "pass" }],
      },
      ["conditions", 0, "verdict"],
    ],
    [
      {
        ...structure,
        conditions: [universe],
        disposition: { ...structure.disposition, gate: "fail" },
      },
      ["conditions", 0, "actual"],
    ],
  ] as const)(
    "rejects contradictory facts at the affected field (case %#)",
    (report, path) => {
      expect(portable(report)).toBe(true);
      const result = validation.safeParse(report);
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({ path }),
      );
    },
  );
});
