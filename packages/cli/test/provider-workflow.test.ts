import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import {
  decodeScenarioYaml,
  normalizeInventory,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import { supabaseExample } from "../../../examples/supabase-example.ts";
import { runCommand } from "../src/command.ts";
import type { SimulationFileReport } from "../src/public-result.ts";

const examples = [
  "provider-inventory.json",
  "provider-inventory-scenario.yaml",
  "provider-totals.json",
  "provider-totals-scenario.yaml",
  "coverage-gate.json",
  "cutoff.json",
  "retirement-control-capabilities.json",
];
const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);

function stage(root: string) {
  for (const file of examples)
    writeFileSync(join(root, file), readFileSync(join("examples", file)), {
      mode: 0o600,
      flag: "wx",
    });
  return {
    policy: join(root, "cutoff.json"),
    gate: join(root, "coverage-gate.json"),
    complete: join(root, "provider-inventory.json"),
    totals: join(root, "provider-totals.json"),
    completeScenario: join(root, "provider-inventory-scenario.yaml"),
    totalsScenario: join(root, "provider-totals-scenario.yaml"),
  };
}

function resultBody(
  result: Awaited<ReturnType<typeof run>>,
  exitCode = 0,
): unknown {
  expect(result).toMatchObject({ exitCode, stderr: "" });
  return JSON.parse(result.stdout);
}

function forecast(result: Awaited<ReturnType<typeof run>>) {
  const report = resultBody(result) as SimulationFileReport;
  assert(report.kind === "simulation");
  const sample = report.replicates[0];
  assert(sample);
  return { report, sample };
}

test("the minimal complete snapshot loses one direct account at the policy boundary", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-provider-"));
  const paths = stage(temp.path);
  expect(
    resultBody(
      await run("validate", "--input", paths.complete, "--gate", paths.gate),
    ),
  ).toMatchObject({ disposition: { evidence: "complete", gate: "pass" } });
  const assessment = await run(
    "assess",
    "--inventory",
    paths.complete,
    "--policy",
    paths.policy,
  );
  expect(resultBody(assessment)).toMatchObject({
    disposition: { evidence: "complete", decision: "unevaluated" },
    population: { included: 1, declared: 1, omitted: 0 },
    current: { direct: { yes: 1, no: 0, unknown: 0 } },
    retireNow: { buckets: { T: 0, O: 0, R: 0, N: 1, U: 0 } },
    loss: { certain: 1, possible: 0 },
  });
  const { report, sample } = forecast(
    await run("simulate", "--scenario", paths.completeScenario),
  );
  expect(report).toMatchObject({
    disposition: { evidence: "complete", decision: "unevaluated" },
    inputReceipt: { population: "frozen-inventory" },
    assumptions: { calibration: "frozen-snapshot" },
    population: { included: 1, declared: 1, omitted: 0, coverage: "complete" },
  });
  const boundary = sample.views.filter(
    ({ at }) => at === "2027-02-01T00:00:00.000Z",
  );
  expect(boundary.map(({ phase, buckets }) => [phase, buckets])).toEqual([
    ["before-boundary", { T: 0, O: 1, R: 0, N: 0, U: 0 }],
    ["after-boundary", { T: 0, O: 0, R: 0, N: 1, U: 0 }],
    ["observation", { T: 0, O: 0, R: 0, N: 1, U: 0 }],
  ]);
  expect(
    boundary.map(({ sessionImpact }) => sessionImpact.accountsWithoutInventory),
  ).toEqual([0, 0, 0]);
  expect(sample.counts).toMatchObject({ returns: 0, offers: 0, proved: 0 });
  expect(assessment.stdout).not.toContain("C-source");
  expect(readFileSync(paths.complete)).toEqual(
    readFileSync("examples/provider-inventory.json"),
  );
});

test("totals keep an explicit zero and cannot produce account results, a forecast, or a passing strict gate", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-provider-"));
  const paths = stage(temp.path);
  const args = ["--provider-totals", paths.totals, "--policy", paths.policy];
  const assess = resultBody(await run("assess", ...args));
  const simulated = resultBody(
    await run("simulate", "--scenario", paths.totalsScenario),
  );
  const facts = {
    basis: "provider-algorithm-totals",
    population: { declared: null, included: null, omitted: null },
    credentials: {
      unit: "credential-rows",
      rows: 18,
      algorithms: [
        { alg: -257, credentials: 0 },
        { alg: -7, credentials: 18 },
      ],
    },
    accountMetrics: null,
    unavailableReason: "account-mapping-not-supplied",
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
    },
  };
  expect(assess).toMatchObject({
    ...facts,
    command: "assess",
    cutoff: { refused: [-7] },
  });
  expect(simulated).toMatchObject({
    ...facts,
    command: "simulate",
    replicates: null,
  });
  expect(assess).not.toHaveProperty("loss");
  expect(simulated).not.toHaveProperty("accounts");
  expect(
    resultBody(
      await run("validate", "--input", paths.totals, "--gate", paths.gate),
      1,
    ),
  ).toMatchObject({
    disposition: { execution: "complete", evidence: "partial", gate: "fail" },
    conditions: [
      {
        metric: "complete-coverage",
        actual: "unknown",
        reason: "unknown-coverage",
        verdict: "fail",
      },
      {
        metric: "known-account-universe",
        actual: "unknown",
        reason: "unknown-account-universe",
        verdict: "fail",
      },
    ],
  });
  const mixed = await run("assess", ...args, "--inventory", paths.complete);
  expect(mixed).toMatchObject({ exitCode: 2, stdout: "" });
  chmodSync(paths.totals, 0o644);
  for (const response of [
    await run("assess", ...args),
    await run("simulate", "--scenario", paths.totalsScenario),
    await run("validate", "--input", paths.totals),
  ]) {
    expect(response).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(response.stderr)).toMatchObject({
      code: "non-private-input",
    });
  }
});

