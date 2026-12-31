import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import manifest from "../../../fixtures/contracts/documents/valid-manifest.json" with { type: "json" };
import receipt from "../../../fixtures/contracts/documents/valid-receipt.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const gate = {
  kind: "gate",
  schemaVersion: "1.0",
  conditions: [
    { metric: "complete-coverage", operator: "eq", expected: true },
    { metric: "known-account-universe", operator: "eq", expected: true },
  ],
};
const limits = { kind: "limits", schemaVersion: "1.0" };
const complete = {
  ...manifest,
  snapshot: {
    ...manifest.snapshot,
    accountUniverse: 0,
    coverage: {
      accounts: "complete",
      credentials: "complete",
      methods: "complete",
      evidence: "complete",
      sessions: "complete",
    },
  },
  files: {
    ...manifest.files,
    methods: "methods.csv",
    sessions: "sessions.csv",
  },
};

function workspace() {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-command-"));
  onTestFinished(() => scratch.remove());
  return {
    path: scratch.path,
    document(name: string, body: unknown) {
      const path = join(scratch.path, name);
      writeFileSync(path, JSON.stringify(body));
      return path;
    },
  };
}

function run(...argv: string[]) {
  return runCommand(argv, new AbortController().signal);
}

describe("CLI arguments and diagnostics", () => {
  test.each([
    ["--help", "--version"],
    ["--version", "--no-color"],
    ["assess", "--input", "secret"],
    ["simulate", "--example", "deadline", "--scenario", "secret"],
    ["simulate", "--example", "emergency", "--policy", "secret"],
    ["validate", "--input"],
    ["validate", "--input", "--format", "json"],
    ["validate", "--out", "secret"],
    ["validate", "--input", "secret", "extra"],
    ["validate", "--input", "secret", "--input", "other"],
    ["validate", "--input", "secret", "--format", "html"],
    ["validate", "--input", "secret", "--format", "json", "--no-color"],
    ["validate", "--input", "secret", "--no-color", "--no-color"],
  ])(
    "refuses conflicting, missing or irrelevant arguments: %s",
    async (...argv) => {
      const result = await run(...argv);
      expect(result).toMatchObject({ exitCode: 2, stdout: "" });
      expect(JSON.parse(result.stderr)).toMatchObject({
        disposition: { execution: "failed" },
        code: "INVALID_ARGUMENTS",
        source: "arguments",
        path: "",
      });
      expect(result.stderr).not.toContain("secret");
    },
  );

  test.each([
    [["simulate"], "SIMULATION_SOURCE_REQUIRED"],
    [
      ["simulate", "--example", "deadline", "--format", "terminal"],
      "SIMULATION_JSON_REQUIRED",
    ],
  ] as const)(
    "rejects unsupported simulation invocation %s",
    async (args, code) => {
      const result = await run(...args);
      expect(result).toMatchObject({ exitCode: 2, stdout: "" });
      expect(JSON.parse(result.stderr)).toMatchObject({
        source: "arguments",
        code,
      });
    },
  );

  test("the installed lab never tries to interpret its arguments", async () => {
    const secret = "SYNTHETIC-PRIVATE".repeat(8192);
    const result = await run("lab", "start", secret);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(result.stderr).toContain("tagged source checkout");
    expect(result.stderr).toContain("checkout that built this CLI");
    expect(result.stderr.length).toBeLessThan(1024);
    expect(result.stderr).not.toContain("SYNTHETIC-PRIVATE");
  });

  test("a schema rejection returns a field pointer without the value or pathname", async () => {
    const ws = workspace();
    const secret = "synthetic-sensitive-name";
    const path = ws.document(secret, {
      ...manifest,
      snapshot: { ...manifest.snapshot, accountUniverse: secret },
    });
    const result = await run("validate", "--input", path);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      source: "input",
      code: "INVALID_DOCUMENT",
      path: "/snapshot/accountUniverse",
    });
    expect(result.stderr).not.toContain(secret);
    expect(result.stderr).not.toContain(ws.path);
  });
});

