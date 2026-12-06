import { z } from "zod";
import {
  bucketIds,
  buckets,
  invalidArithmetic,
  signedCount,
} from "./result-fields.ts";
import {
  experimentRecovery,
  progressCounts,
  simulationArmShape,
  simulationAssumptionsShape,
  simulationBasisShape,
  simulationFaults,
  simulationGoal,
  sumCounts,
} from "./result-simulation.ts";
import { scenario } from "./scenario.ts";
import { scenarioGrid } from "./scenario-grid.ts";
import { alias, count, sha256Hex, utc } from "./wire.ts";

const grid = scenarioGrid.shape;
const goals = scenario.shape.goal.shape;
const runGoal = simulationGoal.extend({ denominator: goals.denominator });
const run = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("complete"),
    scenarioDigest: sha256Hex,
    at: utc,
    buckets,
    goal: runGoal,
    counts: progressCounts,
    faults: simulationFaults,
    recoveryWorkload: experimentRecovery.optional(),
  }),
  z.strictObject({
    status: z.literal("missing"),
    scenarioDigest: sha256Hex,
    reason: z.enum(["event-limit", "time-limit"]),
  }),
]);
const bucket = z.enum(bucketIds);
const pair = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("paired"),
    buckets: z.record(bucket, signedCount),
  }),
  z.strictObject({ status: z.literal("missing") }),
]);
const distribution = z
  .strictObject({
    min: signedCount,
    max: signedCount,
    sum: signedCount,
    p05: signedCount.nullable(),
    median: signedCount.nullable(),
    p95: signedCount.nullable(),
  })
  .nullable();
const distributions = z.record(bucket, distribution);
const runCounts = z.strictObject({
  requested: count,
  completed: count,
  missing: count,
});
const summary = runCounts.extend({
  buckets: distributions,
  goal: z.strictObject({
    reached: count,
    censored: count,
    unknown: count,
    missing: count,
    firstConfirmationMs: distribution,
  }),
});
const pairSummary = z.strictObject({
  requested: count,
  paired: count,
  missing: count,
  buckets: distributions,
});
const arm = z.strictObject({
  ...simulationArmShape,
  id: alias,
  templateDigest: sha256Hex,
  assumptions: z.strictObject(simulationAssumptionsShape),
});
const seedShape = { seed: alias, control: run };
const seedResult = z.union([
  z.strictObject(seedShape),
  z.strictObject({ ...seedShape, variant: run, paired: pair }),
]);
const setting = z.strictObject({
  id: alias,
  control: arm,
  controlSummary: summary,
  perSeed: z.array(seedResult).min(1).max(128),
  variant: arm.optional(),
  variantSummary: summary.optional(),
  pairedSummary: pairSummary.optional(),
});
const endpoint = z.strictObject({
  setting: alias,
  sum: count,
  runs: count.min(1),
});
const across = z.strictObject({
  includedSettings: z.array(alias).max(32),
  excludedSettings: z
    .array(
      z.strictObject({
        setting: alias,
        reason: z.enum(["missing", "incomplete"]),
      }),
    )
    .max(32),
  buckets: z.record(
    bucket,
    z.strictObject({ min: endpoint, max: endpoint }).nullable(),
  ),
});
const experiment = z.strictObject({
  ...simulationBasisShape,
  kind: z.literal("simulation-experiment"),
  sourceClass: z.literal("synthetic"),
  calibration: z.literal("illustrative"),
  grid: alias,
  gridDigest: sha256Hex,
  snapshot: utc,
  goal: scenario.shape.goal,
  seeds: grid.seeds,
  limits: grid.limits,
  runs: runCounts,
  settings: z.array(setting).min(1).max(32),
  acrossAssumptions: z.strictObject({
    control: across,
    variant: across.optional(),
  }),
});

