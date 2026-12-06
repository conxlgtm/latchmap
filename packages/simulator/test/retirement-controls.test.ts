import { expect, test } from "vitest";
import {
  independentPrefix,
  mathematicalExpectation,
  retirementControls,
  retirementInput,
} from "../../../examples/retirement-controls.ts";
import { simulate } from "../src/simulate.ts";

const anchor = new URL(
  "../../../examples/retirement-control-emergency-anchor.json",
  import.meta.url,
);

const planned64 = { T: 39, O: 11, R: 0, N: 14, U: 0 };
const emergency64 = { T: 0, O: 29, R: 0, N: 35, U: 0 };

test("the million-account expectation uses exact counts and a simultaneous bound", () => {
  const math = mathematicalExpectation();
  expect(math.stages).toEqual({
    returns: 850_000,
    compatibleReturners: 637_500,
  });
  expect(math.planned).toEqual({
    T: 605_625,
    O: 236_625,
    R: 0,
    N: 157_750,
    U: 0,
  });
  expect(math.emergency).toEqual({ T: 0, O: 600_000, R: 0, N: 400_000, U: 0 });
  expect(math.plannedSimultaneousBound.epsilon).toBeCloseTo(0.0027934987, 10);

  // These are the published million-draw counts, not an engine run.
  const published = { T: 605_147, O: 236_672, N: 158_181 };
  for (const bucket of ["T", "O", "N"] as const) {
    const difference = Math.abs(published[bucket] - math.planned[bucket]);
    expect(difference / math.accounts).toBeLessThanOrEqual(
      math.plannedSimultaneousBound.epsilon,
    );
  }
});

test("the paired scenarios match the independent SHA-256 prefix and the fixed groups", () => {
  const reference = independentPrefix(64);
  expect(reference).toEqual({
    stages: { returns: 52, compatibleReturners: 42 },
    alternatives: 29,
    planned: planned64,
    emergency: emergency64,
  });

  const { exactConstructedCounts: fixed, sampledCounts: sample } =
    retirementControls(anchor);
  expect(fixed.planned.buckets).toEqual({ T: 5, O: 3, R: 0, N: 2, U: 0 });
  expect(fixed.emergency.buckets).toEqual({ T: 0, O: 5, R: 0, N: 5, U: 0 });
  expect(fixed.planned.counts).toMatchObject({
    returns: 8,
    offers: 6,
    consented: 6,
    created: 5,
    persisted: 5,
    proved: 5,
    retired: 0,
  });
  expect(fixed.emergency.counts).toMatchObject({
    returns: 8,
    offers: 0,
    created: 0,
  });
  expect(sample.planned.buckets).toEqual(reference.planned);
  expect(sample.emergency.buckets).toEqual(reference.emergency);
  expect(sample.planned.alternatives).toBe(reference.alternatives);
  expect(sample.emergency.alternatives).toBe(reference.alternatives);
  expect(sample.planned.counts).toMatchObject({
    returns: reference.stages.returns,
    offers: reference.stages.compatibleReturners,
    created: reference.planned.T,
    persisted: reference.planned.T,
    proved: reference.planned.T,
    retired: 0,
  });
  expect(sample.emergency.counts).toMatchObject({
    returns: reference.stages.returns,
    offers: 0,
    created: 0,
    persisted: 0,
    proved: 0,
  });
});

test("pending targets do not qualify before proof and planned refusal starts at cutoff", () => {
  const input = retirementInput("es256-retirement.yaml");
  const result = simulate(input);
  const views = result.replicates[0]?.views;
  const returnedAt = "2027-01-15T12:00:00.000Z";
  const cutoff = "2027-02-01T00:00:00.000Z";
  expect(views?.find(({ at }) => at === returnedAt)).toMatchObject({
    pendingProof: 39,
    buckets: { T: 0, O: 64, R: 0, N: 0, U: 0 },
  });
  expect(
    views?.find(({ at, phase }) => at === cutoff && phase === "before-boundary")
      ?.buckets,
  ).toEqual({ T: 39, O: 25, R: 0, N: 0, U: 0 });
  expect(
    views?.find(({ at, phase }) => at === cutoff && phase === "after-boundary")
      ?.buckets,
  ).toEqual(planned64);
  expect(simulate(input)).toEqual(result);
});

test("the emergency scenario alone does not establish trusted history", () => {
  const unverified = simulate(retirementInput("emergency.yaml"));
  const verified = simulate(retirementInput("emergency.yaml", anchor));
  expect(unverified.policy.continuity).toBe("unverified");
  expect(unverified.replicates[0]?.views.at(-1)?.buckets).toEqual({
    T: 0,
    O: 0,
    R: 0,
    N: 35,
    U: 29,
  });
  expect(verified.replicates[0]?.views.at(-1)?.buckets).toEqual(emergency64);
});
