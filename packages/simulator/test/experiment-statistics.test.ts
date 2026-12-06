import { expect, test } from "vitest";
import {
  acrossAssumptions,
  summarizeArm,
  summarizePairs,
} from "../src/experiment-statistics.ts";
import type {
  ExperimentPair,
  ExperimentRun,
  SimulationGoalOutcome,
} from "../src/public-result.ts";

const start = "2027-01-01T00:00:00.000Z";
const scenarioDigest = "scenario-digest";
const missing: ExperimentRun = {
  status: "missing",
  scenarioDigest,
  reason: "event-limit",
};

function complete(
  target: number,
  first: SimulationGoalOutcome = { status: "not-reached-by-end" },
): ExperimentRun {
  return {
    status: "complete",
    scenarioDigest,
    at: "2027-01-02T00:00:00.000Z",
    buckets: { T: target, O: 100 - target, R: 0, N: 0, U: 0 },
    goal: {
      metric: "targetCoverage",
      basisPoints: 8000,
      basis: "observed-points",
      first,
      sustained: { status: "not-reached-by-end" },
    },
    counts: {
      returns: 0,
      offers: 0,
      consented: 0,
      created: 0,
      persisted: 0,
      proved: 0,
      retired: 0,
      censored: 0,
    },
    faults: {
      enrollmentRefusals: 0,
      abandonedPrompts: 0,
      localSourceLosses: 0,
      registrationCommitFailures: 0,
      creationFailures: 0,
      proofFailures: 0,
      uncommittedDeviceCreations: 0,
      visibilityWaits: 0,
      secondaryDeviceUnavailable: 0,
      stageOutages: {},
    },
  };
}

function confirmedAt(elapsedMs: number): SimulationGoalOutcome {
  return {
    status: "reached",
    at: new Date(Date.parse(start) + elapsedMs).toISOString(),
    phase: "observation",
    earlierUncertain: true,
  };
}

test("reports nearest ranks only at 20 valid observations", () => {
  const runs = Array.from({ length: 20 }, (_, index) => {
    const target = 20 - index;
    return complete(target, confirmedAt(target * 1000));
  });
  const short = summarizeArm([...runs.slice(1), missing], start);
  expect(short.buckets.T).toEqual({
    min: 1,
    max: 19,
    sum: 190,
    p05: null,
    median: null,
    p95: null,
  });
  expect(short.goal.firstConfirmationMs?.median).toBeNull();

  const full = summarizeArm(runs, start);
  expect(full.buckets.T).toEqual({
    min: 1,
    max: 20,
    sum: 210,
    p05: 1,
    median: 10,
    p95: 19,
  });
  expect(full.goal.firstConfirmationMs).toEqual({
    min: 1000,
    max: 20000,
    sum: 210000,
    p05: 1000,
    median: 10000,
    p95: 19000,
  });
});

test("keeps censored, unknown, and missing runs distinct from confirmed reaches", () => {
  const summary = summarizeArm(
    [
      complete(9, confirmedAt(1234)),
      complete(8),
      complete(7, { status: "unknown" }),
      missing,
    ],
    start,
  );

  expect(summary).toMatchObject({ requested: 4, completed: 3, missing: 1 });
  expect(summary.goal).toEqual({
    reached: 1,
    censored: 1,
    unknown: 1,
    missing: 1,
    firstConfirmationMs: {
      min: 1234,
      max: 1234,
      sum: 1234,
      p05: null,
      median: null,
      p95: null,
    },
  });
  expect(summary.buckets.T?.min).toBe(7);
  const absent = summarizeArm([missing], start);
  expect(absent.buckets).toEqual({
    T: null,
    O: null,
    R: null,
    N: null,
    U: null,
  });
  expect(absent.goal.firstConfirmationMs).toBeNull();
});

test("retains negative differences and excludes missing pairs", () => {
  const pairs: ExperimentPair[] = [-7, -2].map((delta) => ({
    status: "paired",
    buckets: { T: delta, O: -delta, R: 0, N: 0, U: 0 },
  }));
  pairs.push({ status: "missing" });

  expect(summarizePairs(pairs)).toMatchObject({
    requested: 3,
    paired: 2,
    missing: 1,
    buckets: { T: { min: -7, max: -2, sum: -9, median: null } },
  });
  expect(summarizePairs([{ status: "missing" }]).buckets.T).toBeNull();
});

test("compares exact setting means and excludes incomplete settings", () => {
  const summary = acrossAssumptions([
    {
      id: "middle",
      summary: summarizeArm(
        [complete(1), complete(2), complete(1), complete(1), complete(2)],
        start,
      ),
    },
    { id: "missing", summary: summarizeArm([missing], start) },
    { id: "high", summary: summarizeArm([complete(1), complete(2)], start) },
    {
      id: "partial",
      summary: summarizeArm([complete(99), missing], start),
    },
    {
      id: "low",
      summary: summarizeArm([complete(1), complete(1), complete(2)], start),
    },
  ]);

  expect(summary.includedSettings).toEqual(["middle", "high", "low"]);
  expect(summary.excludedSettings).toEqual([
    { setting: "missing", reason: "missing" },
    { setting: "partial", reason: "incomplete" },
  ]);
  expect(summary.buckets.T).toEqual({
    min: { setting: "low", sum: 4, runs: 3 },
    max: { setting: "high", sum: 3, runs: 2 },
  });
  expect(summary.buckets.O).toEqual({
    min: { setting: "high", sum: 197, runs: 2 },
    max: { setting: "low", sum: 296, runs: 3 },
  });
  expect(
    acrossAssumptions([
      { id: "partial", summary: summarizeArm([complete(1), missing], start) },
    ]).buckets.T,
  ).toBeNull();
});
