import { decodeDocument } from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import scenarioSample from "../../../examples/scenario-small.json" with { type: "json" };
import { prepareRollout } from "../src/rollout.ts";

const start = "2027-01-01T00:00:00.000Z";
const keepAt = "2027-01-04T00:00:00.000Z";
const reviewedAt = "2027-01-07T00:00:00.000Z";
const pauseAt = "2027-01-10T00:00:00.000Z";
const counterfactualAt = "2027-01-13T00:00:00.000Z";
const finalHoldAt = "2027-01-16T00:00:00.000Z";

function draft(action: string, at: string, stratum = "baseline") {
  return { action, at, stratum };
}

test("keeps the cumulative rate through each hold and changes it only as authored", () => {
  const reviewed = { kind: "reviewed-schedule", review: "review-a" };
  const counterfactual = { kind: "counterfactual" };
  const scenario = decodeDocument(
    Buffer.from(
      JSON.stringify({
        ...scenarioSample,
        strategy: { kind: "phased", campaign: "demo" },
        rollout: [
          { ...draft("expand", start, "dormant"), basisPoints: 10000 },
          {
            ...draft("expand", "2027-01-01T00:00:00Z"),
            basisPoints: 2500,
          },
          { ...draft("hold", keepAt), pausePrompts: false },
          {
            ...draft("resume", reviewedAt),
            basisPoints: 5000,
            continuation: reviewed,
          },
          { ...draft("hold", pauseAt), pausePrompts: true },
          {
            ...draft("resume", counterfactualAt),
            basisPoints: 5000,
            continuation: counterfactual,
          },
          { ...draft("hold", finalHoldAt), pausePrompts: true },
        ],
      }),
    ),
  );
  if (scenario.kind !== "scenario") throw new Error("Invalid scenario fixture");
  const schedule = prepareRollout(scenario);
  const expected = [
    { ...draft("expand", start), basisPoints: 2500, pausePrompts: false },
    {
      ...draft("expand", start, "dormant"),
      basisPoints: 10000,
      pausePrompts: false,
    },
    { ...draft("hold", keepAt), basisPoints: 2500, pausePrompts: false },
    {
      ...draft("resume", reviewedAt),
      basisPoints: 5000,
      pausePrompts: false,
      continuation: reviewed,
    },
    { ...draft("hold", pauseAt), basisPoints: 5000, pausePrompts: true },
    {
      ...draft("resume", counterfactualAt),
      basisPoints: 5000,
      pausePrompts: false,
      continuation: counterfactual,
    },
    { ...draft("hold", finalHoldAt), basisPoints: 5000, pausePrompts: true },
  ].map((wave) => ({ ...wave, atMs: Date.parse(wave.at) }));
  expect(schedule.waves).toEqual(expected);
  for (const wave of expected)
    expect(schedule.at(wave.stratum, wave.atMs)).toEqual(wave);
  expect(schedule.at("baseline", Date.parse(start) - 1)).toBeUndefined();
  expect(schedule.at("unknown", Date.parse(start))).toBeUndefined();
  expect(schedule.at("baseline", Date.parse(reviewedAt) - 1)).toMatchObject({
    action: "hold",
    basisPoints: 2500,
    pausePrompts: false,
  });
  expect(
    schedule.at("baseline", Date.parse(counterfactualAt) - 1),
  ).toMatchObject({ action: "hold", basisPoints: 5000, pausePrompts: true });
  expect(
    schedule.at("baseline", Date.parse(scenario.endExclusive) - 1),
  ).toMatchObject({ at: finalHoldAt, basisPoints: 5000, pausePrompts: true });
});
