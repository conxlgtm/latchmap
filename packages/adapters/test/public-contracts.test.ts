import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Ajv2020, type Schema, type ValidateFunction } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import sample from "../../../fixtures/contracts/evidence/observed.json" with { type: "json" };
import manifest from "../../../fixtures/contracts/documents/valid-manifest.json" with { type: "json" };
import run from "../../../fixtures/contracts/documents/valid-receipt.json" with { type: "json" };
import { decodeDocument } from "../src/contracts/read.ts";
import { contracts } from "../src/contracts/schemas.ts";
import { evidence, utc } from "../src/contracts/wire.ts";
import { payloadDigest } from "../src/contracts/canonical.ts";

const ajv = new Ajv2020({ strict: true, ownProperties: true });
type SchemaName = keyof typeof contracts;
const cases: [SchemaName, unknown, boolean][] = [
  ["document-header", { kind: "inventory", schemaVersion: "1.0" }, true],
  ["document-header", { kind: "invented", schemaVersion: "1.0" }, false],
  ["document-header", { kind: "receipt", schemaVersion: "2.0" }, false],
  ["evidence-record", sample, true],
  ["evidence-record", { ...sample, class: "assumption", subtype: null }, true],
  ["evidence-record", { ...sample, class: "assumption" }, false],
  ["evidence-record", { ...sample, subtype: null }, false],
  ["evidence-record", { ...sample, extra: true }, false],
  ["evidence-record", { ...sample, rationale: " \t " }, false],
  ["evidence-record", { ...sample, rationale: "𝄞".repeat(256) }, true],
  ["evidence-record", { ...sample, rationale: "𝄞".repeat(257) }, false],
  [
    "evidence-record",
    {
      ...sample,
      scope: { rp: "not-applicable", environment: null, alg: null },
    },
    true,
  ],
  [
    "evidence-record",
    {
      ...sample,
      class: "standard",
      subtype: null,
      scope: {
        rp: { state: "not-applicable" },
        environment: null,
        alg: { state: "not-applicable" },
      },
    },
    true,
  ],
  [
    "evidence-record",
    {
      ...sample,
      scope: { rp: null, environment: null, alg: { state: "invented" } },
    },
    false,
  ],
  [
    "evidence-record",
    { ...sample, scope: { ...sample.scope, alg: -2147483648 } },
    true,
  ],
  [
    "evidence-record",
    { ...sample, scope: { ...sample.scope, alg: 2147483647 } },
    true,
  ],
  [
    "evidence-record",
    { ...sample, scope: { ...sample.scope, alg: 2147483648 } },
    false,
  ],
  [
    "evidence-record",
    { ...sample, scope: { ...sample.scope, alg: "-7" } },
    false,
  ],
  [
    "evidence-record",
    { ...sample, scope: { ...sample.scope, rp: "two scopes" } },
    false,
  ],
  ["evidence-record", { ...sample, at: "2027-01-01T00:00:00.0001Z" }, false],
  ["evidence-reason", "MISSING_EVIDENCE", true],
  ["evidence-reason", "invented", false],
  ["support-state", "conflict", true],
  ["support-state", true, false],
  ["inventory-manifest", manifest, true],
  [
    "inventory-manifest",
    {
      ...manifest,
      snapshot: { ...manifest.snapshot, scope: ["demo", "demo"] },
    },
    false,
  ],
  [
    "inventory-manifest",
    { ...manifest, snapshot: { ...manifest.snapshot, accountUniverse: 0 } },
    true,
  ],
  [
    "inventory-manifest",
    {
      ...manifest,
      snapshot: {
        ...manifest.snapshot,
        accountUniverse: Number.MAX_SAFE_INTEGER + 1,
      },
    },
    false,
  ],
  [
    "inventory-manifest",
    { ...manifest, files: { ...manifest.files, accounts: "../other.csv" } },
    false,
  ],
  ["receipt", run, true],
  [
    "receipt",
    {
      ...run,
      recipe: {
        ...run.recipe,
        arguments: [
          { kind: "option", flag: "--input", value: "OtherManifest" },
        ],
      },
    },
    false,
  ],
  ["receipt", { ...run, runtime: null }, false],
];

