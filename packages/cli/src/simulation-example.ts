import {
  decodeDocument,
  payloadDigest,
  policyDigests,
  type ScenarioDocument,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import { simulate } from "@latchmap/simulator/simulate";
import capabilitiesData from "../../../examples/strategies/capabilities.json" with { type: "json" };
import deadlineScenario from "../../../examples/strategies/deadline-driven.json" with { type: "json" };
import emergencyAnchor from "../../../examples/strategies/emergency-anchor.json" with { type: "json" };
import emergencyPolicy from "../../../examples/strategies/emergency-policy.json" with { type: "json" };
import emergencyScenario from "../../../examples/strategies/emergency.json" with { type: "json" };
import plannedPolicy from "../../../examples/strategies/planned-policy.json" with { type: "json" };
import populationData from "../../../examples/strategies/population.json" with { type: "json" };
import type {
  SimulationExample,
  SimulationExampleReport,
} from "./public-result.ts";

type ProfileAssumptions =
  SimulationExampleReport["assumptions"]["profiles"][number];

function describeProfile({
  id,
  profile,
}: ScenarioDocument["defaultProfile"]): ProfileAssumptions {
  const { enrollment } = profile;
  return {
    id,
    return: profile.activity,
    enrollment:
      enrollment.mode === "enabled"
        ? {
            mode: enrollment.mode,
            compatibleBps: enrollment.compatibleBps,
            consentBps: enrollment.consentBps,
            createBps: enrollment.createBps,
            commitBps: enrollment.commitBps,
            proveBps: enrollment.proveBps,
            proofDelaySeconds: enrollment.proofDelaySeconds,
            visibilityDelaySeconds: enrollment.visibilityDelaySeconds,
            coexistence: enrollment.coexistence,
          }
        : { mode: enrollment.mode },
    recovery: profile.recovery.mode,
  };
}

export function runSimulationExample(
  name: SimulationExample,
  limits: { readonly maxInputBytes: number; readonly maxDepth: number },
  signal: AbortSignal,
): SimulationExampleReport {
  function decode(data: object) {
    signal.throwIfAborted();
    return decodeDocument(Buffer.from(JSON.stringify(data)), {
      maxBytes: limits.maxInputBytes,
      maxDepth: limits.maxDepth,
    });
  }

  const emergency = name === "emergency";
  const scenario = decode(emergency ? emergencyScenario : deadlineScenario);
  const policyDocument = decode(emergency ? emergencyPolicy : plannedPolicy);
  const population = decode(populationData);
  const capabilities = decode(capabilitiesData);
  if (
    scenario.kind !== "scenario" ||
    policyDocument.kind !== "policy" ||
    population.kind !== "population" ||
    capabilities.kind !== "capabilities"
  )
    throw new Error("Unexpected bundled simulation document kind");

  const { strategy } = scenario;
  if (
    (strategy.kind !== "deadline-driven" && strategy.kind !== "emergency") ||
    emergency !== (strategy.kind === "emergency")
  )
    throw new Error("Unexpected bundled simulation strategy");
  const boundary: SimulationExampleReport["boundary"] =
    strategy.kind === "emergency"
      ? { kind: "emergency", at: strategy.incidentAt }
      : { kind: "planned", at: strategy.cutoff };

  // The anchor verifies only the bundled synthetic history.
  const policy = compilePolicy(
    policyDocument,
    policyDigests,
    emergency ? emergencyAnchor : undefined,
  );
  const populationDigest = payloadDigest("population", population);
  const capabilityDigest = payloadDigest("capabilities", capabilities);
  if (
    (emergency && policy.continuity !== "verified") ||
    scenario.policy.digest !== policy.policyDigest ||
    scenario.population.digest !== populationDigest ||
    scenario.capabilities.kind !== capabilities.kind ||
    scenario.capabilities.digest !== capabilityDigest ||
    scenario.capabilityChanges.length !== 0
  )
    throw new Error("Bundled simulation fingerprints do not match");

  const result = simulate(
    {
      scenario,
      scenarioDigest: payloadDigest("scenario", scenario),
      population,
      populationDigest,
      policy,
      capabilities: [
        {
          kind: capabilities.kind,
          digest: capabilityDigest,
          entries: capabilities.entries,
        },
      ],
    },
    signal,
  );
  const profiles = [describeProfile(scenario.defaultProfile)];
  for (const stratum of scenario.strata)
    profiles.push(describeProfile(stratum));

  return {
    ...result,
    command: "simulate",
    example: name,
    disposition: {
      execution: "complete",
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "not-requested",
    },
    boundary,
    assumptions: { calibration: "none", profiles },
  };
}
