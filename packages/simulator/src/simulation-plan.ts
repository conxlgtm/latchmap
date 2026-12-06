import {
  payloadDigest,
  type ScenarioDocument,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
import {
  type ModeledContext,
  modeledContext,
} from "@latchmap/auditor/account-view";
import type { CapabilityEntry } from "@latchmap/core/capabilities";
import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import {
  maxPopulationChildren,
  maxPopulationRows,
  populationSize,
  type PopulationDefinition,
} from "@latchmap/core/population";
import { isCompiledPolicy } from "@latchmap/policy/compile";
import { prepareCampaign } from "./campaign-authority.ts";
import type { PopulationBundle } from "./generate.ts";
import type { MaterializedPopulation } from "./population-source.ts";
import { prepareRollout } from "./rollout.ts";
import { prepareOutages } from "./simulation-faults.ts";
import {
  maxSimulationViews,
  observationPoints,
  type ObservationPoint,
} from "./virtual-clock.ts";

export interface CapabilityInput {
  readonly kind: "registry" | "capabilities";
  readonly digest: string;
  readonly entries: readonly CapabilityEntry[];
}

export interface SimulationInput {
  readonly scenario: ScenarioDocument;
  readonly scenarioDigest: string;
  readonly population: PopulationDefinition;
  readonly populationDigest: string;
  readonly materializedPopulation?: MaterializedPopulation;
  readonly policy: CompiledPolicy;
  readonly capabilities: readonly CapabilityInput[];
  readonly traceAccount?: string;
}

export type Profile = ScenarioDocument["defaultProfile"]["profile"];
export type Enrollment = Extract<Profile["enrollment"], { mode: "enabled" }>;
export type Observation = ObservationPoint & {
  readonly view: ModeledContext;
  readonly recoverySample: boolean;
};

export function simulationProfile(
  scenario: ScenarioDocument,
  account: {
    readonly rp: string;
    readonly cohort: string;
    readonly criticality?: string | null | undefined;
    readonly operationalGroup?: string | null | undefined;
  },
) {
  return (
    scenario.strata.find(
      ({ selector }) =>
        (selector.rp === undefined || selector.rp === account.rp) &&
        (selector.cohort === undefined || selector.cohort === account.cohort) &&
        (selector.criticality === undefined ||
          selector.criticality === account.criticality) &&
        (selector.operationalGroup === undefined ||
          selector.operationalGroup === account.operationalGroup),
    ) ?? scenario.defaultProfile
  );
}

function checkedCapabilities(input: SimulationInput) {
  const { scenario } = input;
  const assets = new Map<string, CapabilityInput>();
  for (const asset of input.capabilities) {
    if (assets.has(asset.digest))
      throw new TypeError("DUPLICATE_CAPABILITY_ARTIFACT");
    assets.set(asset.digest, asset);
  }
  function entries(reference: ScenarioDocument["capabilities"]) {
    const asset = assets.get(reference.digest);
    if (!asset || asset.kind !== reference.kind)
      throw new TypeError("CAPABILITY_DIGEST_MISMATCH");
    return asset.entries;
  }
  return [
    {
      atMs: policyInstant(scenario.start),
      rows: entries(scenario.capabilities),
    },
    ...scenario.capabilityChanges.map((change) => ({
      atMs: policyInstant(change.at),
      rows: entries(change.capabilities),
    })),
  ];
}

function checkLineageBudget(
  population: PopulationDefinition,
  replicates: number,
  checkpoint: () => void,
) {
  let remaining = Math.floor(maxPopulationRows / replicates);
  for (const { count, credentials } of population.strata) {
    checkpoint();
    let parents: Map<string, string> | undefined;
    for (const row of credentials) {
      if (row.authority?.kind === "credential") {
        (parents ??= new Map()).set(row.id, row.authority.credential);
      }
    }
    if (!parents) continue;
    // The replacement reducer needs each row's full ancestry. Count the
    // projected links from cached depths, without allocating those arrays.
    const depths = new Map<string, number>();
    const trail: string[] = [];
    const budget = Math.min(
      maxPopulationChildren,
      Math.floor(remaining / count),
    );
    let total = 0;
    for (const id of parents.keys()) {
      let subject = id;
      let depth = depths.get(subject);
      while (depth === undefined) {
        const parent = parents.get(subject);
        if (parent === undefined) break;
        if (trail.length >= parents.size)
          throw new TypeError("SIMULATION_INVALID_LINEAGE");
        trail.push(subject);
        subject = parent;
        depth = depths.get(subject);
      }
      let length = depth ?? 0;
      for (let row = trail.pop(); row !== undefined; row = trail.pop()) {
        total += ++length;
        if (total > budget) throw new RangeError("SIMULATION_LINEAGE_LIMIT");
        depths.set(row, length);
      }
    }
    remaining -= total * count;
  }
}

export function prepareSimulation(
  input: SimulationInput,
  checkpoint: () => void,
) {
  checkpoint();
  const { scenario, policy } = input;
  const population =
    input.population.allocation === undefined
      ? input.population
      : validatePopulationDefinition(input.population);
  if (
    !isCompiledPolicy(policy) ||
    policy.policyDigest !== scenario.policy.digest ||
    input.populationDigest !== scenario.population.digest ||
    input.populationDigest !== payloadDigest("population", population) ||
    input.scenarioDigest !== payloadDigest("scenario", scenario)
  )
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  if (
    scenario.scope.length !== 1 ||
    scenario.scope[0] !== population.rp ||
    policy.document.rp !== population.rp ||
    scenario.snapshot !== population.asOf
  )
    throw new TypeError("SIMULATION_SCOPE_MISMATCH");
  const campaign = prepareCampaign(scenario.strategy, policy);
  const maxPoints =
    Math.floor(maxSimulationViews / scenario.limits.replicates) -
    (scenario.strategy.kind === "phased" ? scenario.rollout.length : 0);
  if (maxPoints < 1) throw new RangeError("SIMULATION_VIEW_LIMIT");
  const rollout = prepareRollout(scenario);
  const waves = scenario.strategy.kind === "phased" ? rollout.waves : [];
  if (input.traceAccount !== undefined && scenario.limits.replicates !== 1)
    throw new RangeError("SIMULATION_TRACE_REPLICATE_REQUIRED");
  const { accounts, allocationReceipt } = populationSize(population);
  if (accounts > scenario.limits.maxAccounts)
    throw new RangeError("SIMULATION_ACCOUNT_LIMIT");
  checkLineageBudget(population, scenario.limits.replicates, checkpoint);
  function* boundaries() {
    for (const { effective } of policy.document.revisions) yield effective;
    for (const { effective } of policy.document.incidents) yield effective;
  }
  function* milestones() {
    for (const wave of waves) yield wave.at;
  }
  // Budget observation and wave rows together across all replicates.
  const points = observationPoints(scenario, boundaries(), {
    maxPoints,
    checkpoint,
    rolloutTimes: milestones(),
  });
  if (
    accounts >
    Math.floor(
      scenario.limits.maxExecutedEvents /
        points.length /
        scenario.limits.replicates,
    )
  )
    throw new RangeError("SIMULATION_EVENT_LIMIT");
  const observations: Observation[] = [];
  for (const point of points) {
    checkpoint();
    observations.push({
      ...point,
      view: modeledContext(policy, new Date(point.evaluateAtMs).toISOString()),
      recoverySample:
        point.phase === "after-boundary" ||
        (point.phase === "observation" &&
          point.labels.some(
            (label) =>
              label === "start" || label === "daily" || label === "horizon",
          )),
    });
  }
  const byTime = new Map<number, number>();
  for (const [index, point] of points.entries()) {
    if (point.labels.includes("rollout-milestone"))
      byTime.set(point.atMs, index);
  }
  const wavePositions = new Map(waves.map((wave, index) => [wave, index]));
  const capabilities = checkedCapabilities(input);
  const outages = prepareOutages(scenario.outages);
  const recoveryEnabled =
    scenario.defaultProfile.profile.recovery.mode === "enabled" ||
    scenario.strata.some(({ profile }) => profile.recovery.mode === "enabled");
  return {
    input,
    population,
    allocationReceipt,
    observations,
    baseline: modeledContext(policy, scenario.snapshot),
    refusedSources: new Set(policy.document.sources),
    endMs: policyInstant(scenario.endExclusive),
    campaign,
    rollout,
    outages,
    recoveryEnabled,
    waves: waves.map((wave) => {
      const observationIndex = byTime.get(wave.atMs);
      if (observationIndex === undefined)
        throw new TypeError("SIMULATION_ROLLOUT_OBSERVATION_MISSING");
      return { ...wave, observationIndex };
    }),
    wavePositions,
    capabilitiesAt(atMs: number) {
      return (
        capabilities.findLast((snapshot) => snapshot.atMs <= atMs)?.rows ?? []
      );
    },
    profileFor({ account }: PopulationBundle) {
      return simulationProfile(scenario, account);
    },
  };
}

export type SimulationPlan = ReturnType<typeof prepareSimulation>;

export function childBudget(children: number) {
  if (children > maxPopulationChildren)
    throw new RangeError("SIMULATION_ACCOUNT_CHILD_LIMIT");
}
