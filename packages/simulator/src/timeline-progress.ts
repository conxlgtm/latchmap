import type {
  SimulationGoal,
  SimulationGoalOutcome,
  SimulationProgressCounts,
  SimulationPromptWorkload,
  SimulationRate,
} from "./public-result.ts";
import type { ObservationPoint } from "./virtual-clock.ts";

const dayMs = 86_400_000;
const peakMetrics = [
  "returningAccounts",
  "promptedAccounts",
  "offers",
] as const;

type ProgressEvent = keyof SimulationProgressCounts;
type WorkloadPeaks = SimulationPromptWorkload["peaks"];

function zeroProgress(): Record<ProgressEvent, number> {
  return {
    returns: 0,
    offers: 0,
    consented: 0,
    created: 0,
    persisted: 0,
    proved: 0,
    retired: 0,
    censored: 0,
  };
}

export function createProgressTimeline(
  points: readonly ObservationPoint[],
  startMs: number,
  endExclusiveMs: number,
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
        returnEvents: 0,
        returningAccounts: 0,
        offers: 0,
        promptedAccounts: 0,
      };
    },
  );
  const deltas = Array.from<Record<ProgressEvent, number> | undefined>({
    length: points.length,
  });
  let lastReturnDay = -1;
  let lastOfferDay = -1;

  return {
    startAccount(): void {
      lastReturnDay = -1;
      lastOfferDay = -1;
    },
    record(viewIndex: number, atMs: number, event: ProgressEvent): void {
      // Use the next point in event order, not the timestamp alone.
      if (
        viewIndex < 0 ||
        viewIndex >= deltas.length ||
        atMs < startMs ||
        atMs >= endExclusiveMs
      )
        throw new RangeError(
          "Progress event is outside the observation window.",
        );
      const delta = (deltas[viewIndex] ??= zeroProgress());
      delta[event]++;
      if (event !== "returns" && event !== "offers") return;
      const index = Math.floor(atMs / dayMs) - firstDay;
      const day = days[index];
      if (!day) throw new RangeError("Missing UTC prompt bin.");
      if (event === "returns") {
        day.returnEvents++;
        if (lastReturnDay !== index) {
          day.returningAccounts++;
          lastReturnDay = index;
        }
      } else {
        day.offers++;
        if (lastOfferDay !== index) {
          day.promptedAccounts++;
          lastOfferDay = index;
        }
      }
    },
    finish(): {
      byView: readonly SimulationProgressCounts[];
      activity: SimulationPromptWorkload;
    } {
      const total = zeroProgress();
      const byView = deltas.map((delta) => {
        if (delta) {
          total.returns += delta.returns;
          total.offers += delta.offers;
          total.consented += delta.consented;
          total.created += delta.created;
          total.persisted += delta.persisted;
          total.proved += delta.proved;
          total.retired += delta.retired;
          total.censored += delta.censored;
        }
        return { ...total };
      });
      const peaks: {
        -readonly [Metric in keyof WorkloadPeaks]: WorkloadPeaks[Metric];
      } = { returningAccounts: null, promptedAccounts: null, offers: null };
      for (const row of days) {
        for (const metric of peakMetrics) {
          const count = row[metric];
          if (count > (peaks[metric]?.count ?? 0)) {
            peaks[metric] = { day: row.day, count };
          }
        }
      }
      return { byView, activity: { days, peaks } };
    },
  };
}

type GoalSample = {
  readonly at: string;
  readonly phase: ObservationPoint["phase"];
  readonly targetCoverage: SimulationRate;
};

type GoalPoint = "met" | "not-met" | "unknown";

function goalPoint(
  { numerator, denominator, unknownOutcomes }: SimulationRate,
  basisPoints: bigint,
): GoalPoint {
  if (denominator === 0) return "unknown";
  const threshold = BigInt(denominator) * basisPoints;
  const confirmed = BigInt(numerator) * 10_000n;
  if (confirmed >= threshold) return "met";
  return confirmed + BigInt(unknownOutcomes) * 10_000n < threshold
    ? "not-met"
    : "unknown";
}

function reached(
  { at, phase }: GoalSample,
  earlierUncertain: boolean,
): SimulationGoalOutcome {
  return { status: "reached", at, phase, earlierUncertain };
}

export function simulationGoal(
  samples: Iterable<GoalSample>,
  basisPoints: number,
): SimulationGoal {
  const threshold = BigInt(basisPoints);
  let first: GoalSample | undefined;
  let sustained: GoalSample | undefined;
  let unknownBeforeFirst = false;
  let unknownSinceFailure = false;
  let end: GoalPoint = "not-met";
  for (const sample of samples) {
    end = goalPoint(sample.targetCoverage, threshold);
    if (end === "met") {
      first ??= sample;
      sustained ??= sample;
    } else {
      sustained = undefined;
      if (end === "not-met") unknownSinceFailure = false;
      else {
        unknownSinceFailure = true;
        if (first === undefined) unknownBeforeFirst = true;
      }
    }
  }
  return {
    metric: "targetCoverage",
    basisPoints,
    basis: "observed-points",
    first: first
      ? reached(first, unknownBeforeFirst)
      : { status: unknownBeforeFirst ? "unknown" : "not-reached-by-end" },
    sustained: sustained
      ? reached(sustained, unknownSinceFailure)
      : { status: end === "unknown" ? "unknown" : "not-reached-by-end" },
  };
}