type Check = (path: (string | number)[], valid: boolean) => void;
type Run = z.infer<typeof run>;
type Pair = z.infer<typeof pair>;
type Summary = z.infer<typeof summary>;
type Arm = z.infer<typeof arm>;
type Distribution = z.infer<typeof distribution>;
type Endpoint = z.infer<typeof endpoint>;
type Experiment = z.infer<typeof experiment>;
type AcrossSource = { id: string; summary: Summary };

function exactDistribution(values: number[], reported: Distribution): boolean {
  if (values.length === 0) return reported === null;
  if (reported === null) return false;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  if (reported.min !== min || reported.max !== max || reported.sum !== sum)
    return false;
  if (values.length < 20)
    return (
      reported.p05 === null && reported.median === null && reported.p95 === null
    );
  values.sort((a, b) => a - b);
  const rank = (percent: number) =>
    values[Math.ceil((values.length * percent) / 100) - 1];
  return (
    reported.p05 === rank(5) &&
    reported.median === rank(50) &&
    reported.p95 === rank(95)
  );
}

function checkArm(
  runs: Run[],
  arm: Arm,
  result: Summary,
  check: Check,
  doc: Experiment,
  start: number,
  last: number,
) {
  let complete = 0;
  let censored = 0;
  let unknown = 0;
  const values: Record<(typeof bucketIds)[number], number[]> = {
    T: [],
    O: [],
    R: [],
    N: [],
    U: [],
  };
  const firstMs: number[] = [];
  const hasRecovery = [
    arm.assumptions.defaultProfile,
    ...arm.assumptions.strata,
  ].some(({ profile }) => profile.recovery.mode === "enabled");
  for (const [i, run] of runs.entries()) {
    if (run.status === "missing") continue;
    complete++;
    const { goal, recoveryWorkload: workload, counts } = run;
    const path = ["perSeed", i];
    check([...path, "at"], Date.parse(run.at) === last);
    check([...path, "buckets"], sumCounts(run.buckets) === doc.accounts);
    check(
      [...path, "faults", "uncommittedDeviceCreations"],
      run.faults.uncommittedDeviceCreations ===
        counts.created - counts.persisted,
    );
    check(
      [...path, "recoveryWorkload"],
      hasRecovery === (workload !== undefined) &&
        (!workload ||
          (workload.accountsWithRecoveryModel <= doc.accounts &&
            workload.firstNeeds <= workload.accountsWithRecoveryModel &&
            workload.completed <= workload.attempts &&
            workload.completed + workload.unresolvedAtHorizon <=
              workload.firstNeeds)),
    );
    check(
      [...path, "goal"],
      goal.basisPoints === doc.goal.basisPoints &&
        goal.denominator === doc.goal.denominator,
    );
    const { first, sustained } = goal;
    if (doc.accounts === 0)
      check(
        [...path, "goal"],
        first.status === "unknown" && sustained.status === "unknown",
      );
    else {
      const metAtHorizon =
        run.buckets.T * 10_000 >= doc.accounts * goal.basisPoints;
      check(
        [...path, "goal", "sustained"],
        metAtHorizon === (sustained.status === "reached") &&
          !(
            first.status === "not-reached-by-end" &&
            sustained.status === "unknown"
          ),
      );
    }
    if (first.status === "reached") firstMs.push(Date.parse(first.at) - start);
    if (first.status === "not-reached-by-end") censored++;
    if (first.status === "unknown") unknown++;
    for (const outcome of [first, sustained]) {
      if (outcome.status !== "reached") continue;
      const t = Date.parse(outcome.at);
      check(
        [...path, "goal"],
        t >= start &&
          t <= last &&
          (outcome.phase !== "before-boundary" || t > start),
      );
    }
    if (sustained.status === "reached") {
      const phases = ["before-boundary", "after-boundary", "observation"];
      check(
        [...path, "goal", "sustained"],
        first.status === "reached" &&
          (first.at < sustained.at ||
            (first.at === sustained.at &&
              phases.indexOf(first.phase) <= phases.indexOf(sustained.phase))),
      );
    }
    for (const key of bucketIds) values[key].push(run.buckets[key]);
  }
  check(
    ["summary"],
    result.requested === runs.length &&
      result.completed === complete &&
      result.missing === runs.length - complete,
  );
  check(
    ["summary", "goal"],
    result.goal.reached === firstMs.length &&
      result.goal.censored === censored &&
      result.goal.unknown === unknown &&
      result.goal.missing === runs.length - complete &&
      exactDistribution(firstMs, result.goal.firstConfirmationMs),
  );
  for (const key of bucketIds)
    check(
      ["summary", "buckets", key],
      exactDistribution(values[key], result.buckets[key]),
    );
  return complete;
}

