import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import manifest from "../../../fixtures/contracts/documents/valid-manifest.json" with { type: "json" };
import receipt from "../../../fixtures/contracts/documents/valid-receipt.json" with { type: "json" };
import { decodeDocument } from "../src/contracts/read.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const limits = { kind: "limits", schemaVersion: "1.0" };
const gate = { kind: "gate", schemaVersion: "1.0" };
const coverage = {
  metric: "complete-coverage",
  operator: "eq",
  expected: true,
};
const universe = { ...coverage, metric: "known-account-universe" };
const required = { scope: "input-snapshot", missing: "fail" };
const defaults = {
  maxInputBytes: 2097152,
  maxInventoryBytes: 16777216,
  maxRecordBytes: 1048576,
  maxStreamBytes: 4294967296,
  maxDepth: 32,
  maxRows: 10000000,
  maxAccounts: 2000000,
  maxOutputBytes: 33554432,
  maxScratchBytes: 8589934592,
  maxImportMs: 3600000,
  maxImportErrors: 100,
};

const ajv = new Ajv2020({ strict: true, ownProperties: true });
const validLimits = ajv.compile(exportSchema("limits"));
const validGate = ajv.compile(exportSchema("gate"));

function rejection(bytes: Uint8Array, path: string, code = "INVALID_DOCUMENT") {
  expect(() => decodeDocument(bytes)).toThrowError(
    expect.objectContaining({ name: "ContractError", path, code }),
  );
}

describe("limits documents", () => {
  test("fills missing budgets without replacing supplied values", () => {
    for (const overrides of [
      {},
      { maxDepth: 1 },
      defaults,
      { maxRows: 12_000_000, maxStreamBytes: 6_442_450_944 },
    ]) {
      const document = { ...limits, ...overrides };
      expect(validLimits(document)).toBe(true);
      expect(decodeDocument(encode(document))).toEqual({
        ...limits,
        ...defaults,
        ...overrides,
      });
    }
  });

  test.each(
    Object.entries({
      ...defaults,
      maxRows: 12_000_000,
      maxStreamBytes: 6_442_450_944,
    }),
  )("bounds %s", (field, ceiling) => {
    for (const value of [0, -1, ceiling + 1, "1", null]) {
      const document = { ...limits, [field]: value };
      expect(validLimits(document)).toBe(false);
      rejection(encode(document), `/${field}`);
    }
    const raw = `{"${field}":1.0000000000000001,"kind":"limits","schemaVersion":"1.0"}`;
    rejection(Buffer.from(raw), `/${field}`, "INVALID_NUMBER");
    rejection(
      Buffer.from(raw.replace('"1.0"', '"1.1"')),
      "/schemaVersion",
      "UNSUPPORTED_VERSION",
    );
  });

  test("keeps equivalent exact integer tokens equivalent", () => {
    const raw = String.raw`{"kind":"limits","schemaVersion":"1.0","max\u0044epth":2.00e1}`;
    expect(decodeDocument(Buffer.from(raw))).toEqual({
      ...limits,
      ...defaults,
      maxDepth: 20,
    });
  });

  test("rejects unknown fields without reporting their names", () => {
    const document = { ...limits, "private-$-field": 123 };
    expect(validLimits(document)).toBe(false);
    rejection(encode(document), "");
  });
});

describe("required gate conditions", () => {
  test("preserves condition order and the requested metrics", () => {
    for (const conditions of [
      [coverage],
      [{ ...universe, ...required }, coverage],
    ]) {
      const document = { ...gate, conditions };
      expect(validGate(document)).toBe(true);
      expect(decodeDocument(encode(document))).toEqual({
        ...gate,
        conditions: conditions.map((item) => ({ ...item, ...required })),
      });
    }
  });

  test.each([
    [gate, "/conditions"],
    [{ ...gate, conditions: [] }, "/conditions"],
    [{ ...gate, conditions: [coverage, coverage] }, "/conditions/1/metric"],
    [
      { ...gate, conditions: [coverage, { ...coverage, ...required }] },
      "/conditions/1/metric",
    ],
    [{ ...gate, conditions: [null] }, "/conditions/0"],
    [{ ...gate, conditions: [coverage], ignored: true }, ""],
  ] as const)("rejects invalid predicates (case %#)", (document, path) => {
    expect(validGate(document)).toBe(false);
    rejection(encode(document), path);
  });

  test.each([
    [{ expected: true, operator: "eq" }, "/metric"],
    [{ ...coverage, metric: "unknown" }, "/metric"],
    [{ ...coverage, operator: "ne" }, "/operator"],
    [{ ...coverage, expected: false }, "/expected"],
    [{ ...coverage, expected: "true" }, "/expected"],
    [{ ...coverage, scope: "all-snapshots" }, "/scope"],
    [{ ...coverage, missing: "pass" }, "/missing"],
    [{ ...coverage, ignored: true }, ""],
  ] as const)(
    "rejects invalid condition fields (case %#)",
    (condition, path) => {
      const document = { ...gate, conditions: [condition] };
      expect(validGate(document)).toBe(false);
      rejection(encode(document), `/conditions/0${path}`);
    },
  );
});

describe("bounded document decoding", () => {
  test("applies byte and depth limits before validation", () => {
    const document = { ...gate, conditions: [{ ...coverage, ...required }] };
    const bytes = encode(document);
    const bounds = { maxBytes: bytes.length, maxDepth: 3 };
    expect(decodeDocument(bytes, bounds)).toEqual(document);
    for (const [options, code] of [
      [{ maxBytes: bytes.length - 1 }, "INPUT_TOO_LARGE"],
      [{ maxDepth: 2 }, "MAX_DEPTH"],
      [{ maxBytes: 2097153 }, "INVALID_LIMIT"],
      [{ maxDepth: 33 }, "INVALID_LIMIT"],
    ] as const) {
      expect(() => decodeDocument(bytes, options)).toThrowError(
        expect.objectContaining({ code, path: "" }),
      );
    }
  });

  test("retains manifest unknowns and receipt counts under tighter budgets", () => {
    const bounds = { maxBytes: 2048, maxDepth: 5 };
    expect(decodeDocument(encode(manifest), bounds)).toMatchObject({
      snapshot: { accountUniverse: null, coverage: { sessions: "unknown" } },
    });
    expect(decodeDocument(encode(receipt), bounds)).toMatchObject({
      resources: { elapsedMs: 8, cpuUserMicros: 0, cpuSystemMicros: null },
    });
  });
});
