import {
  payloadDigest,
  type ScenarioGridDocument,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import { sensitivityExample } from "../../../examples/sensitivity-example.ts";
import { prepareExperiment } from "../src/experiment-plan.ts";
import { simulateExperiment } from "../src/experiment.ts";
import { simulateWithinBudget, type SimulationInput } from "../src/simulate.ts";
import type { ExperimentRun } from "../src/public-result.ts";

const targetCounts = [
  3, 3, 3, 3, 3, 3, 3, 3, 5, 2, 3, 2, 4, 4, 2, 5, 3, 3, 4, 2,
];

function checked(run: ExperimentRun) {
  if (run.status !== "complete") throw new Error("Missing independent result");
  return run;
}

function pairedFixture() {
  const { grid, scenariosByFile } = sensitivityExample();
  const setting = grid.settings.find(({ id }) => id === "central");
  const seed = grid.seeds[0];
  if (!setting?.variant || seed === undefined)
    throw new Error("Missing pair fixture");
  const control = scenariosByFile.get(setting.control.file);
  if (!control) throw new Error("Missing control scenario");
  return {
    grid: { ...grid, seeds: [seed], settings: [setting] },
    settings: setting,
    scenariosByFile,
    control,
  };
}

function setVariant(
  fixture: ReturnType<typeof pairedFixture>,
  patch: Partial<SimulationInput["scenario"]>,
) {
  const scenario = { ...fixture.control.scenario, id: "variant", ...patch };
  const digest = payloadDigest("scenario", scenario);
  const file = "variant.json";
  fixture.scenariosByFile.set(file, {
    ...fixture.control,
    scenario,
    scenarioDigest: digest,
  });
  return {
    ...fixture.grid,
    settings: [{ ...fixture.settings, variant: { file, digest } }],
  };
}

test("distinguishes deterministic endpoints, sampled spread, and paired outcomes", () => {
  const { grid, scenariosByFile } = sensitivityExample();
  const report = simulateExperiment(grid, scenariosByFile);
  const get = (name: string) => {
    const row = report.settings.find(({ id }) => id === name);
    if (!row) throw new Error("Missing scenario setting");
    return row;
  };
  expect(report).toMatchObject({
    calibration: "illustrative",
    accounts: 6,
    runs: { requested: 100, completed: 100, missing: 0 },
  });
  expect(get("low").controlSummary.buckets.T).toMatchObject({
    min: 0,
    max: 0,
    p05: 0,
    median: 0,
    p95: 0,
  });
  expect(get("high").controlSummary.buckets.T).toMatchObject({
    min: 6,
    max: 6,
    p05: 6,
    median: 6,
    p95: 6,
  });
  const central = get("central");
  expect(
    central.perSeed.map(({ control }) => checked(control).buckets.T),
  ).toEqual(targetCounts);
  expect(central.controlSummary.buckets.T).toEqual({
    min: 2,
    max: 5,
    sum: 63,
    p05: 2,
    median: 3,
    p95: 5,
  });
  expect(central.controlSummary.goal).toMatchObject({
    reached: 16,
    censored: 4,
    unknown: 0,
    missing: 0,
    firstConfirmationMs: {
      min: 1_252_860_000,
      max: 1_252_860_000,
      median: null,
    },
  });
  expect(central.variantSummary?.goal).toEqual({
    reached: 0,
    censored: 20,
    unknown: 0,
    missing: 0,
    firstConfirmationMs: null,
  });
  expect(
    central.perSeed.map((row) =>
      "paired" in row && row.paired.status === "paired"
        ? row.paired.buckets.T
        : null,
    ),
  ).toEqual(targetCounts.map((count) => -count));
  expect(central.pairedSummary?.buckets.T).toMatchObject({
    min: -5,
    max: -2,
    sum: -63,
  });
  expect(report.acrossAssumptions.control.buckets.T).toEqual({
    min: { setting: "low", sum: 0, runs: 20 },
    max: { setting: "high", sum: 120, runs: 20 },
  });
  for (const { perSeed } of report.settings) {
    for (const row of perSeed) {
      expect(
        Object.values(checked(row.control).buckets).reduce(
          (sum, count) => sum + count,
          0,
        ),
      ).toBe(6);
      if ("paired" in row && row.paired.status === "paired")
        expect(
          Object.values(row.paired.buckets).reduce(
            (sum, count) => sum + count,
            0,
          ),
        ).toBe(0);
    }
  }
});

test("identical assumptions and strategy have exact zero paired delta with separate scenario identities", () => {
  const fixture = pairedFixture();
  const grid = setVariant(fixture, {});
  const [row] = simulateExperiment(grid, fixture.scenariosByFile).settings;
  const pair = row?.perSeed[0];
  if (!pair || !("paired" in pair)) throw new Error("Missing identical pair");
  expect(pair.control.scenarioDigest).not.toBe(pair.variant.scenarioDigest);
  expect(pair.paired).toEqual({
    status: "paired",
    buckets: { T: 0, O: 0, R: 0, N: 0, U: 0 },
  });
});

test("refuses a different horizon and a schedule with a different matched return slot", () => {
  const fixture = pairedFixture();
  const differentHorizon = setVariant(fixture, {
    endExclusive: "2027-02-03T00:00:00.000Z",
  });
  expect(() =>
    simulateExperiment(differentHorizon, fixture.scenariosByFile),
  ).toThrow(
    expect.objectContaining({
      code: "SCENARIO_GRID_BASELINE_MISMATCH",
      path: "/settings/0/variant",
    }),
  );
  const { defaultProfile } = fixture.control.scenario;
  const movedReturn = setVariant(fixture, {
    defaultProfile: {
      ...defaultProfile,
      profile: {
        ...defaultProfile.profile,
        activity: {
          kind: "oneOpportunity",
          opportunityAt: "2027-01-15T12:02:00.000Z",
          returnBps: 5_000,
        },
      },
    },
  });
  expect(() =>
    simulateExperiment(movedReturn, fixture.scenariosByFile),
  ).toThrow(
    expect.objectContaining({
      code: "SCENARIO_GRID_INCOMPATIBLE_PAIR",
      path: "/settings/0/variant",
    }),
  );
});

test("the grid deadline takes precedence over a mismatch late in a return schedule", () => {
  const fixture = pairedFixture();
  const first = Date.parse("2027-01-15T12:00:00.000Z");
  const times = Array.from({ length: 1_024 }, (_, i) =>
    new Date(first + i * 1_000).toISOString(),
  );
  const schedule = (opportunities: string[]) => ({
    ...fixture.control.scenario.defaultProfile,
    profile: {
      ...fixture.control.scenario.defaultProfile.profile,
      activity: { kind: "schedule" as const, opportunities, returnBps: 5_000 },
    },
  });
  const scenario = {
    ...fixture.control.scenario,
    defaultProfile: schedule(times),
  };
  const scenarioDigest = payloadDigest("scenario", scenario);
  const control = { ...fixture.control, scenario, scenarioDigest };
  const settings = {
    ...fixture.settings,
    control: { ...fixture.settings.control, digest: scenarioDigest },
  };
  fixture.scenariosByFile.set(settings.control.file, control);
  const changed = setVariant(
    { ...fixture, control, settings },
    {
      defaultProfile: schedule([
        ...times.slice(0, -1),
        new Date(first + 1_023_001).toISOString(),
      ]),
    },
  );
  const grid = { ...changed, limits: { ...changed.limits, maxWallSeconds: 1 } };
  expect(() =>
    prepareExperiment(grid, fixture.scenariosByFile, undefined, () => 0),
  ).toThrow(
    expect.objectContaining({ code: "SCENARIO_GRID_INCOMPATIBLE_PAIR" }),
  );
  let monotonic = 0;
  expect(() =>
    prepareExperiment(
      grid,
      fixture.scenariosByFile,
      undefined,
      () => (monotonic += 100),
    ),
  ).toThrow("SCENARIO_GRID_TIME_LIMIT");
});

test("records an exhausted arm as missing, not no access or a censored goal", () => {
  const fixture = pairedFixture();
  const grid = setVariant(fixture, {
    limits: { ...fixture.control.scenario.limits, maxExecutedEvents: 1 },
  });
  const result = simulateExperiment(grid, fixture.scenariosByFile);
  expect(result.runs).toEqual({ requested: 2, completed: 1, missing: 1 });
  const [row] = result.settings;
  expect(row?.perSeed[0]).toMatchObject({
    control: { status: "complete" },
    variant: { status: "missing", reason: "event-limit" },
    paired: { status: "missing" },
  });
  expect(row?.variantSummary?.goal).toEqual({
    reached: 0,
    censored: 0,
    unknown: 0,
    missing: 1,
    firstConfirmationMs: null,
  });
  expect(result.acrossAssumptions.variant).toMatchObject({
    includedSettings: [],
    excludedSettings: [{ setting: "central", reason: "missing" }],
    buckets: { N: null },
  });
});

test.each([
  ["maxAccountRuns", 11, "SCENARIO_GRID_ACCOUNT_LIMIT"],
  ["maxExecutedEvents", 4_999, "SCENARIO_GRID_EVENT_LIMIT"],
] as const)(
  "rejects aggregate work over %s before running arms",
  (field, value, code) => {
    const { grid, scenariosByFile } = pairedFixture();
    const limits: ScenarioGridDocument["limits"] = {
      ...grid.limits,
      [field]: value,
    };
    expect(() =>
      simulateExperiment({ ...grid, limits }, scenariosByFile),
    ).toThrow(expect.objectContaining({ code, path: `/limits/${field}` }));
  },
);

test("a shared deadline expires inside the engine and cancellation propagates", () => {
  const fixture = pairedFixture();
  expect(() =>
    simulateWithinBudget(fixture.control, undefined, performance.now() - 1),
  ).toThrow("SCENARIO_GRID_TIME_LIMIT");
  const stop = new Error("Stop this synthetic run");
  expect(() =>
    simulateExperiment(
      fixture.grid,
      fixture.scenariosByFile,
      AbortSignal.abort(stop),
    ),
  ).toThrow(stop);
});