function checkPairs(
  seeds: z.infer<typeof seedResult>[],
  result: z.infer<typeof pairSummary>,
  check: Check,
) {
  const pairs: Pair[] = [];
  for (const [i, seed] of seeds.entries()) {
    if (!("paired" in seed)) continue;
    const { control, variant, paired } = seed;
    if (control.status === "complete" && variant.status === "complete") {
      check(
        ["perSeed", i, "paired"],
        paired.status === "paired" &&
          bucketIds.every(
            (key) =>
              paired.buckets[key] ===
              variant.buckets[key] - control.buckets[key],
          ),
      );
    } else {
      check(["perSeed", i, "paired"], paired.status === "missing");
    }
    if (paired.status === "paired") pairs.push(paired);
  }
  check(
    ["pairedSummary"],
    result.requested === seeds.length &&
      result.paired === pairs.length &&
      result.missing === seeds.length - pairs.length,
  );
  const values: number[] = [];
  for (const key of bucketIds) {
    values.length = 0;
    for (const row of pairs)
      if (row.status === "paired") values.push(row.buckets[key]);
    check(
      ["pairedSummary", "buckets", key],
      exactDistribution(values, result.buckets[key]),
    );
  }
}

function checkAcross(
  rows: AcrossSource[],
  report: z.infer<typeof across>,
  check: Check,
) {
  let included = 0;
  let excluded = 0;
  for (const { id, summary } of rows) {
    if (summary.completed !== 0 && summary.missing === 0) {
      check(
        ["includedSettings", included],
        report.includedSettings[included] === id,
      );
      included++;
    } else {
      const exclusion = report.excludedSettings[excluded];
      check(
        ["excludedSettings", excluded],
        exclusion?.setting === id &&
          exclusion.reason ===
            (summary.completed === 0 ? "missing" : "incomplete"),
      );
      excluded++;
    }
  }
  check(["includedSettings"], included === report.includedSettings.length);
  check(["excludedSettings"], excluded === report.excludedSettings.length);
  for (const key of bucketIds) {
    let min: Endpoint | undefined;
    let max: Endpoint | undefined;
    for (const { id, summary } of rows) {
      const runs = summary.completed;
      const value = summary.buckets[key];
      if (summary.missing !== 0 || runs === 0 || value === null) continue;
      const entry = { setting: id, sum: value.sum, runs };
      if (
        min === undefined ||
        BigInt(entry.sum) * BigInt(min.runs) <
          BigInt(min.sum) * BigInt(entry.runs)
      )
        min = entry;
      if (
        max === undefined ||
        BigInt(entry.sum) * BigInt(max.runs) >
          BigInt(max.sum) * BigInt(entry.runs)
      )
        max = entry;
    }
    const actual = report.buckets[key];
    check(
      ["buckets", key],
      min === undefined || max === undefined
        ? actual === null
        : actual !== null &&
            actual.min.setting === min.setting &&
            actual.min.sum === min.sum &&
            actual.min.runs === min.runs &&
            actual.max.setting === max.setting &&
            actual.max.sum === max.sum &&
            actual.max.runs === max.runs,
    );
  }
}

