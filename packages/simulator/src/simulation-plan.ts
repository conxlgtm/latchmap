import {
  type InventoryData,
  inventoryTables,
  normalizeInventory,
  payloadDigest,
  type ScenarioDocument,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
import {
  type AssessmentContext,
  modeledContext,
  observedContext,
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
import { prepareCampaign, type Campaign } from "./campaign-authority.ts";
import type { PopulationBundle } from "./generate.ts";
import type { MaterializedPopulation } from "./population-source.ts";
import { prepareRollout, type RolloutWave } from "./rollout.ts";
import { prepareOutages, type OutageWindows } from "./simulation-faults.ts";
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

export type SnapshotSimulationInput = Omit<
  SimulationInput,
  "population" | "materializedPopulation" | "traceAccount"
>;

export type Profile = ScenarioDocument["defaultProfile"]["profile"];
export type Enrollment = Extract<Profile["enrollment"], { mode: "enabled" }>;
export type Observation = ObservationPoint & {
  readonly recoverySample: boolean;
  readonly view: AssessmentContext;
};

export function simulationProfile(
  scenario: ScenarioDocument,
  account: {
    readonly rp: string;
    readonly cohort?: string | null | undefined;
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

function checkedCapabilities(input: SnapshotSimulationInput, frozen: boolean) {
  const { scenario } = input;
  const assets = new Map<string, CapabilityInput>();
  for (const asset of input.capabilities) {
    if (assets.has(asset.digest))
      throw new TypeError(
        frozen
          ? "SIMULATION_ARTIFACT_MISMATCH"
          : "DUPLICATE_CAPABILITY_ARTIFACT",
      );
    assets.set(asset.digest, asset);
  }
  function entries(reference: ScenarioDocument["capabilities"]) {
    const asset = assets.get(reference.digest);
    if (!asset || asset.kind !== reference.kind)
      throw new TypeError(
        frozen ? "SIMULATION_ARTIFACT_MISMATCH" : "CAPABILITY_DIGEST_MISMATCH",
      );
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
    remaining -=
      lineageCost(
        credentials,
        Math.min(maxPopulationChildren, Math.floor(remaining / count)),
      ) * count;
  }
}

export function lineageCost(
  credentials: readonly {
    readonly id?: string;
    readonly credential?: string;
    readonly authority?:
      | { readonly kind: string; readonly credential?: string }
      | null
      | undefined;
  }[],
  budget: number,
) {
  let parents: Map<string, string> | undefined;
  for (const row of credentials) {
    if (row.authority?.kind === "credential") {
      const id = row.credential ?? row.id;
      const parent = row.authority.credential;
      if (id === undefined || parent === undefined)
        throw new TypeError("SIMULATION_INVALID_LINEAGE");
      (parents ??= new Map()).set(id, parent);
    }
  }
  if (!parents) return 0;
  // Count the projected links without allocating each row's ancestry.
  const depths = new Map<string, number>();
  const trail: string[] = [];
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
  return total;
}

function checkBinding(
  input: SnapshotSimulationInput,
  rp: string,
  asOf: string,
  frozen: boolean,
) {
  const { scenario, policy } = input;
  if (
    !isCompiledPolicy(policy) ||
    policy.policyDigest !== scenario.policy.digest ||
    input.populationDigest !== scenario.population.digest ||
    input.scenarioDigest !== payloadDigest("scenario", scenario)
  )
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  if (
    scenario.scope.length !== 1 ||
    scenario.scope[0] !== rp ||
    policy.document.rp !== rp ||
    scenario.snapshot !== asOf
  )
    throw new TypeError(
      frozen ? "SIMULATION_ARTIFACT_MISMATCH" : "SIMULATION_SCOPE_MISMATCH",
    );
}

export function prepareSnapshotSimulation(
  input: SnapshotSimulationInput,
  kind: "inventory" | "provider-totals",
  rp: string,
  asOf: string,
  accounts: number,
  checkpoint: () => void,
) {
  checkpoint();
  checkBinding(input, rp, asOf, true);
  const { scenario } = input;
  if (scenario.population.kind !== kind)
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  const frozen = (profile: Profile) =>
    profile.activity.kind === "never" &&
    profile.enrollment.mode === "disabled" &&
    profile.recovery.mode === "disabled" &&
    profile.independentDirectBps === 0;
  if (
    !frozen(scenario.defaultProfile.profile) ||
    scenario.strata.some(({ profile }) => !frozen(profile)) ||
    scenario.outages.length !== 0 ||
    scenario.capacity !== undefined ||
    scenario.limits.replicates !== 1 ||
    scenario.strategy.kind === "phased" ||
    scenario.strategy.kind === "opportunistic"
  )
    throw new TypeError("SIMULATION_FROZEN_REQUIRED");
  if (accounts > scenario.limits.maxAccounts)
    throw new RangeError("SIMULATION_ACCOUNT_LIMIT");
  return preparePlan(input, accounts, checkpoint, true);
}

export function prepareInventorySimulation(
  input: SnapshotSimulationInput & { inventory: InventoryData },
  checkpoint: () => void,
) {
  checkpoint();
  const { inventory } = input;
  const { scope, asOf } = inventory.snapshot;
  const rp = scope[0];
  if (scope.length !== 1 || rp === undefined)
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  const accounts = inventory.accounts.length;
  const plan = prepareSnapshotSimulation(
    input,
    "inventory",
    rp,
    asOf,
    accounts,
    checkpoint,
  );
  const rows = inventoryTables.reduce(
    (sum, table) => sum + inventory[table].length,
    0,
  );
  if (rows > maxPopulationRows) throw new RangeError("SIMULATION_ROW_LIMIT");
  if (normalizeInventory(inventory).digest() !== input.populationDigest)
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  checkpoint();
  return plan;
}

export function prepareSimulation(
  input: SimulationInput,
  checkpoint: () => void,
) {
  checkpoint();
  const { scenario } = input;
  const population =
    input.population.allocation === undefined
      ? input.population
      : validatePopulationDefinition(input.population);
  if (
    scenario.population.kind !== undefined ||
    input.populationDigest !== payloadDigest("population", population)
  )
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  checkBinding(input, population.rp, population.asOf, false);
  if (input.traceAccount !== undefined && scenario.limits.replicates !== 1)
    throw new RangeError("SIMULATION_TRACE_REPLICATE_REQUIRED");
  const { accounts, allocationReceipt } = populationSize(population);
  if (accounts > scenario.limits.maxAccounts)
    throw new RangeError("SIMULATION_ACCOUNT_LIMIT");
  checkLineageBudget(population, scenario.limits.replicates, checkpoint);
  return {
    ...preparePlan(input, accounts, checkpoint, false),
    population,
    allocationReceipt,
  };
}

function preparePlan(
  input: SnapshotSimulationInput,
  accounts: number,
  checkpoint: () => void,
  frozen: boolean,
): SimulationPlan {
  const { scenario, policy } = input;
  let campaign: Campaign;
  try {
    campaign = prepareCampaign(scenario.strategy, policy);
  } catch (error) {
    if (
      frozen &&
      error instanceof TypeError &&
      (error.message === "SIMULATION_DEADLINE_NOT_ENFORCED" ||
        error.message === "SIMULATION_INCIDENT_NOT_ENFORCED")
    )
      throw new TypeError("SIMULATION_ARTIFACT_MISMATCH", { cause: error });
    throw error;
  }
  const maxPoints =
    Math.floor(maxSimulationViews / scenario.limits.replicates) -
    (scenario.strategy.kind === "phased" ? scenario.rollout.length : 0);
  if (maxPoints < 1) throw new RangeError("SIMULATION_VIEW_LIMIT");
  const rollout = prepareRollout(scenario);
  const waves = scenario.strategy.kind === "phased" ? rollout.waves : [];
  const contextAt = frozen ? observedContext : modeledContext;
  const context = (at: string) => contextAt(policy, at);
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
      view: context(new Date(point.evaluateAtMs).toISOString()),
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
  const capabilities = checkedCapabilities(input, frozen);
  const outages = prepareOutages(scenario.outages);
  const recoveryEnabled =
    scenario.defaultProfile.profile.recovery.mode === "enabled" ||
    scenario.strata.some(({ profile }) => profile.recovery.mode === "enabled");
  return {
    input,
    observations,
    baseline: context(scenario.snapshot),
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

export interface SimulationPlan {
  readonly input: SnapshotSimulationInput;
  readonly baseline: AssessmentContext;
  readonly observations: readonly Observation[];
  readonly refusedSources: ReadonlySet<number>;
  readonly endMs: number;
  readonly campaign: Campaign;
  readonly rollout: {
    at(profileId: string, atMs: number): RolloutWave | undefined;
  };
  readonly outages: ReadonlyMap<string, OutageWindows>;
  readonly recoveryEnabled: boolean;
  readonly waves: readonly (RolloutWave & {
    readonly observationIndex: number;
  })[];
  readonly wavePositions: ReadonlyMap<RolloutWave, number>;
  capabilitiesAt(atMs: number): readonly CapabilityEntry[];
  profileFor(data: PopulationBundle): {
    readonly id: string;
    readonly profile: Profile;
  };
}

export function childBudget(children: number) {
  if (children > maxPopulationChildren)
    throw new RangeError("SIMULATION_ACCOUNT_CHILD_LIMIT");
}