describe("declared coverage and gate results", () => {
  test("ungated partial coverage stays incomplete and never exposes aliases", async () => {
    const ws = workspace();
    const path = ws.document("private-manifest", manifest);
    const result = await run("validate", "--input", path);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: "validation",
      disposition: {
        execution: "complete",
        evidence: "partial",
        decision: "unevaluated",
        gate: "not-requested",
      },
      summary: {
        basis: "manifest-declarations",
        declaredScopes: 2,
        declaredAccountUniverse: null,
        declaredCoverage: { sessions: "unknown" },
      },
      conditions: [],
    });
    expect(result.stdout).toContain("Incomplete evidence");
    for (const label of [
      path,
      ...manifest.snapshot.scope,
      manifest.files.accounts,
    ])
      expect(result.stdout).not.toContain(label);
    const terminal = await runCommand(
      ["validate", "--input", path, "--no-color"],
      new AbortController().signal,
      true,
    );
    expect(terminal.stdout.startsWith("Incomplete evidence.")).toBe(true);
    expect(terminal.stdout).toContain("Declared account universe: unknown");
    expect(terminal.stdout).not.toContain("\x1b");
  });

  test("a known empty universe and complete declarations can pass without any CSV", async () => {
    const ws = workspace();
    const result = await run(
      "validate",
      "--input",
      ws.document("manifest", complete),
      "--gate",
      ws.document("gate", gate),
    );
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      disposition: {
        evidence: "complete",
        decision: "unevaluated",
        gate: "pass",
      },
      summary: { declaredAccountUniverse: 0, declaredFileCount: 5 },
      conditions: [
        { metric: "complete-coverage", actual: true, verdict: "pass" },
        { metric: "known-account-universe", actual: true, verdict: "pass" },
      ],
    });
    expect(result.stdout).toContain("Manifest declarations only");
  });

  test("a failed gate publishes every condition, including missing evidence", async () => {
    const ws = workspace();
    const out = join(ws.path, "report");
    const result = await run(
      "validate",
      "--input",
      ws.document("manifest", manifest),
      "--gate",
      ws.document("gate", gate),
      "--out",
      out,
    );
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "" });
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({
      disposition: { execution: "complete", evidence: "partial", gate: "fail" },
      conditions: [
        {
          scope: "input-snapshot",
          missing: "fail",
          actual: false,
          reason: "partial-coverage",
          verdict: "fail",
        },
        {
          scope: "input-snapshot",
          missing: "fail",
          actual: "unknown",
          reason: "unknown-account-universe",
          verdict: "fail",
        },
      ],
    });
  });

  test("revalidating a saved result does not reuse its manifest evidence", async () => {
    const ws = workspace();
    const path = ws.document("manifest", {
      ...manifest,
      snapshot: { ...manifest.snapshot, accountUniverse: 2 },
    });
    const gatePath = ws.document("gate", gate);
    const saved = join(ws.path, "saved");
    const original = await run(
      "validate",
      "--input",
      path,
      "--gate",
      gatePath,
      "--out",
      saved,
    );
    expect(original).toEqual({ exitCode: 1, stdout: "", stderr: "" });
    expect(JSON.parse(readFileSync(saved, "utf8"))).toMatchObject({
      disposition: { evidence: "partial", gate: "fail" },
      conditions: [
        { metric: "complete-coverage", actual: false, verdict: "fail" },
        { metric: "known-account-universe", actual: true, verdict: "pass" },
      ],
    });

    const checked = await run("validate", "--input", saved);
    expect(checked).toMatchObject({ exitCode: 0, stderr: "" });
    const report: unknown = JSON.parse(checked.stdout);
    expect(report).toHaveProperty("summary", { basis: "document-structure" });
    expect(report).toMatchObject({
      inputKind: "validation",
      disposition: {
        execution: "complete",
        evidence: "not-applicable",
        decision: "unevaluated",
        gate: "not-requested",
      },
      conditions: [],
    });

    const gated = await run("validate", "--input", saved, "--gate", gatePath);
    expect(gated).toMatchObject({ exitCode: 1, stderr: "" });
    expect(JSON.parse(gated.stdout)).toMatchObject({
      disposition: { evidence: "not-applicable", gate: "fail" },
      conditions: [
        {
          metric: "complete-coverage",
          actual: "not-applicable",
          verdict: "fail",
        },
        {
          metric: "known-account-universe",
          actual: "not-applicable",
          verdict: "fail",
        },
      ],
    });
  });

  test("unknown table coverage stays unknown while a known universe passes", async () => {
    const ws = workspace();
    const input = {
      ...complete,
      snapshot: {
        ...complete.snapshot,
        coverage: { ...complete.snapshot.coverage, sessions: "unknown" },
      },
    };
    const result = await run(
      "validate",
      "--input",
      ws.document("manifest", input),
      "--gate",
      ws.document("gate", gate),
    );
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      conditions: [
        { actual: "unknown", reason: "unknown-coverage", verdict: "fail" },
        { actual: true, verdict: "pass" },
      ],
    });
  });

  test.each([receipt, gate, limits])(
    "$kind supports structural validation only",
    async (input) => {
      const ws = workspace();
      const path = ws.document("input", input);
      const structure = await run("validate", "--input", path);
      expect(structure.exitCode).toBe(0);
      expect(JSON.parse(structure.stdout)).toMatchObject({
        inputKind: input.kind,
        disposition: { evidence: "not-applicable", decision: "unevaluated" },
        summary: { basis: "document-structure" },
      });
      const result = await run(
        "validate",
        "--input",
        path,
        "--gate",
        ws.document("gate", gate),
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        disposition: { execution: "complete", gate: "fail" },
        conditions: [
          {
            metric: "complete-coverage",
            actual: "not-applicable",
            verdict: "fail",
          },
          {
            metric: "known-account-universe",
            actual: "not-applicable",
            verdict: "fail",
          },
        ],
      });
    },
  );
});

