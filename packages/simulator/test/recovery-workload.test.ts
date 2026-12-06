import { expect, test } from "vitest";
import { createRecoveryWorkload } from "../src/recovery-workload.ts";

const dayMs = 86_400_000;
const midnight = Date.parse("2027-01-02T00:00:00.000Z");

test("uses UTC midnight and the earliest tied day regardless of record order", () => {
  const workload = createRecoveryWorkload(
    midnight - 1,
    midnight + dayMs,
    undefined,
  );
  workload.addAccount();
  workload.record(midnight, "firstNeeds");
  workload.record(midnight, "firstContacts");
  workload.record(midnight, "attempts");
  workload.record(midnight, "failedAttempts");
  workload.record(midnight + dayMs - 1, "unresolvedAtHorizon");
  workload.addAccount();
  workload.record(midnight - 1, "firstNeeds");
  workload.record(midnight - 1, "firstContacts");
  workload.record(midnight - 1, "attempts");
  workload.record(midnight - 1, "completed");
  workload.addAccount();
  workload.record(midnight, "firstNeeds");
  workload.record(midnight, "directRestored");

  const result = workload.finish();
  expect(result.capacity).toBeUndefined();
  expect(result.accountsWithRecoveryModel).toBe(3);
  expect(result.totals).toEqual({
    firstNeeds: 3,
    firstContacts: 2,
    repeatContacts: 0,
    attempts: 2,
    failedAttempts: 1,
    completed: 1,
    directRestored: 1,
    unresolvedAtHorizon: 1,
  });
  expect(result.days).toEqual([
    {
      day: "2027-01-01",
      observedMs: 1,
      firstNeeds: 1,
      firstContacts: 1,
      repeatContacts: 0,
      attempts: 1,
      failedAttempts: 0,
      completed: 1,
      directRestored: 0,
      unresolvedAtHorizon: 0,
    },
    {
      day: "2027-01-02",
      observedMs: dayMs,
      firstNeeds: 2,
      firstContacts: 1,
      repeatContacts: 0,
      attempts: 1,
      failedAttempts: 1,
      completed: 0,
      directRestored: 1,
      unresolvedAtHorizon: 1,
    },
  ]);
  expect(result.peaks).toEqual({
    firstContacts: { day: "2027-01-01", count: 1 },
    attempts: { day: "2027-01-01", count: 1 },
  });
});

test("serves backlog only on full UTC days and excludes repeat contacts from arrivals", () => {
  const workload = createRecoveryWorkload(
    midnight - 1,
    midnight + 2 * dayMs + 1,
    {
      kind: "dailyBacklog",
      unit: "recoveryCase",
      initialBacklog: 2,
      casesPerDay: 2,
    },
  );
  workload.record(midnight - 1, "firstContacts");
  workload.record(midnight, "repeatContacts");
  workload.record(midnight + 2 * dayMs, "firstContacts");

  const result = workload.finish();
  expect(result.days[1]?.repeatContacts).toBe(1);
  expect(result.peaks.attempts).toBeNull();
  expect(result.capacity?.days).toEqual([
    {
      day: "2027-01-01",
      observedMs: 1,
      coverage: "partial-utc-day",
      starting: 2,
      arrivals: 1,
      capacity: 0,
      served: 0,
      carryover: 3,
    },
    {
      day: "2027-01-02",
      observedMs: dayMs,
      coverage: "complete-utc-day",
      starting: 3,
      arrivals: 0,
      capacity: 2,
      served: 2,
      carryover: 1,
    },
    {
      day: "2027-01-03",
      observedMs: dayMs,
      coverage: "complete-utc-day",
      starting: 1,
      arrivals: 0,
      capacity: 2,
      served: 1,
      carryover: 0,
    },
    {
      day: "2027-01-04",
      observedMs: 1,
      coverage: "partial-utc-day",
      starting: 0,
      arrivals: 1,
      capacity: 0,
      served: 0,
      carryover: 1,
    },
  ]);
});
