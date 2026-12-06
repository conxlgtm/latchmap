import assert from "node:assert/strict";
import {
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import oracle from "../../../examples/population-small-oracle.json" with { type: "json" };
import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import { expect, test } from "vitest";
import small from "../../../examples/population-small.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const example = "examples/population-small.json";
const run = (args: readonly string[]) =>
  runCommand(args, new AbortController().signal);

function write(root: string, name: string, value: unknown) {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  return path;
}

function unwrapLines(bytes: string) {
  expect(bytes.endsWith("\n")).toBe(true);
  const [header, ...records] = bytes.slice(0, -1).split("\n");
  assert(header);
  const metadata: unknown = JSON.parse(header);
  assert(metadata && typeof metadata === "object");
  const tables = {
    accounts: new Array<unknown>(),
    credentials: new Array<unknown>(),
    methods: new Array<unknown>(),
    evidence: new Array<unknown>(),
  };
  let previous = -1;
  const order = Object.keys(tables);
  for (const line of records) {
    const record: unknown = JSON.parse(line);
    assert(
      record &&
        typeof record === "object" &&
        "table" in record &&
        "row" in record,
    );
    const table = record.table;
    assert(
      table === "accounts" ||
        table === "credentials" ||
        table === "methods" ||
        table === "evidence",
    );
    const index = order.indexOf(table);
    expect(index).toBeGreaterThanOrEqual(previous);
    previous = index;
    tables[table].push(record.row);
  }
  return decodeAccountInventory(
    Buffer.from(JSON.stringify({ ...metadata, ...tables })),
  );
}

test("generation publishes deterministic, normalized private line inventory only at the requested path", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-generate-"));
  const first = join(dir.path, "one.ndjson");
  const second = join(dir.path, "two.ndjson");
  const command = ["generate", "--population", example, "--out"];
  expect(await run([...command, first])).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  expect(await run([...command, second])).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  const bytes = readFileSync(first, "utf8");
  expect(readFileSync(second, "utf8")).toBe(bytes);
  expect(statSync(first).mode & 0o777).toBe(0o600);
  const decoded = unwrapLines(bytes);
  expect(decoded.snapshot).toMatchObject({
    sourceClass: "synthetic",
    accountUniverse: small.accountTotal,
    asOf: "2027-01-01T00:00:00.000Z",
    scope: [small.rp],
    aliasNamespace: small.aliasNamespace,
  });
  expect({
    accounts: decoded.accounts.length,
    credentials: decoded.credentials.length,
    methods: decoded.methods.length,
    evidence: decoded.evidence.length,
  }).toEqual(oracle.tables);
  expect(
    decoded.credentials
      .filter(
        ({ alg, lastAssertion }) => alg === -257 && lastAssertion !== null,
      )
      .map(({ account }) => account),
  ).toEqual(oracle.memberships.targetWithAssertion);
  expect(
    decoded.accounts.find(({ cohort }) => cohort === "empty"),
  ).toMatchObject({
    activity: "active",
    deviceProfile: "device-b",
    environment: "synthetic-b",
  });
  expect(
    decoded.accounts.find(({ cohort }) => cohort === "uncertain"),
  ).toMatchObject({
    activity: "unknown",
    deviceProfile: null,
    environment: null,
  });
  const roster = decoded.accounts.map((row) => row.account);
  expect(roster).toEqual([...new Set(roster)].sort());
  expect(roster).toHaveLength(small.accountTotal);
  expect((await run([...command, first])).exitCode).toBe(2);
  expect(readFileSync(first, "utf8")).toBe(bytes);
});

test("a declared empty synthetic population writes just the snapshot header", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-generate-"));
  const input = write(dir.path, "empty.json", {
    ...small,
    accountTotal: 0,
    strata: [],
  });
  const out = join(dir.path, "population.ndjson");
  expect(
    await run(["generate", "--population", input, "--out", out]),
  ).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const bytes = readFileSync(out, "utf8");
  expect(bytes.split("\n")).toHaveLength(2);
  expect(unwrapLines(bytes)).toMatchObject({
    snapshot: { accountUniverse: 0, sourceClass: "synthetic" },
    accounts: [],
    credentials: [],
    methods: [],
    evidence: [],
  });
});

test("generation rejects omitted output, invalid totals, and record and file limits without a partial file", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-generate-"));
  const out = join(dir.path, "population.ndjson");
  const wrong = write(dir.path, "invalid.json", {
    ...small,
    accountTotal: small.accountTotal + 1,
  });
  const tall = write(dir.path, "excessive.json", {
    ...small,
    accountTotal: 2_000_001,
  });
  const byteLimit = write(dir.path, "file-limit.json", {
    kind: "limits",
    schemaVersion: "1.0",
    maxStreamBytes: 1024,
  });
  const recordLimit = write(dir.path, "line-limit.json", {
    kind: "limits",
    schemaVersion: "1.0",
    maxRecordBytes: 32,
  });
  const fixture = ["generate", "--population", example];
  for (const [argv, expected, status] of [
    [fixture, "INVALID_ARGUMENTS", 2],
    [[...fixture, "--out", out, "--format", "json"], "INVALID_ARGUMENTS", 2],
    [
      ["generate", "--population", wrong, "--out", out],
      "POPULATION_TOTAL_MISMATCH",
      2,
    ],
    [
      ["generate", "--population", tall, "--out", out],
      "POPULATION_RESOURCE_LIMIT",
      3,
    ],
    [[...fixture, "--out", out, "--limits", byteLimit], "output-byte-limit", 3],
    [
      [...fixture, "--out", out, "--limits", recordLimit],
      "output-record-limit",
      3,
    ],
  ] as const) {
    const failure = await run(argv);
    expect(failure).toMatchObject({ exitCode: status, stdout: "" });
    expect(JSON.parse(failure.stderr)).toMatchObject({
      code: expected,
      disposition: { execution: "failed" },
    });
    expect(readdirSync(dir.path).sort()).toEqual([
      "excessive.json",
      "file-limit.json",
      "invalid.json",
      "line-limit.json",
    ]);
  }
});

test("JSON and YAML scenario validation produce the same round-trippable fingerprint", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-scenario-"));
  const json = await run([
    "validate",
    "--input",
    "examples/scenario-small.json",
  ]);
  const yaml = await run([
    "validate",
    "--input",
    "examples/scenario-small.yaml",
  ]);
  expect(json).toMatchObject({ exitCode: 0, stderr: "" });
  expect(yaml).toEqual(json);
  const summary: unknown = JSON.parse(json.stdout);
  const semanticDigest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);
  expect(summary).toMatchObject({
    inputKind: "scenario",
    summary: { semanticDigest },
    disposition: { decision: "unevaluated", evidence: "not-applicable" },
  });
  const path = write(dir.path, "validated.json", summary);
  const checked = await run(["validate", "--input", path]);
  expect(checked).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(checked.stdout)).toMatchObject({ inputKind: "validation" });
});