test("published draft 2020-12 files agree with the decoder on structural cases", () => {
  const validators = new Map<SchemaName, ValidateFunction>();
  const meta = ajv.getSchema<Schema>(
    "https://json-schema.org/draft/2020-12/schema",
  );
  assert(meta && !("$async" in meta));
  for (const [name, input, wanted] of cases) {
    let validate = validators.get(name);
    if (!validate) {
      const schema: unknown = JSON.parse(
        readFileSync(
          new URL(`../../../schemas/v1/${name}.schema.json`, import.meta.url),
          "utf8",
        ),
      );
      assert(meta(schema));
      validate = ajv.compile(schema);
      validators.set(name, validate);
    }
    expect(validate(input), `${name}: portable schema`).toBe(wanted);
    expect(contracts[name].safeParse(input).success, `${name}: runtime`).toBe(
      wanted,
    );
  }
});

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
function failure(value: unknown, code: string, path: string) {
  expect(() => decodeDocument(bytes(value))).toThrowError(
    expect.objectContaining({ name: "ContractError", code, path }),
  );
}

test("wire diagnostics distinguish unsupported versions, unknown kinds and invalid input", () => {
  failure(
    { ...manifest, schemaVersion: "2.0" },
    "UNSUPPORTED_VERSION",
    "/schemaVersion",
  );
  failure(
    { ...manifest, schemaVersion: "1.1" },
    "UNSUPPORTED_VERSION",
    "/schemaVersion",
  );
  failure(
    { ...manifest, schemaVersion: 1 },
    "INVALID_DOCUMENT",
    "/schemaVersion",
  );
  failure(
    { kind: "comparison", schemaVersion: "1.0" },
    "INVALID_DOCUMENT",
    "/disposition",
  );
  failure(
    { kind: "not-a-kind", schemaVersion: "1.0" },
    "UNKNOWN_KIND",
    "/kind",
  );
  failure(
    { ...run, endedAt: "2001-01-01T00:00:00Z" },
    "INVALID_CHRONOLOGY",
    "/endedAt",
  );
  failure(
    {
      ...manifest,
      snapshot: { ...manifest.snapshot, asOf: "2027-02-29T00:00:00Z" },
    },
    "INVALID_UTC",
    "/snapshot/asOf",
  );
  const untrusted = "synthetic-secret-label-912";
  const bad = { ...manifest, [untrusted]: untrusted };
  failure(bad, "INVALID_DOCUMENT", "");
  expect(() => decodeDocument(bytes(bad))).not.toThrowError(
    new RegExp(untrusted),
  );
});

test("semantics normalize valid dates without changing evidence class or scope", () => {
  expect(utc.parse("2024-02-29T09:10:11.2Z")).toBe("2024-02-29T09:10:11.200Z");
  for (const invalid of [
    "2027-04-31T00:00:00Z",
    "2027-01-01T00:00:60Z",
    "2027-01-01T00:00:00+00:00",
  ]) {
    expect(utc.safeParse(invalid).success).toBe(false);
  }
  expect(evidence.parse(sample)).toMatchObject({
    class: "observed",
    subtype: "virtual-browser",
    at: "2027-01-30T12:00:00.000Z",
    expiresAt: "2027-02-28T00:00:00.500Z",
  });
  expect(evidence.safeParse({ ...sample, expiresAt: sample.at }).success).toBe(
    false,
  );
  expect(
    evidence.parse({
      ...sample,
      class: "assumption",
      subtype: null,
      confidence: "high",
    }).class,
  ).toBe("assumption");
});

test("scope keeps unrecorded, inapplicable and known alias values distinct", () => {
  const unknown = evidence.parse({
    ...sample,
    scope: { rp: null, environment: null, alg: null },
  });
  const na = { state: "not-applicable" };
  const inapplicable = evidence.parse({
    ...sample,
    scope: { rp: na, environment: na, alg: na },
  });
  const named = evidence.parse({
    ...sample,
    scope: { rp: "not-applicable", environment: "unknown", alg: 0 },
  });
  expect(unknown.scope).toStrictEqual({
    rp: null,
    environment: null,
    alg: null,
  });
  expect(inapplicable.scope).toStrictEqual({
    rp: na,
    environment: na,
    alg: na,
  });
  expect(named.scope).toStrictEqual({
    rp: "not-applicable",
    environment: "unknown",
    alg: 0,
  });
});

test("equivalent manifest scopes and dates produce one semantic hash", () => {
  const base = {
    ...manifest,
    snapshot: {
      ...manifest.snapshot,
      scope: ["z", "01"],
      asOf: "2027-02-01T00:00:00.5Z",
    },
  };
  const reordered = {
    ...base,
    snapshot: {
      ...base.snapshot,
      scope: ["01", "z"],
      asOf: "2027-02-01T00:00:00.500Z",
    },
  };
  const changed = {
    ...base,
    snapshot: { ...base.snapshot, accountUniverse: 1234 },
  };
  const digest = (value: unknown) =>
    payloadDigest("manifest", decodeDocument(bytes(value)));
  expect(digest(base)).toBe(digest(reordered));
  expect(digest(base)).not.toBe(digest(changed));
});
