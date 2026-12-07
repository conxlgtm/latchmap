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