describe("command limits and cancellation", () => {
  test.each([
    ["--gate", limits, "EXPECTED_GATE"],
    ["--limits", gate, "EXPECTED_LIMITS"],
  ] as const)("rejects the wrong document for %s", async (flag, body, code) => {
    const ws = workspace();
    const out = join(ws.path, "unused");
    const result = await run(
      "validate",
      "--input",
      ws.document("input", manifest),
      flag,
      ws.document("control", body),
      "--out",
      out,
    );
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      code,
      source: flag.slice(2),
    });
    expect(existsSync(out)).toBe(false);
  });

  test.each([
    [{ maxInputBytes: 8 }, "input-byte-limit"],
    [{ maxDepth: 1 }, "MAX_DEPTH"],
    [{ maxOutputBytes: 16 }, "output-byte-limit"],
  ] as const)(
    "a resource failure suppresses the output file: %j",
    async (overrides, code) => {
      const ws = workspace();
      const out = join(ws.path, "unused");
      const result = await run(
        "validate",
        "--input",
        ws.document("input", manifest),
        "--limits",
        ws.document("limits", { ...limits, ...overrides }),
        "--out",
        out,
      );
      expect(result).toMatchObject({ exitCode: 3, stdout: "" });
      expect(JSON.parse(result.stderr)).toMatchObject({
        code,
        disposition: { execution: "failed" },
      });
      expect(existsSync(out)).toBe(false);
    },
  );

  test("an abort during the command returns 130 without publishing", async () => {
    const ws = workspace();
    const out = join(ws.path, "unused");
    const controller = new AbortController();
    const pending = runCommand(
      ["validate", "--input", ws.document("input", manifest), "--out", out],
      controller.signal,
    );
    controller.abort("synthetic-private-reason");
    const result = await pending;
    expect(result).toMatchObject({ exitCode: 130, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({ code: "interrupted" });
    expect(result.stderr).not.toContain("synthetic-private-reason");
    expect(existsSync(out)).toBe(false);
  });
});
