import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import example from "../../../examples/inventory-small.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const policy = "examples/cutoff.json";
const privateAlias = "synthetic-unprinted-marker";
const gate = {
  kind: "gate",
  schemaVersion: "1.0",
  conditions: [{ metric: "complete-coverage", operator: "eq", expected: true }],
};
const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
const parse = (text: string): unknown => JSON.parse(text);

const header = {
  kind: example.kind,
  schemaVersion: example.schemaVersion,
  snapshot: example.snapshot,
};
const records = example.accounts.map((row) =>
  JSON.stringify({ table: "accounts", row }),
);
const base = `${JSON.stringify(header)}\n${records.join("\n")}\n`;

function write(path: string, body: string | Uint8Array) {
  writeFileSync(path, body, { mode: 0o600 });
}

test("canonical conversion preserves zero-credential accounts, unknowns and assessment results", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const inventory = join(tmp.path, "input.json");
  const normalized = join(tmp.path, "normalized.ndjson");
  const replay = join(tmp.path, "replay.jsonl");
  const raw = JSON.stringify(example);
  write(inventory, raw);
  expect(
    await run("normalize", "--input", inventory, "--out", normalized),
  ).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const data = readFileSync(normalized);
  const parts = data.toString().split("\n");
  expect(parts.at(-1)).toBe("");
  expect(parts.slice(1, -1).map(parse)).toEqual([
    {
      table: "accounts",
      row: {
        rp: "demo",
        account: "0002",
        assurance: "standard",
        coverage: "inherit",
        lastActivity: null,
        sessionCoverage: "complete",
      },
    },
    {
      table: "accounts",
      row: {
        rp: "demo",
        account: "0007",
        assurance: "standard",
        coverage: "inherit",
        lastActivity: null,
        sessionCoverage: "complete",
      },
    },
  ]);
  expect(statSync(normalized).mode & 0o777).toBe(0o600);
  expect(
    await run("normalize", "--input", normalized, "--out", replay),
  ).toMatchObject({ exitCode: 0, stdout: "" });
  expect(readFileSync(replay)).toEqual(data);
  expect(readFileSync(inventory, "utf8")).toBe(raw);
  expect(
    await run("normalize", "--input", inventory, "--out", inventory),
  ).toMatchObject({ exitCode: 2, stdout: "" });
  expect(readFileSync(inventory, "utf8")).toBe(raw);

  const [validatedJson, validatedLines] = await Promise.all(
    [inventory, normalized].map((input) => run("validate", "--input", input)),
  );
  expect(validatedJson).toEqual(validatedLines);
  expect(validatedJson?.exitCode).toBe(0);
  expect(parse(validatedJson?.stdout ?? "null")).toMatchObject({
    inputKind: "inventory",
    summary: {
      asOf: "2027-01-31T12:00:00.000Z",
      declaredAccountUniverse: 2,
      rows: {
        accounts: 2,
        credentials: 0,
        methods: 0,
        evidence: 0,
        sessions: 0,
      },
      semanticDigest: createHash("sha256")
        .update("latchmap:records:v1:inventory\n")
        .update(data)
        .digest("hex"),
    },
  });
  const [assessedJson, assessedLines] = await Promise.all(
    [inventory, replay].map((input) =>
      run("assess", "--inventory", input, "--policy", policy),
    ),
  );
  expect(assessedJson).toEqual(assessedLines);
  expect(assessedLines?.exitCode).toBe(0);
  expect(parse(assessedLines?.stdout ?? "null")).toMatchObject({
    population: { included: 2, declared: 2 },
    current: { buckets: { T: 0, O: 0, R: 0, N: 2, U: 0 } },
    retireNow: { buckets: { T: 0, O: 0, R: 0, N: 2, U: 0 } },
  });
});

test("canonical order preserves the same account alias in distinct RPs", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const source = join(tmp.path, "scoped.json");
  const output = join(tmp.path, "scoped.ndjson");
  const row = {
    rp: "demo",
    account: "00",
    assurance: "standard",
    coverage: "inherit",
  };
  write(
    source,
    JSON.stringify({
      ...example,
      snapshot: { ...example.snapshot, scope: ["other", "demo"] },
      accounts: [{ ...row, rp: "other" }, row],
    }),
  );
  expect(
    await run("normalize", "--input", source, "--out", output),
  ).toMatchObject({ exitCode: 0, stdout: "" });
  const lines = readFileSync(output, "utf8").trimEnd().split("\n").map(parse);
  expect(lines).toEqual([
    {
      ...header,
      snapshot: {
        ...header.snapshot,
        scope: ["demo", "other"],
        asOf: "2027-01-31T12:00:00.000Z",
      },
    },
    { table: "accounts", row },
    { table: "accounts", row: { ...row, rp: "other" } },
  ]);
  const rejected = await run(
    "assess",
    "--inventory",
    output,
    "--policy",
    policy,
  );
  expect(rejected).toMatchObject({ exitCode: 2, stdout: "" });
  expect(parse(rejected.stderr)).toMatchObject({
    code: "ASSESSMENT_SINGLE_RP",
  });
});

