import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { ZodType } from "zod";
import futureManifest from "../../../fixtures/contracts/documents/future-manifest.json" with { type: "json" };
import futureReceipt from "../../../fixtures/contracts/documents/future-receipt.json" with { type: "json" };
import hostileFile from "../../../fixtures/contracts/documents/hostile-filename.json" with { type: "json" };
import hostileAlias from "../../../fixtures/contracts/documents/hostile-receipt-alias.json" with { type: "json" };
import missingTable from "../../../fixtures/contracts/documents/invalid-missing-table.json" with { type: "json" };
import reversedTime from "../../../fixtures/contracts/documents/invalid-receipt-time.json" with { type: "json" };
import manifest from "../../../fixtures/contracts/documents/valid-manifest.json" with { type: "json" };
import run from "../../../fixtures/contracts/documents/valid-receipt.json" with { type: "json" };
import { inventoryManifest, receipt } from "../src/contracts/documents.ts";

function expectIssue(
  schema: ZodType,
  input: unknown,
  path: (string | number)[],
  message?: string,
) {
  const result = schema.safeParse(input);
  expect(result.error?.issues.map((issue) => issue.path)).toEqual([path]);
  if (message) expect(result.error?.issues[0]?.message).toBe(message);
}

test("coverage, file membership and the declared population are independent", () => {
  const { snapshot, files } = inventoryManifest.parse(manifest);
  expect(snapshot.scope).toEqual(["RP-001", "rp-001"]);
  expect(manifest.snapshot.scope).toEqual(["rp-001", "RP-001"]);
  expect(snapshot.accountUniverse).toBeNull();
  expect(snapshot.coverage).toEqual({
    accounts: "complete",
    credentials: "complete",
    methods: "partial",
    evidence: "partial",
    sessions: "unknown",
  });
  expect(files).toEqual({
    accounts: "accounts.csv",
    credentials: "credentials.csv",
    evidence: "evidence.csv",
  });
  const empty = inventoryManifest.parse({
    ...manifest,
    snapshot: { ...snapshot, accountUniverse: 0, asOf: "2024-02-29T12:00:00Z" },
  });
  expect(empty.snapshot.accountUniverse).toBe(0);
  expect(empty.snapshot.asOf).toBe("2024-02-29T12:00:00.000Z");
});

