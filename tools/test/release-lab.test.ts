import assert from "node:assert/strict";
import { expect, test } from "vitest";
import { checkReleaseLabOutput, releaseLabPlan } from "../release-lab.ts";

test("a passing trace without the strict write fence cannot pass the release lab", () => {
  const privacy = releaseLabPlan("lab-full-1").find(
    ({ id }) => id === "privacy",
  );
  assert(privacy);
  expect(() =>
    checkReleaseLabOutput(
      privacy,
      JSON.stringify({
        labPrivacy: "passed",
        writeBoundary: "not-run",
        removed: true,
      }),
    ),
  ).toThrow("Missing successful lab observation: privacy");
});

test("malformed lab output does not put captured text in a release diagnostic", () => {
  const privacy = releaseLabPlan("lab-full-1").find(
    ({ id }) => id === "privacy",
  );
  assert(privacy);
  expect(() =>
    checkReleaseLabOutput(privacy, '{"labPrivacy":synthetic-private-canary}'),
  ).toThrow(/^Invalid lab observation: privacy$/u);
});

test("the durable suite needs one lost acknowledgment, a backend stop and all race results", () => {
  const step = releaseLabPlan("lab-full-1").find(
    ({ id }) => id === "fault-races",
  );
  assert(step);
  const lost = { case: "claim-ack-loss", expiredClaims: 1, replayDenials: 2 };
  const other = [
    { case: "save-backend-termination", backendStopConfirmed: true },
    {
      registrationTrials: 50,
      registrationDenials: 50,
      duplicateEffects: 0,
      exactProofLogins: 52,
      startConflicts: 2,
    },
    { case: "incident:registration:incident-first" },
    { case: "incident:registration:finish-first" },
    { case: "incident:proof:incident-first" },
    { case: "incident:proof:finish-first" },
  ];
  const output = (rows: readonly object[]) =>
    rows.map((row) => JSON.stringify(row)).join("\n");
  expect(() => checkReleaseLabOutput(step, output(other))).toThrow();
  expect(() =>
    checkReleaseLabOutput(step, output([lost, lost, ...other])),
  ).toThrow();
  checkReleaseLabOutput(step, output([lost, ...other]));
});
