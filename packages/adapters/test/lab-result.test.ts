import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import {
  decodeDocument,
  type LabResultDocument,
} from "../src/contracts/index.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const passed = {
  target: "probe",
  status: "passed",
  at: "2027-01-01T00:00:00Z",
  expiresAt: "2027-01-02T00:00:00Z",
} as const;
const failed = {
  target: "Probe",
  status: "failed",
  at: "2027-01-04T00:00:00.1Z",
  expiresAt: "2027-01-05T00:00:00Z",
} as const;
const unrun = {
  target: "extra-probe",
  status: "unrun",
  at: null,
  expiresAt: null,
} as const;
const fixture = {
  kind: "lab-result",
  schemaVersion: "1.0",
  id: "fixture",
  basis: "synthetic-fixture",
  scope: {
    rp: "local-rp",
    environment: "local-lab",
    asOf: "2027-01-03T00:00:00Z",
    inventoryDigest: "a".repeat(64),
    policyDigest: "b".repeat(64),
    environmentDigest: "c".repeat(64),
  },
  tests: [passed, unrun, failed],
} satisfies LabResultDocument;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const withTests = (...tests: unknown[]) => ({ ...fixture, tests });
const portable = new Ajv2020({ strict: true, ownProperties: true }).compile(
  exportSchema("lab-result"),
);

function rejection(
  input: unknown,
  path: string,
  code: string,
  message: string,
) {
  expect(() => decodeDocument(encode(input))).toThrowError(
    expect.objectContaining({ name: "ContractError", code, path, message }),
  );
}

test("normalizes and sorts lab results without checking freshness", () => {
  expect(portable(fixture)).toBe(true);
  const expected = {
    ...fixture,
    scope: { ...fixture.scope, asOf: "2027-01-03T00:00:00.000Z" },
    tests: [
      {
        ...failed,
        at: "2027-01-04T00:00:00.100Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
      },
      unrun,
      {
        ...passed,
        at: "2027-01-01T00:00:00.000Z",
        expiresAt: "2027-01-02T00:00:00.000Z",
      },
    ],
  };
  expect(decodeDocument(encode(fixture))).toEqual(expected);
  expect(decodeDocument(encode(withTests(unrun, failed, passed)))).toEqual(
    expected,
  );
});

test("accepts one to 128 targets without truncation", () => {
  expect(decodeDocument(encode(withTests(unrun)))).toEqual({
    ...fixture,
    scope: { ...fixture.scope, asOf: "2027-01-03T00:00:00.000Z" },
    tests: [unrun],
  });
  const rows = Array.from({ length: 129 }, (_, index) => ({
    ...unrun,
    target: `probe-${String(index).padStart(3, "0")}`,
  }));
  const allowed = rows.slice(0, 128);
  const input = withTests(...allowed.toReversed());
  expect(portable(input)).toBe(true);
  expect(decodeDocument(encode(input))).toMatchObject({ tests: allowed });
  for (const bad of [withTests(), withTests(...rows)]) {
    expect(portable(bad)).toBe(false);
    rejection(
      bad,
      "/tests",
      "INVALID_DOCUMENT",
      "Correct the input at the indicated location.",
    );
  }
});

test.each([
  ["unknown basis", { ...fixture, basis: "actual-observation" }, "/basis"],
  [
    "noncanonical status",
    withTests({ ...passed, status: "Passed" }),
    "/tests/0/status",
  ],
  [
    "unknown status",
    withTests({ ...passed, status: "PRIVATE_VALUE" }),
    "/tests/0/status",
  ],
  ["null start", withTests({ ...passed, at: null }), "/tests/0/at"],
  [
    "null expiry",
    withTests({ ...failed, expiresAt: null }),
    "/tests/0/expiresAt",
  ],
  ["unrun start", withTests({ ...unrun, at: passed.at }), "/tests/0/at"],
  [
    "unrun expiry",
    withTests({ ...unrun, expiresAt: passed.expiresAt }),
    "/tests/0/expiresAt",
  ],
  [
    "missing times",
    withTests({ target: unrun.target, status: unrun.status }),
    "/tests/0/at",
  ],
  [
    "non-UTC time",
    withTests({ ...passed, at: "2027-01-01T00:00:00+00:00" }),
    "/tests/0/at",
  ],
  [
    "invalid target alias",
    withTests({ ...unrun, target: "private/path" }),
    "/tests/0/target",
  ],
  [
    "invalid digest",
    {
      ...fixture,
      scope: { ...fixture.scope, inventoryDigest: "A".repeat(64) },
    },
    "/scope/inventoryDigest",
  ],
  ["extra document field", { ...fixture, PRIVATE_KEY: "PRIVATE_VALUE" }, ""],
  [
    "extra scope field",
    { ...fixture, scope: { ...fixture.scope, PRIVATE_KEY: "PRIVATE_VALUE" } },
    "/scope",
  ],
  [
    "extra test field",
    withTests({ ...unrun, PRIVATE_KEY: "PRIVATE_VALUE" }),
    "/tests/0",
  ],
] as const)("rejects %s without printing raw input", (_name, input, path) => {
  expect(portable(input)).toBe(false);
  rejection(
    input,
    path,
    "INVALID_DOCUMENT",
    "Correct the input at the indicated location.",
  );
});

test("checks calendar dates and strict chronology after UTC normalization", () => {
  rejection(
    withTests({ ...passed, at: "2027-02-29T00:00:00Z" }),
    "/tests/0/at",
    "INVALID_UTC",
    "Use a valid UTC date and time ending in Z.",
  );
  for (const expiresAt of [
    "2027-01-01T00:00:00.000Z",
    "2026-12-31T23:59:59.999Z",
  ]) {
    rejection(
      withTests({ ...passed, expiresAt }),
      "/tests/0/expiresAt",
      "INVALID_CHRONOLOGY",
      "Check the order of the recorded times.",
    );
  }
});

test("rejects a repeated target even if its status differs", () => {
  rejection(
    withTests(passed, { ...unrun, target: passed.target }),
    "/tests/1/target",
    "DUPLICATE_REFERENCE",
    "List each evidence reference or dependency only once.",
  );
});

test("reads a structural validation report for a lab result", () => {
  const report = {
    kind: "validation",
    schemaVersion: "1.0",
    inputKind: "lab-result",
    notice:
      "Document structure only. Evidence and readiness were not assessed.",
    disposition: {
      execution: "complete",
      decision: "unevaluated",
      evidence: "not-applicable",
      gate: "not-requested",
    },
    conditions: [],
    summary: {
      basis: "document-structure",
      semanticDigest: "d".repeat(64),
    },
  };
  expect(decodeDocument(encode(report))).toEqual(report);
});
