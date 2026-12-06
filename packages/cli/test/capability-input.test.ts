import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import initial from "../../../data/registry/initial.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const capabilities = {
  kind: "capabilities",
  schemaVersion: "1.0",
  revision: initial.revision,
  entries: initial.capabilities,
};
const criterion = {
  metric: "complete-coverage",
  operator: "eq",
  expected: true,
};

function validate(input: string, ...options: string[]) {
  return runCommand(
    ["validate", "--input", input, ...options],
    new AbortController().signal,
  );
}

test.each([initial, capabilities])(
  "$kind has no manifest evidence, even in a saved result",
  async (document) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-capability-"));
    const input = join(dir.path, "input");
    const gate = join(dir.path, "gate");
    const saved = join(dir.path, "result");
    writeFileSync(input, JSON.stringify(document));
    writeFileSync(
      gate,
      JSON.stringify({
        kind: "gate",
        schemaVersion: "1.0",
        conditions: [criterion],
      }),
    );

    const shell = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/main.ts", import.meta.url)),
        "validate",
        "--input",
        input,
        "--out",
        saved,
        "--gate",
        gate,
      ],
      { encoding: "utf8" },
    );
    expect(shell).toMatchObject({ status: 1, stdout: "", stderr: "" });
    const result = readFileSync(saved, "utf8");
    expect(JSON.parse(result)).toMatchObject({
      kind: "validation",
      inputKind: document.kind,
      summary: { basis: "document-structure" },
      disposition: {
        decision: "unevaluated",
        evidence: "not-applicable",
        gate: "fail",
      },
      conditions: [
        {
          ...criterion,
          actual: "not-applicable",
          reason: "not-applicable",
          verdict: "fail",
        },
      ],
    });
    const nested = await validate(saved);
    expect(nested).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(nested.stdout)).toMatchObject({
      inputKind: "validation",
      summary: { basis: "document-structure" },
      disposition: {
        decision: "unevaluated",
        evidence: "not-applicable",
        gate: "not-requested",
      },
      conditions: [],
    });

    const wrongGate = await validate(saved, "--gate", input);
    expect(wrongGate).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(wrongGate.stderr)).toMatchObject({
      source: "gate",
      path: "/kind",
      code: "EXPECTED_GATE",
    });

    writeFileSync(
      saved,
      result
        .replace('"gate":"fail"', '"gate":"pass"')
        .replace('"actual":"not-applicable"', '"actual":true')
        .replace('"reason":"not-applicable"', '"reason":"complete-coverage"')
        .replace('"verdict":"fail"', '"verdict":"pass"'),
    );
    const forged = await validate(saved);
    expect(forged).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(forged.stderr)).toMatchObject({
      source: "input",
      code: "INVALID_DOCUMENT",
    });
  },
);

test.each([
  ["registry", "algorithms"],
  ["registry", "capabilities"],
  ["capabilities", "entries"],
])(
  "rejects a rounded signed ID at %s %s before schema or digest checks",
  async (kind, table) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-capability-"));
    const input = join(dir.path, "private-alias");
    writeFileSync(
      input,
      `{"${table}":[{}, {"alg":-7.0000000000000001}],"schemaVersion":"1.0","kind":"${kind}"}`,
    );
    const result = await validate(input);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      source: "input",
      code: "INVALID_NUMBER",
      path: `/${table}/1/alg`,
    });
    expect(result.stderr).not.toContain(input);

    writeFileSync(
      input,
      `{"${table}":{"private-key":{"alg":-7.0000000000000001}},"schemaVersion":"1.0","kind":"${kind}"}`,
    );
    const malformed = await validate(input);
    expect(malformed.exitCode).toBe(2);
    expect(malformed.stderr).not.toContain("private-key");
  },
);
