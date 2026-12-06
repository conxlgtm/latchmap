import type { ScenarioDocument } from "@latchmap/adapters/contracts";
import type {
  RecoveryCapacityDay,
  RecoveryMetric,
  RecoveryPeak,
  RecoveryWorkload,
} from "./public-result.ts";

const dayMs = 86_400_000;

function zeroCounts(): Record<RecoveryMetric, number> {
  return {
    firstNeeds: 0,
    firstContacts: 0,
    repeatContacts: 0,
    attempts: 0,
    failedAttempts: 0,
    completed: 0,
    directRestored: 0,
    unresolvedAtHorizon: 0,
  };
}

function compareCapacity(
  days: RecoveryWorkload["days"],
  capacity: NonNullable<ScenarioDocument["capacity"]>,
): NonNullable<RecoveryWorkload["capacity"]> {
  let starting = capacity.initialBacklog;
  return {
    ...capacity,
    days: days.map(
      ({ day, observedMs, firstContacts }): RecoveryCapacityDay => {
        const complete = observedMs === dayMs;
        const available = complete ? capacity.casesPerDay : 0;
        const served = Math.min(starting + firstContacts, available);
        const carryover = starting + firstContacts - served;
        const row: RecoveryCapacityDay = {
          day,
          observedMs,
          coverage: complete ? "complete-utc-day" : "partial-utc-day",
          starting,
          arrivals: firstContacts,
          capacity: available,
          served,
          carryover,
        };
        starting = carryover;
        return row;
      },
    ),
  };
}

export function createRecoveryWorkload(
  startMs: number,
  endExclusiveMs: number,
  capacity: ScenarioDocument["capacity"],
) {
  const firstDay = Math.floor(startMs / dayMs);
  const days = Array.from(
    { length: Math.ceil(endExclusiveMs / dayMs) - firstDay },
    (_, index) => {
      const midnight = (firstDay + index) * dayMs;
      return {
        day: new Date(midnight).toISOString().slice(0, 10),
        observedMs:
          Math.min(endExclusiveMs, midnight + dayMs) -
          Math.max(startMs, midnight),
        ...zeroCounts(),
      };
    },
  );
  const totals = zeroCounts();
  let accountsWithRecoveryModel = 0;

  return {
    addAccount(): void {
      accountsWithRecoveryModel++;
    },
    record(atMs: number, metric: RecoveryMetric): void {
      const day = days[Math.floor(atMs / dayMs) - firstDay];
      if (!day || atMs < startMs || atMs >= endExclusiveMs) {
        throw new RangeError(
          "Recovery metric is outside the observation window.",
        );
      }
      day[metric]++;
      totals[metric]++;
    },
    finish(): RecoveryWorkload {
      let peakContacts: RecoveryPeak | null = null;
      let peakAttempts: RecoveryPeak | null = null;
      for (const { day, firstContacts, attempts } of days) {
        if (firstContacts > (peakContacts?.count ?? 0)) {
          peakContacts = { day, count: firstContacts };
        }
        if (attempts > (peakAttempts?.count ?? 0)) {
          peakAttempts = { day, count: attempts };
        }
      }
      return {
        basis: "modeled",
        accountsWithRecoveryModel,
        totals,
        days,
        peaks: { firstContacts: peakContacts, attempts: peakAttempts },
        ...(capacity === undefined
          ? {}
          : { capacity: compareCapacity(days, capacity) }),
      };
    },
  };
}
