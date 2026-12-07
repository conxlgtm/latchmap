import assert from "node:assert/strict";
import { expect, test } from "vitest";
import {
  checkReleaseLabOutput,
  isDurableRaceEvidence,
  releaseLabPlan,
} from "../release-lab.ts";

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

const registration = {
  distinctFreshAccounts: 50,
  overlappingPairs: 50,
  registrationDenials: 50,
  duplicateEffects: 0,
  losingCredentialLoginDenials: 50,
  exactProofLogins: 52,
  startConflicts: 2,
};
const incident = (name: string, finishReason: string) => ({
  case: name,
  finishReason,
  staleSessionDenials: 2,
  freshLoginDenials: 2,
  staleFinishDenials: 1,
  independentLogins: 1,
});
const registrationIncident = "incident:registration:incident-first";
const incidents = [
  incident(registrationIncident, "denied"),
  incident("incident:registration:finish-first", "pending_proof"),
  incident("incident:proof:incident-first", "denied"),
  incident("incident:proof:finish-first", "proved"),
];
const lost = { case: "claim-ack-loss", expiredClaims: 1, replayDenials: 2 };
const backend = {
  case: "save-backend-termination",
  backendStopConfirmed: true,
};

function checkRaceRows(rows: readonly object[]) {
  const step = releaseLabPlan("lab-full-1").find(
    ({ id }) => id === "fault-races",
  );
  assert(step);
  return checkReleaseLabOutput(
    step,
    rows.map((row) => JSON.stringify(row)).join("\n"),
  );
}

const registrationRow = {
  case: "registration-races",
  registrationTrials: 50,
  ...registration,
};

test("the durable suite needs one lost acknowledgment, a backend stop and all race results", () => {
  const rows = [registrationRow, ...incidents];
  expect(() => checkRaceRows([backend, ...rows])).toThrow();
  expect(() => checkRaceRows([lost, ...rows])).toThrow();
  expect(() => checkRaceRows([lost, lost, backend, ...rows])).toThrow();
  expect(checkRaceRows([lost, backend, ...rows]).durableRaces).toEqual({
    registration,
    incidents,
  });
});

test.each([
  { distinctFreshAccounts: 49 },
  { overlappingPairs: 49 },
  { duplicateEffects: 1 },
  { registrationDenials: 49 },
])("rejects incorrect race totals: %j", (change) => {
  expect(() =>
    checkRaceRows([
      lost,
      backend,
      { ...registrationRow, ...change },
      ...incidents,
    ]),
  ).toThrow("Missing successful lab observation: fault-races");
  expect(
    isDurableRaceEvidence({
      registration: { ...registration, ...change },
      incidents,
    }),
  ).toBe(false);
});

test.each([
  { case: "incident:registration:finish-first" },
  { finishReason: "pending_proof" },
  { staleSessionDenials: 1 },
  { freshLoginDenials: 1 },
  { staleFinishDenials: 0 },
  { independentLogins: 0 },
])("rejects incorrect incident results: %j", (change) => {
  const incorrect = [
    { ...incident(registrationIncident, "denied"), ...change },
    ...incidents.slice(1),
  ];
  expect(() =>
    checkRaceRows([lost, backend, registrationRow, ...incorrect]),
  ).toThrow("Missing successful lab observation: fault-races");
  expect(isDurableRaceEvidence({ registration, incidents: incorrect })).toBe(
    false,
  );
});

test("rejects missing and duplicate race rows", () => {
  expect(() =>
    checkRaceRows([
      lost,
      backend,
      registrationRow,
      registrationRow,
      ...incidents,
    ]),
  ).toThrow("Missing successful lab observation: fault-races");
  const missing = incidents.slice(1);
  expect(isDurableRaceEvidence({ registration, incidents: missing })).toBe(
    false,
  );
  expect(
    isDurableRaceEvidence({
      registration,
      incidents: [...incidents, ...missing],
    }),
  ).toBe(false);
});
