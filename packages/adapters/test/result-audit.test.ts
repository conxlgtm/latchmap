import { auditRuleIds } from "@latchmap/core/audit-input";
import { expect, test } from "vitest";
import { z } from "zod";
import { auditPayload, auditReport } from "../src/contracts/result-audit.ts";

const snapshot = "2026-12-05T00:00:00.000Z";
const digest = "a".repeat(64);

function report() {
  const run = {
    evaluated: 1,
    applicableOrUnresolved: 1,
    excluded: 0,
    notApplicable: 0,
  };
  const empty = {
    evaluated: 0,
    applicableOrUnresolved: 0,
    excluded: 0,
    notApplicable: 0,
  };
  const scope = {
    rule: "REC",
    revision: "1",
    component: null,
    rp: "test-rp",
    condition: "independent-recovery-current",
  } as const;
  const expired = {
    ...scope,
    environment: "synthetic",
    owner: "owner",
    issue: "issue-1",
    id: "waiver-1",
    state: "expired",
    expiresAt: snapshot,
  } as const;
  return {
    kind: "result",
    schemaVersion: "1.0",
    command: "audit",
    basis: "declared-evidence",
    catalogVersion: "1",
    asOf: snapshot,
    gateAt: snapshot,
    rp: scope.rp,
    environment: expired.environment,
    outcomes: [
      {
        ...scope,
        disposition: "evaluated",
        status: "confirmed-finding",
        applicability: "applicable",
        severity: "high",
        confidence: { level: "high", reason: "Some paths do not qualify." },
        requiredFacts: ["account-path-evidence"],
        missingReasons: ["account-path-evidence-incomplete"],
        evidence: [
          {
            kind: "inventory-table",
            id: "accounts",
            path: "/inventory/accounts",
          },
        ],
        impact: { unit: "accounts", affected: 2, unknown: 2, denominator: 3 },
        ownerRole: "Recovery owner",
        limitation: "Only recorded paths are assessed.",
        remediation: "Review recovery.",
        retest: "Review the same check after the update.",
        waiver: { ...expired },
      },
    ],
    coverage: {
      global: run,
      byRule: {
        ...Object.fromEntries(auditRuleIds.map((id) => [id, empty])),
        REC: { ...run },
      },
    },
    population: {
      rp: scope.rp,
      asOf: snapshot,
      included: 3,
      declared: 3,
      omitted: 0,
      coverage: "complete",
    },
    expiredWaivers: [expired],
    inputDigests: {
      environment: digest,
      inventory: digest,
      policy: null,
      historyAnchor: null,
      capabilities: null,
      rules: digest,
    },
    sources: [],
  };
}

test("the roster cannot be complete with omissions or establish a known denominator from null", () => {
  const value = report();
  const omitted = {
    ...value,
    population: { ...value.population, declared: 4, omitted: 1 },
  };
  expect(auditPayload.safeParse(omitted).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["population"],
      message: "INCONSISTENT_RESULT",
    }),
  );
  const unknown = {
    ...value,
    population: { ...value.population, declared: null, omitted: null },
    outcomes: value.outcomes.map((outcome) => ({
      ...outcome,
      missingReasons: [],
    })),
  };
  const disposition = {
    execution: "complete",
    evidence: "partial",
    decision: "unevaluated",
    gate: "not-requested",
  };
  expect(auditReport.safeParse({ ...unknown, disposition }).success).toBe(true);
  const falseComplete = {
    ...unknown,
    disposition: { ...disposition, evidence: "complete" },
  };
  expect(auditReport.safeParse(falseComplete).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["disposition", "evidence"],
      message: "INCONSISTENT_RESULT",
    }),
  );
});

test("recounts audit checks and bounds overlapping impacts", () => {
  const value = report();
  expect(auditPayload.safeParse(value).success).toBe(true);
  value.coverage.byRule.REC.evaluated = 0;
  expect(auditPayload.safeParse(value).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["coverage", "byRule", "REC"],
      message: "INCONSISTENT_RESULT",
    }),
  );
  value.coverage.byRule.REC.evaluated = 1;
  const [outcome] = value.outcomes;
  if (!outcome) throw new Error("Expected a synthetic audit outcome");
  outcome.impact.denominator = 2;
  expect(auditPayload.safeParse(value).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["outcomes", 0, "impact"],
      message: "INCONSISTENT_RESULT",
    }),
  );
});

test("requires a finding's expired waiver to match the scoped record", () => {
  const value = report();
  value.expiredWaivers = [];
  expect(auditPayload.safeParse(value).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["outcomes", 0, "waiver"],
      message: "INCONSISTENT_RESULT",
    }),
  );
});

test("rejects private evidence fields and terminal controls", () => {
  const value = report();
  const [first] = value.outcomes;
  if (!first) throw new Error("Expected a synthetic audit outcome");
  expect(
    auditPayload.safeParse({
      ...value,
      outcomes: [
        { ...first, evidence: [{ ...first.evidence[0], account: "example" }] },
      ],
    }).success,
  ).toBe(false);
  first.confidence.reason += "\u001b[31m";
  expect(auditPayload.safeParse(value).success).toBe(false);
});

test("exports a JSON schema and checks integrated evidence status", () => {
  const value = report();
  const disposition = {
    execution: "complete",
    evidence: "partial",
    decision: "unevaluated",
    gate: "not-requested",
  };
  expect(auditReport.safeParse({ ...value, disposition }).success).toBe(true);
  expect(
    auditReport.safeParse({
      ...value,
      disposition: { ...disposition, evidence: "complete" },
    }).error?.issues,
  ).toContainEqual(
    expect.objectContaining({
      path: ["disposition", "evidence"],
      message: "INCONSISTENT_RESULT",
    }),
  );
  expect(z.toJSONSchema(auditPayload)).toMatchObject({
    additionalProperties: false,
  });
  const schema = z.toJSONSchema(auditReport);
  expect(schema.additionalProperties).toBe(false);
  expect(schema.required).toContain("disposition");
});
