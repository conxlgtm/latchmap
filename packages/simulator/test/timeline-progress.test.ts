import { expect, test } from "vitest";
import type { SimulationRate } from "../src/public-result.ts";
import {
  createProgressTimeline,
  simulationGoal,
} from "../src/timeline-progress.ts";
import type { ObservationPoint } from "../src/virtual-clock.ts";

const dayMs = 86_400_000;
const midnight = Date.parse("2027-01-02T00:00:00.000Z");

function point(
  atMs: number,
  phase: ObservationPoint["phase"] = "observation",
): ObservationPoint {
  return {
    atMs,
    evaluateAtMs: phase === "before-boundary" ? atMs - 1 : atMs,
    phase,
    labels: [],
  };
}

function sample(
  offsetMs: number,
  numerator: number,
  denominator: number,
  unknownOutcomes = 0,
  phase: ObservationPoint["phase"] = "observation",
) {
  const targetCoverage: SimulationRate = {
    basis: "included-accounts",
    numerator,
    denominator,
    unknownOutcomes,
    reason: denominator === 0 ? "zero-denominator" : null,
  };
  return {
    at: new Date(midnight + offsetMs).toISOString(),
    phase,
    targetCoverage,
  };
}

test("counts repeated events by phase and distinct accounts by UTC day", () => {
  const start = midnight - 1;
  const last = midnight + dayMs;
  const timeline = createProgressTimeline(
    [
      point(start),
      point(midnight, "before-boundary"),
      point(midnight, "after-boundary"),
      point(midnight),
      point(midnight + 1),
      point(last),
    ],
    start,
    last + 1,
  );

  timeline.startAccount();
  timeline.record(0, start, "returns");
  timeline.record(0, start, "returns");
  timeline.record(0, start, "offers");
  timeline.record(3, midnight, "returns");
  timeline.record(3, midnight, "offers");
  timeline.record(3, midnight, "consented");
  timeline.record(3, midnight, "created");
  timeline.record(3, midnight, "persisted");
  timeline.record(3, midnight, "proved");
  timeline.record(3, midnight, "returns");
  timeline.record(3, midnight, "offers");
  timeline.record(4, midnight + 1, "retired");
  timeline.record(4, midnight + 1, "censored");

  timeline.startAccount();
  timeline.record(3, midnight, "returns");
  timeline.record(3, midnight, "offers");
  timeline.record(5, last, "returns");

  timeline.startAccount();
  timeline.record(0, start, "returns");
  timeline.record(0, start, "offers");
  timeline.record(0, start, "offers");

  const before = {
    returns: 3,
    offers: 3,
    consented: 0,
    created: 0,
    persisted: 0,
    proved: 0,
    retired: 0,
    censored: 0,
  };
  const atMidnight = {
    ...before,
    returns: 6,
    offers: 6,
    consented: 1,
    created: 1,
    persisted: 1,
    proved: 1,
  };
  const after = { ...atMidnight, retired: 1, censored: 1 };
  const result = timeline.finish();
  expect(result.byView).toEqual([
    before,
    before,
    before,
    atMidnight,
    after,
    { ...after, returns: 7 },
  ]);
  expect(result.activity.days).toEqual([
    {
      day: "2027-01-01",
      observedMs: 1,
      returnEvents: 3,
      returningAccounts: 2,
      offers: 3,
      promptedAccounts: 2,
    },
    {
      day: "2027-01-02",
      observedMs: dayMs,
      returnEvents: 3,
      returningAccounts: 2,
      offers: 3,
      promptedAccounts: 2,
    },
    {
      day: "2027-01-03",
      observedMs: 1,
      returnEvents: 1,
      returningAccounts: 1,
      offers: 0,
      promptedAccounts: 0,
    },
  ]);
  expect(result.activity.peaks).toEqual({
    returningAccounts: { day: "2027-01-01", count: 2 },
    promptedAccounts: { day: "2027-01-01", count: 2 },
    offers: { day: "2027-01-01", count: 3 },
  });
});