export const experimentPayload = experiment.superRefine((doc, ctx) => {
  const check: Check = (path, valid) => {
    if (!valid) invalidArithmetic(ctx, path);
  };
  const start = Date.parse(doc.start);
  const last = Date.parse(doc.endExclusive) - 1;
  check(
    ["endExclusive"],
    doc.snapshot <= doc.start &&
      last >= start &&
      last - start < 730 * 86_400_000,
  );
  const seeds = new Set(doc.seeds);
  check(["seeds"], seeds.size === doc.seeds.length);
  let arms = 0;
  let completed = 0;
  let eventBudget = 0;
  let previousId = "";
  const controls: AcrossSource[] = [];
  const variants: AcrossSource[] = [];
  for (const [i, row] of doc.settings.entries()) {
    const settingCheck: Check = (path, valid) =>
      check(["settings", i, ...path], valid);
    settingCheck(["id"], previousId < row.id);
    previousId = row.id;
    const variantsRequested = row.variant !== undefined;
    settingCheck(
      ["variantSummary"],
      variantsRequested === (row.variantSummary !== undefined),
    );
    settingCheck(
      ["pairedSummary"],
      variantsRequested === (row.pairedSummary !== undefined),
    );
    settingCheck(["perSeed"], row.perSeed.length === doc.seeds.length);
    const controlRuns: Run[] = [];
    const variantRuns: Run[] = [];
    for (const [j, seed] of row.perSeed.entries()) {
      settingCheck(["perSeed", j, "seed"], seed.seed === doc.seeds[j]);
      controlRuns.push(seed.control);
      settingCheck(["perSeed", j], variantsRequested === "variant" in seed);
      if ("variant" in seed) variantRuns.push(seed.variant);
    }
    for (const role of ["control", "variant"] as const) {
      const arm = row[role];
      const result =
        role === "control" ? row.controlSummary : row.variantSummary;
      if (!arm || !result) continue;
      const { limits, observe } = arm.assumptions;
      settingCheck(
        [role, "assumptions", "limits"],
        limits.replicates === 1 && doc.accounts <= limits.maxAccounts,
      );
      settingCheck(
        [role, "assumptions", "observe"],
        observe.every(
          (at, j) =>
            at >= doc.start &&
            at < doc.endExclusive &&
            (j === 0 || at > (observe[j - 1] ?? "")),
        ),
      );
      completed += checkArm(
        role === "control" ? controlRuns : variantRuns,
        arm,
        result,
        (path, valid) => {
          const [first, index, ...rest] = path;
          if (first === "perSeed" && typeof index === "number")
            settingCheck([first, index, role, ...rest], valid);
          else settingCheck([`${role}Summary`, ...path.slice(1)], valid);
        },
        doc,
        start,
        last,
      );
      arms++;
      eventBudget += limits.maxExecutedEvents * seeds.size;
      (role === "control" ? controls : variants).push({
        id: row.id,
        summary: result,
      });
    }
    if (row.pairedSummary)
      checkPairs(row.perSeed, row.pairedSummary, settingCheck);
  }
  const requested = arms * seeds.size;
  check(
    ["runs"],
    doc.runs.requested === requested &&
      doc.runs.completed === completed &&
      doc.runs.missing === requested - completed,
  );
  check(
    ["limits"],
    requested <= doc.limits.maxRuns &&
      requested * doc.accounts <= doc.limits.maxAccountRuns &&
      eventBudget <= doc.limits.maxExecutedEvents,
  );
  checkAcross(controls, doc.acrossAssumptions.control, (path, valid) =>
    check(["acrossAssumptions", "control", ...path], valid),
  );
  const variant = doc.acrossAssumptions.variant;
  check(
    ["acrossAssumptions", "variant"],
    (variant !== undefined) === variants.length > 0,
  );
  if (variant)
    checkAcross(variants, variant, (path, valid) =>
      check(["acrossAssumptions", "variant", ...path], valid),
    );
});
