import type { Bucket } from "@latchmap/auditor/public-result";
import type {
  ExperimentAcrossSummary,
  ExperimentArmSummary,
  ExperimentDistribution,
  ExperimentMeanEndpoint,
  ExperimentPair,
  ExperimentPairSummary,
  ExperimentRun,
} from "./public-result.ts";

const minimumRankedObservations = 20;

function mapBuckets<T>(get: (bucket: Bucket) => T): Record<Bucket, T> {
  return { T: get("T"), O: get("O"), R: get("R"), N: get("N"), U: get("U") };
}

function summarizeValues<T>(
  items: readonly T[],
  values: number[] | undefined,
  read: (item: T) => number | undefined,
): ExperimentDistribution | null {
  if (values) values.length = 0;
  let count = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const item of items) {
    const value = read(item);
    if (value === undefined) continue;
    count++;
    sum += value;
    min = Math.min(min, value);
    max = Math.max(max, value);
    values?.push(value);
  }
  if (count === 0) return null;
  if (!values || count < minimumRankedObservations) {
    return { min, max, sum, p05: null, median: null, p95: null };
  }
  values.sort((a, b) => a - b);
  // Each positive percentile has a rank from 1 to count.
  const rank = (percent: number) =>
    values[Math.ceil((percent * count) / 100) - 1] as number;
  return { min, max, sum, p05: rank(5), median: rank(50), p95: rank(95) };
}

export function summarizeArm(
  runs: readonly ExperimentRun[],
  start: string,
): ExperimentArmSummary {
  let reached = 0;
  let censored = 0;
  let unknown = 0;
  for (const run of runs) {
    if (run.status !== "complete") continue;
    switch (run.goal.first.status) {
      case "reached":
        reached++;
        break;
      case "not-reached-by-end":
        censored++;
        break;
      case "unknown":
        unknown++;
        break;
    }
  }
  const completed = reached + censored + unknown;
  const missing = runs.length - completed;
  const values = completed >= minimumRankedObservations ? [] : undefined;
  const buckets = mapBuckets((bucket) =>
    summarizeValues(runs, values, (run) =>
      run.status === "complete" ? run.buckets[bucket] : undefined,
    ),
  );
  const startMs = Date.parse(start);
  return {
    requested: runs.length,
    completed,
    missing,
    buckets,
    goal: {
      reached,
      censored,
      unknown,
      missing,
      firstConfirmationMs: summarizeValues(
        runs,
        reached >= minimumRankedObservations ? values : undefined,
        (run) =>
          run.status === "complete" && run.goal.first.status === "reached"
            ? Date.parse(run.goal.first.at) - startMs
            : undefined,
      ),
    },
  };
}

export function summarizePairs(
  pairs: readonly ExperimentPair[],
): ExperimentPairSummary {
  let paired = 0;
  for (const pair of pairs) {
    if (pair.status === "paired") paired++;
  }
  const values = paired >= minimumRankedObservations ? [] : undefined;
  return {
    requested: pairs.length,
    paired,
    missing: pairs.length - paired,
    buckets: mapBuckets((bucket) =>
      summarizeValues(pairs, values, (pair) =>
        pair.status === "paired" ? pair.buckets[bucket] : undefined,
      ),
    ),
  };
}

interface SettingSummary {
  readonly id: string;
  readonly summary: ExperimentArmSummary;
}

export function acrossAssumptions(
  settings: readonly SettingSummary[],
): ExperimentAcrossSummary {
  const includedSettings: string[] = [];
  const excludedSettings: ExperimentAcrossSummary["excludedSettings"][number][] =
    [];
  for (const { id, summary } of settings) {
    if (summary.completed === 0) {
      excludedSettings.push({ setting: id, reason: "missing" });
    } else if (summary.missing > 0) {
      excludedSettings.push({ setting: id, reason: "incomplete" });
    } else {
      includedSettings.push(id);
    }
  }
  return {
    includedSettings,
    excludedSettings,
    buckets: mapBuckets((bucket) => {
      let min: ExperimentMeanEndpoint | undefined;
      let max: ExperimentMeanEndpoint | undefined;
      for (const { id, summary } of settings) {
        const distribution = summary.buckets[bucket];
        if (summary.missing > 0 || distribution === null) continue;
        const { sum } = distribution;
        const runs = summary.completed;
        if (!min || !max) {
          min = max = { setting: id, sum, runs };
          continue;
        }
        // The run and account bounds keep both products exact.
        if (sum * min.runs < min.sum * runs) min = { setting: id, sum, runs };
        if (sum * max.runs > max.sum * runs) max = { setting: id, sum, runs };
      }
      return min && max ? { min, max } : null;
    }),
  };
}