test("keeps idle days and folds later events into the horizon without dropping them", () => {
  const horizon = midnight + 2 * dayMs - 1;
  const timeline = createProgressTimeline(
    [point(midnight), point(horizon)],
    midnight,
    horizon + 1,
  );
  timeline.startAccount();
  timeline.record(1, midnight + dayMs, "returns");
  expect(() => timeline.record(2, horizon, "returns")).toThrow(RangeError);
  expect(() => timeline.record(1, horizon + 1, "returns")).toThrow(RangeError);

  const result = timeline.finish();
  expect(result.byView.map(({ returns }) => returns)).toEqual([0, 1]);
  expect(result.activity.days).toEqual([
    {
      day: "2027-01-02",
      observedMs: dayMs,
      returnEvents: 0,
      returningAccounts: 0,
      offers: 0,
      promptedAccounts: 0,
    },
    {
      day: "2027-01-03",
      observedMs: dayMs,
      returnEvents: 1,
      returningAccounts: 1,
      offers: 0,
      promptedAccounts: 0,
    },
  ]);
  expect(result.activity.peaks).toEqual({
    returningAccounts: { day: "2027-01-03", count: 1 },
    promptedAccounts: null,
    offers: null,
  });
});

test("separates first attainment from the final confirmed run", () => {
  const before = sample(0, 2, 10, 3, "before-boundary");
  const first = sample(0, 5, 10, 1, "after-boundary");
  const regressed = sample(1, 3, 10, 1);
  const uncertain = sample(2, 4, 10, 1);
  const lastRun = sample(3, 6, 10);
  const final = sample(4, 7, 10);
  const result = simulationGoal(
    [before, first, regressed, uncertain, lastRun, final],
    5_000,
  );

  expect(result).toEqual({
    metric: "targetCoverage",
    basisPoints: 5_000,
    basis: "observed-points",
    first: {
      status: "reached",
      at: first.at,
      phase: "after-boundary",
      earlierUncertain: true,
    },
    sustained: {
      status: "reached",
      at: lastRun.at,
      phase: "observation",
      earlierUncertain: true,
    },
  });
});

test("distinguishes a failed last point from an unknown last point", () => {
  const unknown = sample(0, 0, 0);
  const reached = sample(1, 1, 2);
  const missed = sample(2, 0, 2);
  const reachedAgain = sample(3, 1, 2);
  const prefix = [unknown, reached, missed, reachedAgain];

  expect(simulationGoal(prefix, 5_000).sustained).toEqual({
    status: "reached",
    at: reachedAgain.at,
    phase: "observation",
    earlierUncertain: false,
  });
  expect(simulationGoal([unknown, reached, missed], 5_000).sustained).toEqual({
    status: "not-reached-by-end",
  });
  const unresolved = simulationGoal([...prefix, sample(4, 0, 2, 1)], 5_000);
  expect(unresolved.sustained).toEqual({ status: "unknown" });
  expect(simulationGoal([unknown, missed], 5_000).first).toEqual({
    status: "unknown",
  });
});

test("treats zero denominators as unknown even for a zero goal", () => {
  const unknown = sample(0, 0, 0);
  const knownZero = sample(1, 0, 2);
  const unresolved = simulationGoal([unknown], 0);
  expect(unresolved.first).toEqual({ status: "unknown" });
  expect(unresolved.sustained).toEqual({ status: "unknown" });
  expect(simulationGoal([unknown, knownZero], 0).first).toEqual({
    status: "reached",
    at: knownZero.at,
    phase: "observation",
    earlierUncertain: true,
  });
});

test("compares exact products at and just below the threshold", () => {
  const below = sample(0, 2_999_699_999_999_999, 8_999_999_999_999_997);
  const tie = sample(1, 3_333, 10_000);

  expect(simulationGoal([below], 3_333).first).toEqual({
    status: "not-reached-by-end",
  });
  expect(simulationGoal([below, tie], 3_333).first).toEqual({
    status: "reached",
    at: tie.at,
    phase: "observation",
    earlierUncertain: false,
  });
});