test.each([null, 3])(
  "whole-scope bounds preserve omitted accounts for declared universe %s",
  async (universe) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-provider-"));
    const paths = stage(temp.path);
    const complete = decodeAccountInventory(readFileSync(paths.complete));
    complete.snapshot.coverage.accounts = "partial";
    complete.snapshot.accountUniverse = universe;
    writeFileSync(paths.complete, JSON.stringify(complete));
    const result = resultBody(
      await run(
        "assess",
        "--inventory",
        paths.complete,
        "--policy",
        paths.policy,
      ),
    );
    expect(result).toMatchObject({
      disposition: { evidence: "partial" },
      population: {
        included: 1,
        declared: universe,
        omitted: universe === null ? null : 2,
      },
      scopeBounds: {
        newDirectLoss: { min: 1, max: universe },
        withoutDirectAfterRefusal: { min: 1, max: universe },
      },
      providerRequests: [{ code: "account-roster" }],
    });
  },
);

test.each(["export-only", "enriched"] as const)(
  "frozen forecast uses the real observed paths from the %s pilot",
  async (mode) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-provider-"));
    const paths = stage(temp.path);
    const scenario = decodeScenarioYaml(readFileSync(paths.completeScenario));
    const data = decodeAccountInventory(
      Buffer.from(JSON.stringify(supabaseExample(mode))),
    );
    data.snapshot.sourceClass = "authorized-export";
    data.snapshot.coverage.accounts = "partial";
    data.snapshot.accountUniverse = null;
    scenario.population.digest = normalizeInventory(data).digest();
    scenario.goal.basisPoints = 0;
    writeFileSync(paths.complete, JSON.stringify(data));
    const scenarioPath = join(temp.path, "frozen.json");
    writeFileSync(scenarioPath, JSON.stringify(scenario), { mode: 0o600 });
    const response = await run("simulate", "--scenario", scenarioPath);
    const { report, sample } = forecast(response);
    const first = sample.views[0];
    const last = sample.views.at(-1);
    expect(report).toMatchObject({
      sourceClass: "authorized-export",
      disposition: { evidence: "partial" },
      population: { included: 7, declared: null, omitted: null },
    });
    expect(first?.direct.yes).toBe(mode === "enriched" ? 6 : 0);
    expect(first?.metrics.qualifyingVerification).toMatchObject({
      importedSyntheticPaths: 0,
      modeledPaths: 0,
    });
    expect(last?.direct.yes).toBe(mode === "enriched" ? 2 : 0);
    expect(last?.buckets.U).toBe(mode === "enriched" ? 1 : 7);
    expect(sample.goal).toMatchObject({
      first: { status: "unknown" },
      sustained: { status: "unknown" },
    });
    expect(response.stdout).not.toMatch(/"(?:A-source|F-target|G-direct)"/u);
  },
);

test("a changed digest or provider behavior assumption does not publish a result", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-provider-"));
  const paths = stage(temp.path);
  const scenario = decodeScenarioYaml(readFileSync(paths.totalsScenario));
  const out = join(temp.path, "new.json");
  const approved = readFileSync(paths.totals, "utf8");
  writeFileSync(
    paths.totals,
    approved.replace('"credentials": 18', '"credentials": 19'),
  );
  const mismatch = await run(
    "simulate",
    "--scenario",
    paths.totalsScenario,
    "--out",
    out,
  );
  expect(mismatch).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(mismatch.stderr)).toMatchObject({
    code: "SIMULATION_ARTIFACT_MISMATCH",
    path: "/population/digest",
  });
  expect(existsSync(out)).toBe(false);
  writeFileSync(paths.totals, approved);
  scenario.defaultProfile.profile.independentDirectBps = 1;
  const scenarioPath = join(temp.path, "unapproved.json");
  writeFileSync(scenarioPath, JSON.stringify(scenario), { mode: 0o600 });
  const behavior = await run(
    "simulate",
    "--scenario",
    scenarioPath,
    "--out",
    out,
  );
  expect(behavior).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(behavior.stderr)).toMatchObject({
    code: "SIMULATION_FROZEN_REQUIRED",
  });
  expect(existsSync(out)).toBe(false);
  expect(readFileSync(paths.totals, "utf8")).toBe(approved);
});
