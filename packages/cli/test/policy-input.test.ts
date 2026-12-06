import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { runCommand } from "../src/command.ts";

const planned = fileURLToPath(
  new URL("../../../examples/cutoff.json", import.meta.url),
);
function validate(input: string, ...options: string[]) {
  return runCommand(
    ["validate", "--input", input, ...options],
    new AbortController().signal,
  );
}

test("a static policy supplies neither evidence for a gate nor an execution decision", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-policy-"));
  const saved = join(dir.path, "validation");
  const gate = join(dir.path, "gate");
  const metrics = ["complete-coverage", "known-account-universe"];
  writeFileSync(
    gate,
    JSON.stringify({
      kind: "gate",
      schemaVersion: "1.0",
      conditions: metrics.map((metric) => ({
        metric,
        operator: "eq",
        expected: true,
      })),
    }),
  );

  const plain = await validate(planned);
  expect(plain).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(plain.stdout)).toMatchObject({
    inputKind: "policy",
    summary: { basis: "document-structure" },
    notice:
      "Document structure only. Evidence and readiness were not assessed.",
    disposition: {
      execution: "complete",
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "not-requested",
    },
    conditions: [],
  });
  const gated = await validate(planned, "--gate", gate, "--out", saved);
  expect(gated).toEqual({ exitCode: 1, stdout: "", stderr: "" });
  const text = readFileSync(saved, "utf8");
  expect(JSON.parse(text)).toMatchObject({
    inputKind: "policy",
    disposition: {
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "fail",
    },
    conditions: metrics.map((metric) => ({
      metric,
      actual: "not-applicable",
      reason: "not-applicable",
      verdict: "fail",
    })),
  });
  const replay = await validate(saved);
  expect(replay.exitCode).toBe(0);
  expect(JSON.parse(replay.stdout)).toMatchObject({
    inputKind: "validation",
    summary: { basis: "document-structure" },
  });
  writeFileSync(saved, text.replace('"gate":"fail"', '"gate":"pass"'));
  const forged = await validate(saved);
  expect(forged).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(forged.stderr)).toMatchObject({
    code: "INVALID_DOCUMENT",
    source: "input",
    path: "/disposition/gate",
  });
});

test("policy input cannot provide its own anchor, limits, or gate", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-policy-"));
  const input = join(dir.path, "input");
  const text = readFileSync(planned, "utf8");
  const secret = "private-subject";
  for (const property of [
    `"anchor":{"rp":"${secret}","head":null,"policyDigest":"${"0".repeat(64)}"}`,
    `"${secret}":1.0000000000000001`,
  ]) {
    writeFileSync(input, text.replace("{", `{${property},`));
    const rejected = await validate(input);
    expect(rejected).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(rejected.stderr)).toMatchObject({
      code: "INVALID_DOCUMENT",
      source: "input",
      path: "",
    });
    expect(rejected.stderr).not.toContain(secret);
  }
  for (const [flag, code] of [
    ["--limits", "EXPECTED_LIMITS"],
    ["--gate", "EXPECTED_GATE"],
  ] as const) {
    const rejected = await validate(planned, flag, planned);
    expect(rejected).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(rejected.stderr)).toMatchObject({ code, path: "/kind" });
  }
});
