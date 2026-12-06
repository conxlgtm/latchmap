import type { ScenarioDocument } from "@latchmap/adapters/contracts";
import { policyInstant } from "@latchmap/core/policy-history";
import type { SimulationFaults, SimulationStage } from "./public-result.ts";

type Interval = { readonly start: number; readonly end: number };
export type OutageWindows = ReadonlyMap<SimulationStage, readonly Interval[]>;

export type FaultCounts = {
  -readonly [
    Key in Exclude<
      keyof SimulationFaults,
      "stageOutages" | "uncommittedDeviceCreations"
    >
  ]: number;
} & { readonly stageOutages: Partial<Record<SimulationStage, number>> };

export function newFaultCounts(): FaultCounts {
  return {
    enrollmentRefusals: 0,
    abandonedPrompts: 0,
    localSourceLosses: 0,
    registrationCommitFailures: 0,
    creationFailures: 0,
    proofFailures: 0,
    visibilityWaits: 0,
    secondaryDeviceUnavailable: 0,
    stageOutages: {},
  };
}

const enrollment = [
  "offer",
  "consent",
  "create",
  "commit",
  "proof",
  "retirement",
] as const;
const recovery = ["recovery-contact", "recovery-complete"] as const;

export function prepareOutages(
  outages: ScenarioDocument["outages"],
): ReadonlyMap<string, OutageWindows> {
  const result = new Map<string, Map<SimulationStage, Interval[]>>();
  for (const outage of outages) {
    const stages =
      outage.affected === "enrollment"
        ? enrollment
        : outage.affected === "recovery"
          ? recovery
          : [outage.affected];
    const interval = {
      start: policyInstant(outage.start),
      end: policyInstant(outage.endExclusive),
    };
    for (const id of outage.strata) {
      let profile = result.get(id);
      if (!profile)
        result.set(id, (profile = new Map<SimulationStage, Interval[]>()));
      for (const stage of stages) {
        const list = profile.get(stage);
        if (list) list.push(interval);
        else profile.set(stage, [interval]);
      }
    }
  }
  for (const profile of result.values()) {
    for (const intervals of profile.values()) {
      intervals.sort(
        (left, right) => left.start - right.start || left.end - right.end,
      );
      let retained = 0;
      for (const next of intervals) {
        const prior = intervals[retained - 1];
        if (prior && next.start <= prior.end) {
          if (next.end > prior.end)
            intervals[retained - 1] = { start: prior.start, end: next.end };
        } else intervals[retained++] = next;
      }
      intervals.length = retained;
    }
  }
  return result;
}

export function duringOutage(
  windows: OutageWindows | undefined,
  stage: SimulationStage,
  atMs: number,
): boolean {
  const intervals = windows?.get(stage);
  if (!intervals) return false;
  let lower = 0;
  let upper = intervals.length;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    const interval = intervals[middle];
    if (!interval) return false;
    if (atMs < interval.start) upper = middle;
    else if (atMs >= interval.end) lower = middle + 1;
    else return true;
  }
  return false;
}
