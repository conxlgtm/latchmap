import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import example from "../../../examples/inventory-small.json" with { type: "json" };

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const n = 900;
const sha = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
function fixture(directory: string, total = n) {
  const input = join(directory, "inventory.ndjson");
  const base = {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: { ...example.snapshot, accountUniverse: total },
  };
  const rows = Array.from({ length: total }, (_, index) =>
    JSON.stringify({
      table: "accounts",
      row: {
        ...example.accounts[0],
        account: `a${String(total - index - 1).padStart(5, "0")}`,
      },
    }),
  );
  const data = `${JSON.stringify(base)}\n${rows.join("\n")}\n`;
  const temp = join(directory, "scratch");
  mkdirSync(temp, { mode: 0o700 });
  writeFileSync(input, data, { mode: 0o600 });
  const run = (flags: readonly string[], preload?: string) =>
    spawnSync(
      process.execPath,
      [...(preload === undefined ? [] : ["--import", preload]), main, ...flags],
      {
        cwd: directory,
        env: { ...process.env, TMPDIR: temp },
        encoding: "utf8",
        timeout: 7000,
      },
    );
  return { run, rows, input, data, temp };
}

function controls(directory: string, values: Readonly<Record<string, number>>) {
  const file = join(directory, "limits.json");
  writeFileSync(
    file,
    JSON.stringify({ kind: "limits", schemaVersion: "1.0", ...values }),
  );
  return file;
}

function json(text: string): unknown {
  return JSON.parse(text);
}

test("reports distant duplicate identities and bounds the diagnostic scan", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-index-command-"));
  const { run, rows, input, data, temp } = fixture(dir.path);
  const out = join(dir.path, "never.json");
  expect(Buffer.byteLength(data)).toBeGreaterThan(64 * 1024);
  writeFileSync(
    input,
    `${data}${rows[1]}\n{"private-synthetic":true}\n${rows[2]}\n`,
  );
  const hash = sha(input);
  const limits = controls(dir.path, { maxImportErrors: 2 });
  const result = run([
    "validate",
    "--input",
    input,
    "--out",
    out,
    "--limits",
    limits,
  ]);
  expect(result).toMatchObject({ status: 2, stdout: "" });
  expect(json(result.stderr)).toMatchObject({
    code: "DUPLICATE_ACCOUNT",
    path: `/lines/${n + 2}/row/account`,
    diagnostics: {
      count: 2,
      stopped: "error-limit",
      issues: [
        { code: "DUPLICATE_ACCOUNT", path: `/lines/${n + 2}/row/account` },
        { code: "INVALID_DOCUMENT", path: `/lines/${n + 3}/table` },
      ],
    },
  });
  expect(result.stderr).not.toContain("private-synthetic");
  expect(existsSync(out)).toBe(false);
  expect(readdirSync(temp)).toEqual([]);
  expect(sha(input)).toBe(hash);
});

test("rejects distant cross-account authority after resolving unordered tables", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-index-command-"));
  const { run, rows, input, data } = fixture(dir.path);
  const first = data.slice(0, data.indexOf("\n"));
  const credential = {
    rp: "demo",
    account: "a00000",
    credential: "source",
    alg: -7,
    state: "pendingProof",
    persisted: null,
    usable: "unknown",
    lastAssertion: null,
    evidence: [],
  };
  const source = JSON.stringify({ table: "credentials", row: credential });
  const foreign = JSON.stringify({
    table: "credentials",
    row: {
      ...credential,
      account: "a00001",
      credential: "target",
      alg: -257,
      authority: {
        kind: "credential",
        rp: "demo",
        account: "a00000",
        credential: "source",
        at: "2027-01-31T00:00:00Z",
      },
    },
  });
  writeFileSync(input, `${[first, source, ...rows, foreign].join("\n")}\n`);
  const out = join(dir.path, "never.ndjson");
  const result = run(["normalize", "--input", input, "--out", out]);
  expect(result).toMatchObject({ status: 2, stdout: "" });
  expect(json(result.stderr)).toMatchObject({
    code: "INVALID_AUTHORITY",
    path: `/lines/${n + 3}/row/authority/credential`,
    diagnostics: { count: 1, stopped: null },
  });
  expect(existsSync(out)).toBe(false);
});

