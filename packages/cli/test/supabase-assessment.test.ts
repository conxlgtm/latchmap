import {
  chmodSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { supabaseExample } from "../../../examples/supabase-example.ts";
import expected from "../../../examples/supabase-oracle.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const policy = "examples/cutoff.json";
const reference = "2027-02-01T23:59:59Z";
const ttl = 86_400_000;
const modes = ["export-only", "enriched", "verified-f"] as const;

function run(args: readonly string[], tty = false) {
  return runCommand(["assess", ...args], new AbortController().signal, tty);
}

function privateDocument(root: string, name: string, value: unknown) {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  return path;
}

function readArgs(path: string, rp = expected.rp) {
  return ["--inventory", path, "--rp", rp, "--policy", policy];
}

test.each(modes)(
  "the %s pilot agrees with the independent ledger by totals and account",
  async (mode) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-supabase-"));
    const sample = supabaseExample(mode);
    const path = privateDocument(dir.path, "inventory.json", sample);
    const cmd = readArgs(path);
    const result = await run([...cmd, "--reference-time", reference]);
    const oracle = expected[mode];
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await run([...cmd, "--reference-time", reference])).toEqual(result);
    expect(JSON.parse(result.stdout)).toMatchObject({
      asOf: expected.asOf,
      snapshotAgeMs: ttl,
      scope: { rp: expected.rp },
      disposition: {
        execution: "complete",
        decision: "unevaluated",
        gate: "not-requested",
      },
      population: {
        included: expected.population.accounts,
        declared: expected.population.accounts,
        omitted: 0,
      },
      credentials: {
        rows: expected.population.credentials,
        sourceRows: expected.population.sourceCredentials,
        sourceBearingAccounts: expected.population.sourceBearing.length,
        sourceOnlyOnFile: expected.population.sourceOnly.length,
        mixedOnFile: expected.population.mixed.length,
        accountsWithoutRows: expected.population.empty.length,
        completeEmptyLists: expected.population.empty.length,
        unknownAlgorithmRows: 0,
        pendingProofRows: oracle.pendingProof.length,
      },
      current: oracle.current,
      retireNow: oracle.retireNow,
      loss: oracle.loss,
    });
    const terminal = await run(
      [...cmd, "--reference-time", reference, "--no-color"],
      true,
    );
    expect(terminal.exitCode).toBe(0);
    expect(terminal.stdout).toMatch(
      new RegExp(
        `^Confirmed direct\\s+${oracle.current.direct.yes}\\s+${oracle.retireNow.direct.yes}$`,
        "m",
      ),
    );
    expect(terminal.stdout).toMatch(
      /Credential inventory[\s\S]*Sign-in impact/,
    );
    expect(terminal.stdout).toContain("Snapshot age: 1 day (86400000 ms)");
    const lead = terminal.stdout.split("\n\n", 1)[0];
    expect(lead).toContain("7 of 7 roster accounts included");
    expect(lead).toContain(
      `Confirmed direct sign-in: ${oracle.current.direct.yes} to ${oracle.retireNow.direct.yes} of 7.`,
    );
    if (mode === "export-only") {
      expect(lead).toMatch(/^No confirmed direct sign-in losses/u);
      expect(lead).toMatch(/Up to 7 more accounts .* may lose direct sign-in/u);
      expect(lead).not.toContain("Of the confirmed losses");
    } else {
      expect(lead).toMatch(
        new RegExp(
          `^${oracle.loss.certain} accounts would lose direct sign-in`,
          "u",
        ),
      );
    }
    for (const { credential } of sample.credentials) {
      expect(result.stdout).not.toContain(credential);
      expect(terminal.stdout).not.toContain(credential);
    }
    const losses: string[] = [];
    const withoutPath: string[] = [];
    for (const [alias, observation] of Object.entries(oracle.accounts)) {
      const out = join(dir.path, `${alias}.json`);
      const trace = await run([
        ...cmd,
        "--explain-account",
        alias,
        "--out",
        out,
      ]);
      expect(trace).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const privateView: unknown = JSON.parse(readFileSync(out, "utf8"));
      expect(privateView).toMatchObject({ account: alias, ...observation });
      if (
        observation.current.direct === "yes" &&
        observation.retireNow.direct === "no"
      )
        losses.push(alias);
      if (
        observation.current.bucket !== "N" &&
        observation.retireNow.bucket === "N"
      )
        withoutPath.push(alias);
      expect(result.stdout).not.toContain(`"${alias}"`);
    }
    expect(losses).toEqual(oracle.confirmedDirectLoss);
    expect(withoutPath).toEqual(oracle.newlyWithoutQualifyingPath);
  },
);

test("the bundled pilot leads with the enriched run", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-supabase-"));
  const input = privateDocument(dir.path, "inventory.json", supabaseExample());
  const bundled = await run(["--example", "supabase", "--policy", policy]);
  expect(bundled).toMatchObject({ exitCode: 0, stderr: "" });
  expect(await run(readArgs(input))).toEqual(bundled);
  expect(await run(["--inventory", input, "--policy", policy])).toEqual(
    bundled,
  );
});

test("the inventory path rejects mixed scope, wrong RP, unprotected input, and excessive size without an artifact", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-supabase-"));
  const input = supabaseExample("export-only");
  const normal = privateDocument(dir.path, "inventory.json", input);
  const mixed = privateDocument(dir.path, "mixed.json", {
    ...input,
    snapshot: { ...input.snapshot, scope: [expected.rp, "other"] },
  });
  const wrongKind = privateDocument(dir.path, "wrong.json", {
    kind: "limits",
    schemaVersion: "1.0",
  });
  const open = privateDocument(dir.path, "open.json", input);
  chmodSync(open, 0o644);
  const limits = privateDocument(dir.path, "limits.json", {
    kind: "limits",
    schemaVersion: "1.0",
    maxInventoryBytes: 128,
  });
  const out = join(dir.path, "result.json");
  for (const [args, code, exitCode] of [
    [readArgs(mixed), "ASSESSMENT_SINGLE_RP", 2],
    [readArgs(normal, "other"), "ASSESSMENT_SCOPE_MISMATCH", 2],
    [readArgs(wrongKind), "INVALID_DOCUMENT", 2],
    [readArgs(open), "non-private-input", 2],
    [[...readArgs(normal), "--limits", limits], "input-byte-limit", 3],
    [
      [...readArgs(normal), "--reference-time", "2027-01-30T23:59:59Z"],
      "REFERENCE_BEFORE_SNAPSHOT",
      2,
    ],
    [
      [...readArgs(normal), "--reference-time", "2027-02-30T00:00:00Z"],
      "INVALID_UTC",
      2,
    ],
  ] as const) {
    const result = await run([...args, "--out", out]);
    expect(result).toMatchObject({ exitCode, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({ code });
    expect(existsSync(out)).toBe(false);
  }
  const original = readFileSync(normal, "utf8");
  expect((await run([...readArgs(normal), "--out", normal])).exitCode).toBe(2);
  expect(readFileSync(normal, "utf8")).toBe(original);
});
