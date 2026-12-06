import type { ScenarioDocument } from "@latchmap/adapters/contracts";
import {
  type ModeledContext,
  modeledContext,
} from "@latchmap/auditor/account-view";
import type { CapabilityEntry } from "@latchmap/core/capabilities";
import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import {
  maxPopulationChildren,
  populationSize,
  type PopulationDefinition,
} from "@latchmap/core/population";
import { isCompiledPolicy } from "@latchmap/policy/compile";
import type { PopulationBundle } from "./generate.ts";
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
  readonly policy: CompiledPolicy;
  readonly capabilities: readonly CapabilityInput[];
  readonly traceAccount?: string;
}

export type Profile = ScenarioDocument["defaultProfile"]["profile"];
export type Enrollment = Extract<Profile["enrollment"], { mode: "enabled" }>;
export type Observation = ObservationPoint & { readonly view: ModeledContext };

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

export function prepareSimulation(
  input: SimulationInput,
  checkpoint: () => void,
) {
  checkpoint();
  const { scenario, population, policy } = input;
  if (
    !isCompiledPolicy(policy) ||
    policy.policyDigest !== scenario.policy.digest ||
    input.populationDigest !== scenario.population.digest ||
    !/^[0-9a-f]{64}$/u.test(input.scenarioDigest)
  )
    throw new TypeError("SIMULATION_ARTIFACT_MISMATCH");
  if (
    scenario.scope.length !== 1 ||
    scenario.scope[0] !== population.rp ||
    policy.document.rp !== population.rp ||
    scenario.snapshot !== population.asOf
  )
    throw new TypeError("SIMULATION_SCOPE_MISMATCH");
  if (
    scenario.strategy.kind !== "opportunistic" &&
    scenario.strategy.kind !== "no-change"
  )
    throw new TypeError("UNSUPPORTED_SIMULATION_STRATEGY");
  if (
    scenario.outages.length ||
    scenario.capacity ||
    scenario.defaultProfile.profile.recovery.mode !== "disabled" ||
    scenario.strata.some(
      ({ selector, profile }) =>
        selector.criticality !== undefined ||
        selector.operationalGroup !== undefined ||
        profile.recovery.mode !== "disabled",
    )
  )
    throw new TypeError("UNSUPPORTED_SIMULATION_PROFILE");
  const { accounts } = populationSize(population);
  if (accounts > scenario.limits.maxAccounts)
    throw new RangeError("SIMULATION_ACCOUNT_LIMIT");
  function* boundaries() {
    for (const { effective } of policy.document.revisions) yield effective;
    for (const { effective } of policy.document.incidents) yield effective;
  }
  // Each fixed-shape view fits in 512 bytes at the account and row ceilings.
  const points = observationPoints(scenario, boundaries(), {
    maxPoints: Math.floor(maxSimulationViews / scenario.limits.replicates),
    checkpoint,
  });
  if (input.traceAccount !== undefined && scenario.limits.replicates !== 1)
    throw new RangeError("SIMULATION_TRACE_REPLICATE_REQUIRED");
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
    });
  }
  const capabilities = checkedCapabilities(input);
  return {
    input,
    observations,
    endMs: policyInstant(scenario.endExclusive),
    mode: scenario.strategy.kind,
    campaign:
      scenario.strategy.kind === "opportunistic"
        ? scenario.strategy.campaign
        : null,
    capabilitiesAt(atMs: number) {
      return (
        capabilities.findLast((snapshot) => snapshot.atMs <= atMs)?.rows ?? []
      );
    },
    profileFor({ account }: PopulationBundle) {
      return (
        scenario.strata.find(
          ({ selector }) =>
            (selector.rp === undefined || selector.rp === account.rp) &&
            (selector.cohort === undefined ||
              selector.cohort === account.cohort),
        ) ?? scenario.defaultProfile
      );
    },
    rolloutFor(stratum: string, atMs: number) {
      const step = scenario.rollout.findLast(
        ({ stratum: id, at }) => id === stratum && policyInstant(at) <= atMs,
      );
      return step?.action === "expand" || step?.action === "resume"
        ? step.basisPoints
        : 0;
    },
  };
}

export type SimulationPlan = ReturnType<typeof prepareSimulation>;

export function childBudget(children: number) {
  if (children > maxPopulationChildren)
    throw new RangeError("SIMULATION_ACCOUNT_CHILD_LIMIT");
}