test("the receipt identifies the raw fixture bytes before normalization", () => {
  const bytes = readFileSync(
    new URL(
      "../../../fixtures/contracts/documents/valid-manifest.json",
      import.meta.url,
    ),
  );
  expect(receipt.parse(run).inputs).toEqual([
    {
      alias: "SourceManifest",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ]);
});

test("the manifest identifies duplicate identities and missing tables without inferring rows", () => {
  expectIssue(
    inventoryManifest,
    missingTable,
    ["files", "credentials"],
    "MISSING_COMPLETE_TABLE",
  );
  expectIssue(
    inventoryManifest,
    { ...manifest, files: { credentials: "credentials.csv" } },
    ["files", "accounts"],
  );
  expectIssue(
    inventoryManifest,
    { ...manifest, snapshot: { ...manifest.snapshot, scope: ["r", "R", "r"] } },
    ["snapshot", "scope", 2],
    "DUPLICATE_SCOPE",
  );
  expectIssue(
    inventoryManifest,
    { ...manifest, files: { ...manifest.files, credentials: "ACCOUNTS.csv" } },
    ["files", "credentials"],
    "DUPLICATE_TABLE_FILE",
  );
  expectIssue(
    inventoryManifest,
    { ...manifest, snapshot: { ...manifest.snapshot, sourceClass: "other" } },
    ["snapshot", "sourceClass"],
  );
  expectIssue(
    inventoryManifest,
    { ...manifest, files: { ...manifest.files, unrelated: "misc.csv" } },
    ["files"],
  );
});

test("CSV names are portable basenames, not paths or device names", () => {
  expectIssue(inventoryManifest, hostileFile, ["files", "evidence"]);
  for (const accounts of [
    "nested\\accounts.csv",
    "C:accounts.csv",
    "Nul.csv",
    "cOM9.csv",
    ".hidden.csv",
    "accounts.csv\n",
    "accounts.csv.csv",
  ]) {
    expectIssue(
      inventoryManifest,
      { ...manifest, files: { ...manifest.files, accounts } },
      ["files", "accounts"],
    );
  }
});

test("unsupported major versions fail at the version field", () => {
  expectIssue(inventoryManifest, futureManifest, ["schemaVersion"]);
  expectIssue(receipt, futureReceipt, ["schemaVersion"]);
});

test("a receipt preserves measurements, unmeasured resources and ordered recipe arguments", () => {
  const args = [
    { kind: "input", flag: "--input", alias: "SourceManifest" },
    { kind: "option", flag: "--format", value: "json" },
    { kind: "output", flag: "--out", alias: "ValidationSummary" },
  ];
  expect(receipt.parse(run)).toStrictEqual(run);
  const parsed = receipt.parse({
    ...run,
    recipe: { version: "1.0", command: "report", arguments: args },
  });
  expect(parsed.recipe.arguments).toStrictEqual(args);
  expect(parsed.resources).toEqual({
    elapsedMs: 8,
    peakRssBytes: 1048576,
    cpuUserMicros: 0,
    cpuSystemMicros: null,
  });
});

test("run times use the calendar and permit equal endpoints", () => {
  expectIssue(receipt, reversedTime, ["endedAt"], "INVALID_CHRONOLOGY");
  expectIssue(
    receipt,
    { ...run, endedAt: "2024-02-30T23:59:59.999Z" },
    ["endedAt"],
    "INVALID_UTC",
  );
  const same = receipt.parse({
    ...run,
    startedAt: "2024-03-01T00:00:00Z",
    endedAt: "2024-03-01T00:00:00.0Z",
  });
  expect(same.startedAt).toBe("2024-03-01T00:00:00.000Z");
  expect(same.endedAt).toBe(same.startedAt);
});

test("receipt aliases bind each recipe artifact to one hash in the correct role", () => {
  expectIssue(receipt, hostileAlias, ["outputs", 0, "alias"]);
  expectIssue(
    receipt,
    { ...run, outputs: run.inputs },
    ["outputs", 0, "alias"],
    "DUPLICATE_ARTIFACT_ALIAS",
  );
  expectIssue(
    receipt,
    { ...run, inputs: [...run.inputs, ...run.inputs] },
    ["inputs", 1, "alias"],
    "DUPLICATE_ARTIFACT_ALIAS",
  );
  for (const alias of ["MissingArtifact", "ValidationSummary"]) {
    const recipe = {
      ...run.recipe,
      arguments: [{ kind: "input", flag: "--input", alias }],
    };
    expectIssue(
      receipt,
      { ...run, recipe },
      ["recipe", "arguments", 0, "alias"],
      "UNBOUND_ARTIFACT_ALIAS",
    );
  }
});

test("artifact flags cannot be relabeled to bypass their hash bindings", () => {
  const cases = [
    { kind: "option", flag: "--input", value: "OtherManifest" },
    { kind: "option", flag: "--input", value: "SourceManifest" },
    { kind: "option", flag: "--out", value: "ValidationSummary" },
    { kind: "input", flag: "--out", alias: "SourceManifest" },
    { kind: "output", flag: "--policy", alias: "ValidationSummary" },
    { kind: "input", flag: "--format", alias: "SourceManifest" },
    { kind: "option", flag: "--undocumented", value: "OtherManifest" },
  ];
  for (const arg of cases) {
    expectIssue(
      receipt,
      { ...run, recipe: { ...run.recipe, arguments: [arg] } },
      ["recipe", "arguments", 0, "flag"],
    );
  }
});

test("a recipe cannot carry paths or free-form warnings", () => {
  expectIssue(receipt, { ...run, warnings: ["synthetic warning text"] }, [
    "warnings",
    0,
  ]);
  expectIssue(receipt, { ...run, recipe: { ...run.recipe, version: "2.0" } }, [
    "recipe",
    "version",
  ]);
  expectIssue(
    receipt,
    {
      ...run,
      recipe: {
        ...run.recipe,
        arguments: [
          { kind: "option", flag: "--format", value: "synthetic/summary" },
        ],
      },
    },
    ["recipe", "arguments", 0, "value"],
  );
  expectIssue(
    receipt,
    {
      ...run,
      inputs: [
        { alias: "SourceManifest", sha256: "not-a-digest".padEnd(64, "0") },
      ],
    },
    ["inputs", 0, "sha256"],
  );
  expectIssue(
    receipt,
    { ...run, resources: { ...run.resources, elapsedMs: -1 } },
    ["resources", "elapsedMs"],
  );
  expectIssue(inventoryManifest, { ...manifest, receipt: run }, []);
});