test("accepts the per-account child limit and refuses one more", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-index-command-"));
  const { run, input, data } = fixture(dir.path, 1);
  const sessions = Array.from({ length: 4097 }, (_, count) =>
    JSON.stringify({
      table: "sessions",
      row: {
        rp: "demo",
        account: "a00000",
        authority: null,
        count,
        since: null,
        until: null,
        incidentExposure: "unknown",
        evidence: [],
      },
    }),
  );
  writeFileSync(input, `${data}${sessions.slice(0, 4096).join("\n")}\n`);
  const success = run(["validate", "--input", input]);
  expect(success).toMatchObject({ status: 0, stderr: "" });
  expect(json(success.stdout)).toMatchObject({
    summary: { rows: { accounts: 1, sessions: 4096 } },
  });
  writeFileSync(input, `${sessions.at(-1)}\n`, { flag: "a" });
  const rejected = run(["validate", "--input", input]);
  expect(rejected).toMatchObject({ status: 3, stdout: "" });
  expect(json(rejected.stderr)).toMatchObject({
    code: "MAX_ACCOUNT_CHILDREN",
    path: "/lines/4099/row",
  });
});

test("refuses disk and deadline exhaustion and a clean retry streams the same bytes", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-index-command-"));
  const { run, input, temp } = fixture(dir.path);
  const out = join(dir.path, "normalized.ndjson");
  const old = join(dir.path, "approved.json");
  writeFileSync(old, "old verified result\n");
  const hashes = [sha(input), sha(old)];
  for (const [value, code] of [
    [{ maxScratchBytes: 128 * 1024 }, "INVENTORY_SCRATCH_LIMIT"],
    [{ maxImportMs: 1 }, "INVENTORY_TIME_LIMIT"],
  ] as const) {
    const result = run([
      "normalize",
      "--input",
      input,
      "--out",
      out,
      "--limits",
      controls(dir.path, value),
    ]);
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(json(result.stderr)).toMatchObject({ code });
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
    expect([sha(input), sha(old)]).toEqual(hashes);
  }
  expect(run(["normalize", "--input", input, "--out", out])).toMatchObject({
    status: 0,
    stdout: "",
    stderr: "",
  });
  const replay = join(dir.path, "again.ndjson");
  expect(run(["normalize", "--input", out, "--out", replay])).toMatchObject({
    status: 0,
  });
  expect(sha(replay)).toBe(sha(out));
  const records = readFileSync(out, "utf8").trimEnd().split("\n");
  expect(records).toHaveLength(n + 1);
  expect(json(records[1] ?? "")).toMatchObject({
    table: "accounts",
    row: { account: "a00000" },
  });
  expect(json(records.at(-1) ?? "")).toMatchObject({
    table: "accounts",
    row: { account: "a00899" },
  });
  expect(readdirSync(temp)).toEqual([]);
});

function interruption(signal: "SIGINT" | "SIGKILL"): string {
  // The observer takes no database action and reports no SQL or input values.
  const hook = `import { subscribe } from 'node:diagnostics_channel';
    let inserted = 0;
    subscribe('sqlite.db.query', ({sql}) => {
      if (sql.trimStart().startsWith('INSERT INTO records') && ++inserted === 330)
        process.kill(process.pid, ${JSON.stringify(signal)});
    });`;
  return `data:text/javascript,${encodeURIComponent(hook)}`;
}

test.each(["SIGINT", "SIGKILL"] as const)(
  "%s during a later write batch leaves no result and preserves the source",
  (signal) => {
    using dir = mkdtempDisposableSync(
      join(tmpdir(), "latchmap-index-command-"),
    );
    const { run, input, temp } = fixture(dir.path);
    const out = join(dir.path, "private.ndjson");
    const hash = sha(input);
    const args = ["normalize", "--input", input, "--out", out];
    const interrupted = run(args, interruption(signal));
    expect(interrupted.stdout).toBe("");
    expect(existsSync(out)).toBe(false);
    expect(sha(input)).toBe(hash);
    const folders = readdirSync(temp);
    if (signal === "SIGINT") {
      expect(interrupted).toMatchObject({ status: 130, signal: null });
      expect(json(interrupted.stderr)).toMatchObject({ code: "interrupted" });
      expect(folders).toEqual([]);
    } else {
      expect(interrupted).toMatchObject({ status: null, signal: "SIGKILL" });
      expect(folders).toHaveLength(1);
      const [prefix = ""] = folders;
      expect(prefix.startsWith(".latchmap-import-")).toBe(true);
      const path = join(temp, prefix);
      expect(statSync(path).mode & 0o777).toBe(0o700);
      expect(statSync(join(path, "inventory.sqlite")).mode & 0o777).toBe(0o600);
    }
    expect(run(args)).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(sha(input)).toBe(hash);
    expect(readdirSync(temp)).toEqual(folders);
  },
);