test("a complete stream can retain explicit unknown coverage and fail a coverage gate", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const source = join(tmp.path, "input.ndjson");
  const gatePath = join(tmp.path, "gate.json");
  const row = example.accounts[0];
  write(
    source,
    `${JSON.stringify(header)}\n${JSON.stringify({ table: "accounts", row: { ...row, coverage: { credentials: "complete", alternatives: "unknown", recovery: "complete" } } })}\n${records[1]}\n`,
  );
  write(gatePath, JSON.stringify(gate));
  const result = await run("validate", "--input", source, "--gate", gatePath);
  expect(result).toMatchObject({ exitCode: 1, stderr: "" });
  expect(parse(result.stdout)).toMatchObject({
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "fail",
    },
    summary: { accountPathCoverage: "unknown" },
    conditions: [
      {
        metric: "complete-coverage",
        verdict: "fail",
        reason: "unknown-coverage",
      },
    ],
  });
});

test.each([
  [
    "tail",
    `${base}{"table":"${privateAlias}"`,
    "unterminated-record",
    "/lines/4",
  ],
  [
    "malformed",
    `${base}{"table":"${privateAlias}"\n`,
    "INVALID_JSON",
    "/lines/4",
  ],
  [
    "duplicate",
    `${base}${records[0]}\n`,
    "DUPLICATE_ACCOUNT",
    "/lines/4/row/account",
  ],
  [
    "version",
    base.replace('"schemaVersion":"1.0"', '"schemaVersion":"2.0"'),
    "UNSUPPORTED_VERSION",
    "/lines/1/schemaVersion",
  ],
  [
    "integer",
    base.replace(
      '"accountUniverse":2',
      '"accountUniverse":2.0000000000000000001',
    ),
    "INVALID_NUMBER",
    "/lines/1/snapshot/accountUniverse",
  ],
  [
    "owner",
    `${base}${JSON.stringify({ table: "methods", row: { rp: "demo", account: privateAlias, method: "method-a", kind: "direct", status: "unknown", assurance: null, independent: "unknown", available: "unknown", evidence: [] } })}\n`,
    "UNKNOWN_ACCOUNT",
    "/lines/4/row/account",
  ],
])(
  "rejects %s without validating a prefix, publishing or echoing input",
  async (_name, data, code, path) => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
    const source = join(tmp.path, `${privateAlias}.ndjson`);
    const output = join(tmp.path, "never.ndjson");
    write(source, data);
    for (const args of [
      ["normalize", "--input", source, "--out", output],
      ["validate", "--input", source, "--out", output],
      ["assess", "--inventory", source, "--policy", policy, "--out", output],
    ]) {
      const result = await run(...args);
      expect(result).toMatchObject({ exitCode: 2, stdout: "" });
      expect(result.stderr).not.toContain(privateAlias);
      expect(parse(result.stderr)).toMatchObject({
        source: "input",
        code,
        path,
      });
      expect(existsSync(output)).toBe(false);
    }
    expect(readFileSync(source, "utf8")).toBe(data);
  },
);

test("a record limit fails before a normalized copy can publish", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const source = join(tmp.path, "input.ndjson");
  const output = join(tmp.path, "never.ndjson");
  const limits = join(tmp.path, "limits.json");
  write(source, base);
  write(
    limits,
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxRecordBytes: 64,
    }),
  );
  const result = await run(
    "normalize",
    "--input",
    source,
    "--out",
    output,
    "--limits",
    limits,
  );
  expect(result).toMatchObject({ exitCode: 3, stdout: "" });
  expect(parse(result.stderr)).toMatchObject({
    code: "input-record-limit",
    path: "/lines/1",
  });
  expect(existsSync(output)).toBe(false);
});

test.each([
  ["maxRows", "MAX_ROWS"],
  ["maxAccounts", "MAX_ACCOUNTS"],
] as const)(
  "refuses an inventory over %s before a decision",
  async (limit, code) => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
    const document = join(tmp.path, "input.json");
    const stream = join(tmp.path, "input.jsonl");
    const limits = join(tmp.path, "limits.json");
    const output = join(tmp.path, "never.json");
    write(document, JSON.stringify(example));
    write(stream, base);
    write(
      limits,
      JSON.stringify({ kind: "limits", schemaVersion: "1.0", [limit]: 1 }),
    );
    for (const input of [document, stream]) {
      const result = await run(
        "validate",
        "--input",
        input,
        "--out",
        output,
        "--limits",
        limits,
      );
      expect(result).toMatchObject({ exitCode: 3, stdout: "" });
      expect(parse(result.stderr)).toMatchObject({ code, source: "input" });
      expect(existsSync(output)).toBe(false);
    }
  },
);

