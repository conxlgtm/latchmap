import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ContractError,
  decodeScenarioYaml,
  defaultLimits,
  payloadDigest,
  type ScenarioDocument,
  type ScenarioGridDocument,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import type {
  AssessmentForecastMismatch,
  AssessmentForecastScope,
} from "../src/public-result.ts";
import { runAssessmentForecast } from "../src/simulation-file.ts";

const scenarioFile = "provider-inventory-scenario.yaml";
const fixture = decodeScenarioYaml(
  readFileSync(join("examples", scenarioFile)),
);
const fixtureScope: AssessmentForecastScope = {
  rp: "demo",
  asOf: "2027-01-31T23:59:59.000Z",
  inventoryDigest: fixture.population.digest,
  policyDigest: fixture.policy.digest,
  capabilitiesDigest: fixture.capabilities.digest,
};
const assets = [
  fixture.population.file,
  fixture.policy.file,
  fixture.capabilities.file,
];

function stageAssets(root: string, names: readonly string[]) {
  for (const name of names)
    writeFileSync(join(root, name), readFileSync(join("examples", name)), {
      mode: 0o600,
    });
}

function stageJson(
  root: string,
  scenario: ScenarioDocument | ScenarioGridDocument,
) {
  const path = join(root, "variant.json");
  writeFileSync(path, JSON.stringify(scenario));
  return path;
}

function run(path: string, scope = fixtureScope) {
  return runAssessmentForecast(
    { path, historyAnchor: undefined, out: undefined },
    scope,
    defaultLimits,
    new AbortController().signal,
  );
}

test("links a frozen forecast without inventory aliases, paths, or account traces", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
  stageAssets(temp.path, [scenarioFile, ...assets]);
  const result = await run(join(temp.path, scenarioFile));
  expect(result).toMatchObject({
    status: "linked",
    scenario: "provider-inventory-example",
    scenarioDigest: payloadDigest("scenario", fixture),
    report: {
      basis: "modeled",
      inputReceipt: { population: "frozen-inventory" },
      population: { included: 1, declared: 1, omitted: 0 },
      disposition: { decision: "unevaluated" },
    },
  });
  assert(result.status === "linked" && result.report.kind === "simulation");
  const [sample] = result.report.replicates;
  assert(sample);
  expect(sample).not.toHaveProperty("trace");
  expect(
    sample.views.find(
      ({ at, phase }) =>
        at === "2027-02-01T00:00:00.000Z" && phase === "after-boundary",
    )?.buckets,
  ).toEqual({ T: 0, O: 0, R: 0, N: 1, U: 0 });
  const receipt = JSON.stringify(result);
  expect(receipt).not.toContain("C-source");
  for (const privatePath of [temp.path, scenarioFile, ...assets])
    expect(receipt).not.toContain(privatePath);
});

test("links at the budget limits when the audit has no capabilities digest", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
  stageAssets(temp.path, assets);
  const path = stageJson(temp.path, {
    ...fixture,
    limits: {
      ...fixture.limits,
      maxExecutedEvents: 62_500_000,
      maxWallSeconds: 900,
    },
  });
  await expect(
    run(path, { ...fixtureScope, capabilitiesDigest: null }),
  ).resolves.toMatchObject({
    status: "linked",
    report: {
      assumptions: { capabilities: { initial: fixture.capabilities.digest } },
    },
  });
});

