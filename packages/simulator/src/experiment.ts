import { prepareExperiment, seededRun } from "./experiment-plan.ts";
import {
  acrossAssumptions,
  summarizeArm,
  summarizePairs,
} from "./experiment-statistics.ts";
import type {
  ExperimentArm,
  ExperimentPair,
  ExperimentReport,
  ExperimentRun,
  ExperimentSeedResult,
  ExperimentSettingResult,
} from "./public-result.ts";
import { simulateWithinBudget } from "./simulate.ts";
import type { SimulationInput } from "./simulation-plan.ts";

export { ScenarioGridError } from "./experiment-plan.ts";

function arm(input: SimulationInput): ExperimentArm {
  const { scenario } = input;
  const {
    defaultProfile,
    strata,
    retry,
    rollout,
    outages,
    capacity,
    granularity,
    observe,
    limits,
  } = scenario;
  return {
    id: scenario.id,
    templateDigest: input.scenarioDigest,
    strategy: scenario.strategy,
    policy: {
      digest: input.policy.policyDigest,
      branch: input.policy.branch,
      continuity: input.policy.continuity,
    },
    assumptions: {
      defaultProfile,
      strata,
      retry,
      rollout,
      outages,
      granularity,
      observe,
      limits,
      ...(capacity === undefined ? {} : { capacity }),
      capabilities: {
        initial: scenario.capabilities.digest,
        changes: scenario.capabilityChanges.map(({ at, capabilities }) => ({
          at,
          digest: capabilities.digest,
        })),
      },
    },
  };
}

function run(
  input: SimulationInput,
  signal: AbortSignal | undefined,
  deadline: number,
): ExperimentRun {
  const { scenarioDigest } = input;
  try {
    const [repeated] = simulateWithinBudget(input, signal, deadline).replicates;
    const horizon = repeated?.views.at(-1);
    if (!repeated || !horizon?.labels.includes("horizon"))
      throw new Error("SCENARIO_GRID_HORIZON_MISSING");
    const { recoveryWorkload: workload } = repeated;
    return {
      status: "complete",
      scenarioDigest,
      at: horizon.at,
      buckets: horizon.buckets,
      goal: repeated.goal,
      counts: repeated.counts,
      faults: repeated.faults,
      ...(workload === undefined
        ? {}
        : {
            recoveryWorkload: {
              accountsWithRecoveryModel: workload.accountsWithRecoveryModel,
              firstNeeds: workload.totals.firstNeeds,
              attempts: workload.totals.attempts,
              completed: workload.totals.completed,
              unresolvedAtHorizon: workload.totals.unresolvedAtHorizon,
            },
          }),
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof RangeError)) throw error;
    if (error.message === "SIMULATION_EVENT_LIMIT")
      return { status: "missing", scenarioDigest, reason: "event-limit" };
    if (error.message === "SIMULATION_TIME_LIMIT")
      return { status: "missing", scenarioDigest, reason: "time-limit" };
    throw error;
  }
}

function difference(
  control: ExperimentRun,
  variant: ExperimentRun,
): ExperimentPair {
  if (control.status !== "complete" || variant.status !== "complete")
    return { status: "missing" };
  if (control.at !== variant.at)
    throw new Error("SCENARIO_GRID_HORIZON_MISMATCH");
  const a = control.buckets;
  const b = variant.buckets;
  return {
    status: "paired",
    buckets: {
      T: b.T - a.T,
      O: b.O - a.O,
      R: b.R - a.R,
      N: b.N - a.N,
      U: b.U - a.U,
    },
  };
}

/** Run a validated, bounded grid. Read and resolve files before calling this function. */
export function simulateExperiment(
  gridInput: unknown,
  scenariosByFile: ReadonlyMap<string, SimulationInput>,
  signal?: AbortSignal,
): ExperimentReport {
  const { grid, gridDigest, settings, basis, deadline, checkpoint } =
    prepareExperiment(gridInput, scenariosByFile, signal);
  const {
    start,
    endExclusive,
    snapshot,
    scope,
    drawVersion,
    modelVersion,
    goal,
  } = basis.scenario;
  let requestedRuns = 0;
  let missingRuns = 0;
  const results: ExperimentSettingResult[] = settings.map(
    ({ id, baseline, comparison }) => {
      const controls: ExperimentRun[] = [];
      const variants: ExperimentRun[] = [];
      const pairs: ExperimentPair[] = [];
      const perSeed: ExperimentSeedResult[] = [];
      for (const seed of grid.seeds) {
        checkpoint();
        const control = run(seededRun(baseline, seed), signal, deadline);
        controls.push(control);
        requestedRuns++;
        if (control.status === "missing") missingRuns++;
        if (comparison === undefined) {
          perSeed.push({ seed, control });
          continue;
        }
        checkpoint();
        const variant =
          comparison === baseline
            ? control
            : run(seededRun(comparison, seed), signal, deadline);
        const paired = difference(control, variant);
        variants.push(variant);
        pairs.push(paired);
        perSeed.push({ seed, control, variant, paired });
        requestedRuns++;
        if (variant.status === "missing") missingRuns++;
      }
      return {
        id,
        control: arm(baseline),
        controlSummary: summarizeArm(controls, start),
        perSeed,
        ...(comparison === undefined
          ? {}
          : {
              variant: arm(comparison),
              variantSummary: summarizeArm(variants, start),
              pairedSummary: summarizePairs(pairs),
            }),
      };
    },
  );
  const compared = results.flatMap(({ id, variantSummary }) =>
    variantSummary === undefined ? [] : [{ id, summary: variantSummary }],
  );
  const across = {
    control: acrossAssumptions(
      results.map(({ id, controlSummary }) => ({
        id,
        summary: controlSummary,
      })),
    ),
    ...(compared.length === 0 ? {} : { variant: acrossAssumptions(compared) }),
  };
  checkpoint();
  return {
    kind: "simulation-experiment",
    schemaVersion: "1.0",
    basis: "modeled",
    sourceClass: "synthetic",
    calibration: "illustrative",
    grid: grid.id,
    gridDigest,
    populationDigest: basis.populationDigest,
    accounts: basis.population.accountTotal,
    scope,
    snapshot,
    start,
    endExclusive,
    drawVersion,
    modelVersion,
    goal,
    seeds: grid.seeds,
    limits: grid.limits,
    runs: {
      requested: requestedRuns,
      completed: requestedRuns - missingRuns,
      missing: missingRuns,
    },
    settings: results,
    acrossAssumptions: across,
  };
}