test("JSON inventory uses its own byte budget without raising the configuration limit", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const input = join(tmp.path, "input.json");
  const limits = join(tmp.path, "limits.json");
  const bytes = Buffer.from(JSON.stringify(example));
  write(input, bytes);
  const budget = {
    kind: "limits",
    schemaVersion: "1.0",
    maxInputBytes: 8,
    maxInventoryBytes: bytes.length,
  };
  write(limits, JSON.stringify(budget));
  expect(
    await run("validate", "--input", input, "--limits", limits),
  ).toMatchObject({ exitCode: 0, stderr: "" });
  write(
    limits,
    JSON.stringify({ ...budget, maxInventoryBytes: bytes.length - 1 }),
  );
  const refused = await run("validate", "--input", input, "--limits", limits);
  expect(refused).toMatchObject({ exitCode: 3, stdout: "" });
  expect(parse(refused.stderr)).toMatchObject({ code: "input-byte-limit" });
});

test("validation requires owner-only inventories in both encodings, not public configuration", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const json = join(tmp.path, "exposed.json");
  const lines = join(tmp.path, "exposed.ndjson");
  const config = join(tmp.path, "config.json");
  const output = join(tmp.path, "never.json");
  for (const [path, body] of [
    [json, JSON.stringify(example)],
    [lines, base],
    [config, JSON.stringify(gate)],
  ] as const) {
    write(path, body);
    chmodSync(path, 0o644);
  }
  expect(await run("validate", "--input", config)).toMatchObject({
    exitCode: 0,
    stderr: "",
  });
  for (const input of [json, lines]) {
    const result = await run("validate", "--input", input, "--out", output);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(parse(result.stderr)).toMatchObject({
      source: "input",
      code: "non-private-input",
    });
    expect(existsSync(output)).toBe(false);
  }
});

test("a late escaped inventory kind still requires owner-only permissions above the configuration cap", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
  const json = join(tmp.path, "late-header.json");
  const lines = join(tmp.path, "same-inventory.ndjson");
  const limits = join(tmp.path, "limits.json");
  const output = join(tmp.path, "never.json");
  const { kind, ...body } = example;
  const prefix = `${JSON.stringify(body).slice(0, -1)},`;
  const padding = " ".repeat(64 * 1024 - 3 - Buffer.byteLength(prefix));
  write(json, `${prefix}${padding}"ki\\u006ed":${JSON.stringify(kind)}}\n`);
  write(lines, base);
  write(
    limits,
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxInputBytes: 256,
    }),
  );
  const owned = await run("validate", "--input", json, "--limits", limits);
  expect(owned).toMatchObject({ exitCode: 0, stderr: "" });
  expect(parse(owned.stdout)).toMatchObject({
    inputKind: "inventory",
    summary: { rows: { accounts: 2 } },
  });
  for (const input of [json, lines]) {
    chmodSync(input, 0o644);
    const result = await run(
      "validate",
      "--input",
      input,
      "--limits",
      limits,
      "--out",
      output,
    );
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(parse(result.stderr)).toMatchObject({ code: "non-private-input" });
    expect(existsSync(output)).toBe(false);
  }
});

test.each([
  ["missing colon", '{"kind" "inventory"}'],
  ["unescaped newline", '{"other":"a\nb","kind":"inventory"}'],
  ["invalid key escape", '{"ki\\qnd":"policy","kind":"inventory"}'],
  ["mismatched containers", '{"outer":{"x":0],"kind":"inventory"}}'],
  ["unpaired Unicode escape", '{"outer":"\\ud800","kind":"inventory"}'],
  [
    "a bad byte in the kind's read",
    '{"kind":"inventory",',
    Uint8Array.of(0xff),
  ],
  [
    "a bad byte after the kind's read",
    '{"kind":"inventory",'.padStart(64 * 1024),
    Uint8Array.of(0xff),
  ],
] as const)(
  "does not select the inventory budget for an oversized JSON file with %s",
  async (_case, body, suffix?: Uint8Array) => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-import-"));
    const input = join(tmp.path, "invalid-header.json");
    const output = join(tmp.path, "never.json");
    const limits = join(tmp.path, "limits.json");
    const padded = `${body}${" ".repeat(512)}\n`;
    write(
      input,
      suffix ? Buffer.concat([Buffer.from(padded), suffix]) : padded,
    );
    write(
      limits,
      JSON.stringify({
        kind: "limits",
        schemaVersion: "1.0",
        maxInputBytes: 256,
      }),
    );
    for (const mode of [0o600, 0o644]) {
      chmodSync(input, mode);
      const result = await run(
        "validate",
        "--input",
        input,
        "--limits",
        limits,
        "--out",
        output,
      );
      expect(result).toMatchObject({ exitCode: 3, stdout: "" });
      expect(parse(result.stderr)).toMatchObject({ code: "input-byte-limit" });
      expect(existsSync(output)).toBe(false);
    }
  },
);
