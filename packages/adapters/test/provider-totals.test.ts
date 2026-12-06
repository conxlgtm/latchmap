import { expect, test } from "vitest";
import {
  decodeDocument,
  summarizeProviderTotals,
  validationFacts,
} from "../src/contracts/index.ts";
import type { GateCondition } from "../src/contracts/controls.ts";

const source = {
  kind: "provider-totals",
  schemaVersion: "1.0",
  asOf: "2026-12-01T00:00:00Z",
  sourceClass: "synthetic",
  rp: "demo",
  mappingRevision: "totals-v1",
  accountUniverse: null,
  algorithms: [
    { alg: -7, credentials: 18 },
    { alg: -257, credentials: 0 },
  ] as const,
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
function summarize(input: unknown) {
  const doc = decodeDocument(encode(input));
  if (doc.kind !== "provider-totals")
    throw new Error("Expected provider totals");
  return summarizeProviderTotals(doc);
}

test("normalizes group order and distinguishes unresolved, absent, and zero groups", () => {
  const unresolved = { alg: null, credentials: 2 };
  const [es256, rs256] = source.algorithms;
  const summary = summarize({
    ...source,
    algorithms: [unresolved, es256, rs256],
  });
  expect(summary.input.algorithms).toEqual([rs256, es256, unresolved]);
  expect(summary.credentialRows).toBe(20);
  expect(summary.semanticDigest).toBe(
    summarize({ ...source, algorithms: [rs256, es256, unresolved] })
      .semanticDigest,
  );
  expect(summarize(source).semanticDigest).not.toBe(
    summarize({ ...source, algorithms: [es256] }).semanticDigest,
  );
  expect(summarize(source).semanticDigest).not.toBe(
    summarize({ ...source, algorithms: [es256, { ...rs256, alg: null }] })
      .semanticDigest,
  );
  expect(
    summarize({ ...source, accountUniverse: 0, algorithms: [rs256] })
      .credentialRows,
  ).toBe(0);
});

test.each([
  [{ ...source, extra: true }, ""],
  [
    { ...source, algorithms: [{ alg: -7, credentials: 0, extra: true }] },
    "/algorithms/0",
  ],
  [{ ...source, algorithms: [] }, "/algorithms"],
  [
    {
      ...source,
      algorithms: Array.from({ length: 4097 }, (_, alg) => ({
        alg,
        credentials: 0,
      })),
    },
    "/algorithms",
  ],
  [
    {
      ...source,
      algorithms: [
        { alg: -7, credentials: 1 },
        { alg: -7, credentials: 2 },
      ],
    },
    "/algorithms/1/alg",
  ],
  [
    {
      ...source,
      algorithms: [
        { alg: null, credentials: 1 },
        { alg: null, credentials: 0 },
      ],
    },
    "/algorithms/1/alg",
  ],
  [{ ...source, accountUniverse: 0 }, "/accountUniverse"],
] as const)("rejects invalid provider totals (case %#)", (input, path) => {
  expect(() => decodeDocument(encode(input))).toThrowError(
    expect.objectContaining({ code: "INVALID_DOCUMENT", path }),
  );
});

test("bounds the combined credential count without treating it as an account count", () => {
  const maximum = {
    ...source,
    accountUniverse: 1,
    algorithms: [{ alg: -7, credentials: Number.MAX_SAFE_INTEGER }],
  };
  expect(summarize(maximum).credentialRows).toBe(Number.MAX_SAFE_INTEGER);
  expect(() =>
    summarize({
      ...maximum,
      algorithms: [...maximum.algorithms, { alg: null, credentials: 1 }],
    }),
  ).toThrowError(
    expect.objectContaining({ code: "INVALID_NUMBER", path: "/algorithms" }),
  );
});

const universe: GateCondition = {
  metric: "known-account-universe",
  operator: "eq",
  expected: true,
  scope: "input-snapshot",
  missing: "fail",
};
const coverage: GateCondition = { ...universe, metric: "complete-coverage" };
function reportFor(input: unknown) {
  const summary = summarize(input);
  return {
    kind: "validation",
    schemaVersion: "1.0",
    inputKind: "provider-totals",
    summary,
    ...validationFacts(summary, [universe, coverage]),
  };
}

test("known universe never implies complete coverage", () => {
  const unknown = reportFor(source);
  expect(unknown.disposition).toMatchObject({
    evidence: "partial",
    gate: "fail",
  });
  expect(unknown.conditions).toMatchObject([
    { actual: "unknown", reason: "unknown-account-universe", verdict: "fail" },
    { actual: "unknown", reason: "unknown-coverage", verdict: "fail" },
  ]);
  const known = reportFor({ ...source, accountUniverse: 20 });
  expect(known.disposition).toMatchObject({
    evidence: "partial",
    gate: "fail",
  });
  expect(known.conditions[0]).toMatchObject({
    actual: true,
    reason: "known-account-universe",
    verdict: "pass",
  });
  expect(validationFacts(known.summary, [universe]).disposition).toMatchObject({
    evidence: "partial",
    gate: "pass",
  });
  expect(decodeDocument(encode(known))).toEqual(known);
});

test.each([
  ["credentialRows", 0],
  ["semanticDigest", "0".repeat(64)],
] as const)("rejects a validation report with a forged %s", (field, value) => {
  const report = reportFor(source);
  expect(() =>
    decodeDocument(
      encode({
        ...report,
        summary: { ...report.summary, [field]: value },
      }),
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "INVALID_DOCUMENT",
      path: `/summary/${field}`,
    }),
  );
});

test.each([
  [
    '"accountUniverse":20',
    '"accountUniverse":20.0000000000000001',
    "/accountUniverse",
    "/summary/input/accountUniverse",
  ],
  [
    '"alg":-7',
    '"alg":-7.00000000000000001',
    "/algorithms/0/alg",
    "/summary/input/algorithms/1/alg",
  ],
  [
    '"credentials":18',
    '"credentials":18.0000000000000001',
    "/algorithms/0/credentials",
    "/summary/input/algorithms/1/credentials",
  ],
  [
    '"credentialRows":18',
    '"credentialRows":18.0000000000000001',
    null,
    "/summary/credentialRows",
  ],
] as const)(
  "rejects rounded integers in %s",
  (old, replacement, sourcePath, reportPath) => {
    const known = { ...source, accountUniverse: 20 };
    const inputs = [
      [reportFor(known), reportPath],
      ...(sourcePath === null ? [] : ([[known, sourcePath]] as const)),
    ] as const;
    for (const [input, path] of inputs) {
      const altered = JSON.stringify(input).replace(old, replacement);
      expect(() => decodeDocument(Buffer.from(altered))).toThrowError(
        expect.objectContaining({ code: "INVALID_NUMBER", path }),
      );
    }
  },
);