const otherDigest = "0".repeat(64);
const controls = [
  { name: "a foreign RP", patch: { scope: ["foreign"] }, reason: "scope" },
  {
    name: "more than one RP",
    patch: { scope: ["demo", "foreign"] },
    reason: "scope",
  },
  {
    name: "a stale snapshot",
    patch: {
      snapshot: "2027-01-30T23:59:59.000Z",
      preWindow: "frozenPopulation",
    },
    reason: "snapshot-time",
  },
  {
    name: "a later start",
    patch: {
      start: "2027-02-01T00:00:00.000Z",
      preWindow: "frozenPopulation",
      rollout: fixture.rollout.map((step) => ({
        ...step,
        at: "2027-02-01T00:00:00.000Z",
      })),
    },
    reason: "snapshot-time",
  },
  {
    name: "another inventory digest",
    patch: { population: { ...fixture.population, digest: otherDigest } },
    reason: "inventory-digest",
  },
  {
    name: "another policy digest",
    patch: { policy: { ...fixture.policy, digest: otherDigest } },
    reason: "policy-digest",
  },
  {
    name: "another capabilities digest",
    patch: { capabilities: { ...fixture.capabilities, digest: otherDigest } },
    reason: "capabilities-digest",
  },
  {
    name: "provider totals",
    patch: { population: { ...fixture.population, kind: "provider-totals" } },
    reason: "scenario-form",
  },
  {
    name: "a generated population",
    patch: {
      population: { file: fixture.population.file, digest: otherDigest },
    },
    reason: "scenario-form",
  },
  {
    name: "modeled returns",
    patch: {
      defaultProfile: {
        ...fixture.defaultProfile,
        profile: {
          ...fixture.defaultProfile.profile,
          activity: {
            kind: "oneOpportunity",
            opportunityAt: fixture.start,
            returnBps: 10_000,
          },
        },
      },
    },
    reason: "scenario-form",
  },
  {
    name: "multiple replicates",
    patch: { limits: { ...fixture.limits, replicates: 2 } },
    reason: "variant-budget",
  },
  {
    name: "too many events",
    patch: { limits: { ...fixture.limits, maxExecutedEvents: 62_500_001 } },
    reason: "variant-budget",
  },
  {
    name: "too much time",
    patch: { limits: { ...fixture.limits, maxWallSeconds: 901 } },
    reason: "variant-budget",
  },
] satisfies readonly {
  name: string;
  patch: Partial<ScenarioDocument>;
  reason: AssessmentForecastMismatch;
}[];

test.each(controls)(
  "rejects $name before opening missing references",
  async ({ patch, reason }) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
    const scenario = { ...fixture, ...patch };
    const path = stageJson(temp.path, scenario);
    await expect(run(path)).resolves.toEqual({
      status: "unmatched",
      scenario: fixture.id,
      scenarioDigest: payloadDigest("scenario", scenario),
      reasons: [reason],
    });
  },
);

test("rejects a grid without opening its missing scenario", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
  const grid: ScenarioGridDocument = {
    kind: "scenario-grid",
    schemaVersion: "1.0",
    id: "grid-control",
    seeds: ["one"],
    settings: [
      { id: "control", control: { file: scenarioFile, digest: otherDigest } },
    ],
    limits: {
      maxRuns: 1,
      maxAccountRuns: 1,
      maxExecutedEvents: 1,
      maxWallSeconds: 1,
    },
  };
  await expect(run(stageJson(temp.path, grid))).resolves.toEqual({
    status: "unmatched",
    scenario: grid.id,
    scenarioDigest: payloadDigest("scenario-grid", grid),
    reasons: ["scenario-form"],
  });
});

test("keeps an invalid scenario as an input error", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
  const path = stageJson(temp.path, {
    ...fixture,
    scope: ["foreign"],
    limits: { ...fixture.limits, replicates: 0 },
  });
  await expect(run(path)).rejects.toBeInstanceOf(ContractError);
});

test("checks the actual inventory digest after the declarations match", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-variant-"));
  stageAssets(temp.path, [scenarioFile, ...assets]);
  const inventory = join(temp.path, fixture.population.file);
  writeFileSync(
    inventory,
    readFileSync(inventory, "utf8").replace(
      "provider-minimal",
      "other-provider",
    ),
  );
  await expect(run(join(temp.path, scenarioFile))).rejects.toMatchObject({
    code: "SIMULATION_ARTIFACT_MISMATCH",
    exitCode: 2,
  });
});
