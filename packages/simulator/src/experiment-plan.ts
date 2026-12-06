import {
  payloadDigest,
  validateScenarioGrid,
  type ScenarioGridDocument,
} from "@latchmap/adapters/contracts";
import { isCompiledPolicy } from "@latchmap/policy/compile";
import {
  simulationProfile,
  type Profile,
  type SimulationInput,
} from "./simulation-plan.ts";
import { opportunities } from "./virtual-clock.ts";

type GridCode =
  | "SCENARIO_GRID_ARTIFACT_MISMATCH"
  | "SCENARIO_GRID_SINGLE_REPLICATE_REQUIRED"
  | "SCENARIO_GRID_BASELINE_MISMATCH"
  | "SCENARIO_GRID_INCOMPATIBLE_PAIR"
  | "SCENARIO_GRID_ACCOUNT_LIMIT"
  | "SCENARIO_GRID_EVENT_LIMIT";

export class ScenarioGridError extends Error {
  readonly code: GridCode;
  readonly path: string;

  constructor(code: GridCode, path: string) {
    super(code);
    this.name = "ScenarioGridError";
    this.code = code;
    this.path = path;
  }
}

type Reference = ScenarioGridDocument["settings"][number]["control"];

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function comparable(a: SimulationInput, b: SimulationInput): boolean {
  const left = a.scenario;
  const right = b.scenario;
  return (
    a.populationDigest === b.populationDigest &&
    left.snapshot === right.snapshot &&
    left.start === right.start &&
    left.endExclusive === right.endExclusive &&
    left.preWindow === right.preWindow &&
    left.drawVersion === right.drawVersion &&
    left.modelVersion === right.modelVersion &&
    sameList(left.scope, right.scope) &&
    sameList(a.policy.document.sources, b.policy.document.sources) &&
    sameList(a.policy.document.targets, b.policy.document.targets) &&
    left.goal.denominator === right.goal.denominator &&
    left.goal.basisPoints === right.goal.basisPoints
  );
}

function sameReturns(a: Profile, b: Profile, checkpoint: () => void): boolean {
  if (a === b) return true;
  if (a.independentDirectBps !== b.independentDirectBps) return false;
  const left = opportunities(a.activity);
  const right = opportunities(b.activity);
  for (;;) {
    const first = left.next();
    const second = right.next();
    if (first.done || second.done) return first.done === second.done;
    if (first.value.opportunityIndex % 64 === 0) checkpoint();
    if (
      first.value.atMs !== second.value.atMs ||
      first.value.returnBps !== second.value.returnBps
    )
      return false;
  }
}

function matchedReturns(
  a: SimulationInput,
  b: SimulationInput,
  checkpoint: () => void,
) {
  if (a === b) return true;
  for (const { id, criticality, operationalGroup } of a.population.strata) {
    checkpoint();
    const subject = {
      rp: a.population.rp,
      cohort: id,
      criticality,
      operationalGroup,
    };
    if (
      !sameReturns(
        simulationProfile(a.scenario, subject).profile,
        simulationProfile(b.scenario, subject).profile,
        checkpoint,
      )
    )
      return false;
  }
  return true;
}

export function seededRun(
  input: SimulationInput,
  seed: string,
): SimulationInput {
  if (input.scenario.seed === seed) return input;
  const scenario = { ...input.scenario, seed };
  return {
    ...input,
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
  };
}

export function prepareExperiment(
  value: unknown,
  inputs: ReadonlyMap<string, SimulationInput>,
  signal: AbortSignal | undefined,
  now: () => number = () => performance.now(),
) {
  const started = now();
  signal?.throwIfAborted();
  const grid = validateScenarioGrid(value);
  const deadline = started + grid.limits.maxWallSeconds * 1_000;
  function checkpoint() {
    signal?.throwIfAborted();
    if (now() >= deadline) throw new RangeError("SCENARIO_GRID_TIME_LIMIT");
  }

  let basis: SimulationInput | undefined;
  let accountRuns = 0;
  let reservedEvents = 0;
  const checked = new Set<SimulationInput>();
  function resolve(reference: Reference, path: string) {
    checkpoint();
    const input = inputs.get(reference.file);
    if (!input || input.scenarioDigest !== reference.digest)
      throw new ScenarioGridError("SCENARIO_GRID_ARTIFACT_MISMATCH", path);
    if (!checked.has(input)) {
      const unbound =
        payloadDigest("scenario", input.scenario) !== reference.digest ||
        !isCompiledPolicy(input.policy) ||
        input.policy.policyDigest !== input.scenario.policy.digest ||
        input.populationDigest !== input.scenario.population.digest ||
        payloadDigest("population", input.population) !==
          input.populationDigest;
      checkpoint();
      if (unbound)
        throw new ScenarioGridError("SCENARIO_GRID_ARTIFACT_MISMATCH", path);
      if (
        input.scenario.limits.replicates !== 1 ||
        input.traceAccount !== undefined
      )
        throw new ScenarioGridError(
          "SCENARIO_GRID_SINGLE_REPLICATE_REQUIRED",
          path,
        );
      basis ??= input;
      if (!comparable(basis, input))
        throw new ScenarioGridError("SCENARIO_GRID_BASELINE_MISMATCH", path);
      checked.add(input);
    }
    accountRuns += input.population.accountTotal * grid.seeds.length;
    reservedEvents +=
      input.scenario.limits.maxExecutedEvents * grid.seeds.length;
    if (accountRuns > grid.limits.maxAccountRuns)
      throw new ScenarioGridError(
        "SCENARIO_GRID_ACCOUNT_LIMIT",
        "/limits/maxAccountRuns",
      );
    if (reservedEvents > grid.limits.maxExecutedEvents)
      throw new ScenarioGridError(
        "SCENARIO_GRID_EVENT_LIMIT",
        "/limits/maxExecutedEvents",
      );
    return input;
  }
  const settings = grid.settings.map(({ id, control, variant }, index) => {
    const baseline = resolve(control, `/settings/${index}/control`);
    const comparison =
      variant === undefined
        ? undefined
        : resolve(variant, `/settings/${index}/variant`);
    const matching =
      comparison === undefined ||
      matchedReturns(baseline, comparison, checkpoint);
    checkpoint();
    if (!matching)
      throw new ScenarioGridError(
        "SCENARIO_GRID_INCOMPATIBLE_PAIR",
        `/settings/${index}/variant`,
      );
    return { id, baseline, comparison };
  });
  if (!basis) throw new Error("Missing normalized experiment basis");
  const gridDigest = payloadDigest("scenario-grid", grid);
  checkpoint();
  return {
    grid,
    gridDigest,
    settings,
    basis,
    deadline,
    checkpoint,
  };
}
