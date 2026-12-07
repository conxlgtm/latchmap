import {
  decodeDocument,
  payloadDigest,
  policyDigests,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import type { SimulationView } from "@latchmap/simulator/public-result";
import { simulate } from "@latchmap/simulator/simulate";
import cutoff from "../../../examples/cutoff.json" with { type: "json" };
import smallPopulation from "../../../examples/population-small.json" with { type: "json" };
import smallScenario from "../../../examples/scenario-small.json" with { type: "json" };
import capabilities from "../../../examples/simulation-capabilities.json" with { type: "json" };
import emergencyAnchor from "../../../examples/strategies/emergency-anchor.json" with { type: "json" };
import emergencyPolicy from "../../../examples/strategies/emergency-policy.json" with { type: "json" };
import emergencyScenario from "../../../examples/strategies/emergency.json" with { type: "json" };
import emergencyPopulation from "../../../examples/strategies/population.json" with { type: "json" };
import type {
  ReplayCase,
  ReplayFacts,
  ReplayPrediction,
} from "./lab-replay-contract.ts";

const decode = (value: unknown) =>
  decodeDocument(Buffer.from(JSON.stringify(value)));

function directStatus({ direct }: SimulationView): ReplayFacts["direct"] {
  if (direct.yes + direct.no + direct.unknown !== 1)
    throw new Error("Expected direct access status for one model account.");
  if (direct.yes === 1) return "yes";
  if (direct.no === 1) return "no";
  if (direct.unknown === 1) return "unknown";
  throw new Error("Invalid model access tally.");
}

export function predictReplay(caseId: ReplayCase): ReplayPrediction {
  const emergency =
    caseId === "distrust-independent" || caseId === "distrust-dependent";
  const basePopulation = emergency ? emergencyPopulation : smallPopulation;
  const stratumId =
    caseId === "distrust-independent"
      ? "independent"
      : caseId === "distrust-dependent"
        ? "tainted"
        : "target-overlap";
  const stratum = basePopulation.strata.find(({ id }) => id === stratumId);
  if (!stratum) throw new Error("Missing model replay stratum.");
  const source = stratum.credentials.find(({ id }) => id === "source");
  if (!source) throw new Error("Missing model replay source.");
  // The emergency snapshot keeps already-proved keys and their authority links.
  const population = decode({
    ...basePopulation,
    aliasNamespace: `lab-replay-${caseId}`,
    accountTotal: 1,
    strata: [
      {
        ...stratum,
        count: 1,
        credentials: emergency ? stratum.credentials : [source],
        methods: [],
      },
    ],
  });
  const policyDocument = decode(
    emergency
      ? emergencyPolicy
      : {
          ...cutoff,
          revisions: cutoff.revisions.map((revision) => ({
            ...revision,
            retirement: "disabled",
            // A policy freeze models the refusal outcome, not its HTTP reason.
            ...(caseId === "refused" ? { mode: "freeze", register: [] } : {}),
          })),
        },
  );
  const catalogue = decode(capabilities);
  if (
    population.kind !== "population" ||
    policyDocument.kind !== "policy" ||
    catalogue.kind !== "capabilities"
  )
    throw new Error("Invalid model replay fixture.");

  const policy = compilePolicy(
    policyDocument,
    policyDigests,
    emergency ? emergencyAnchor : undefined,
  );
  const populationDigest = payloadDigest("population", population);
  const capabilityDigest = payloadDigest("capabilities", catalogue);
  const base = emergency ? emergencyScenario : smallScenario;
  const opportunityAt = emergency
    ? "2027-01-01T12:00:00.000Z"
    : "2027-01-15T12:00:00.000Z";
  const at = new Date(Date.parse(opportunityAt) + 90_000).toISOString();
  const scenario = decode({
    ...base,
    id: `lab-replay-${caseId}`,
    population: { ...base.population, digest: populationDigest },
    policy: { ...base.policy, digest: policy.policyDigest },
    capabilities: { ...base.capabilities, digest: capabilityDigest },
    // End at the comparison point so the run's fault totals cover the same window.
    endExclusive: new Date(Date.parse(at) + 1).toISOString(),
    observe: [at],
    strata: [],
    rollout: smallScenario.rollout,
    defaultProfile: {
      id: smallScenario.defaultProfile.id,
      profile: {
        ...smallScenario.defaultProfile.profile,
        activity: { kind: "oneOpportunity", opportunityAt, returnBps: 10000 },
        independentDirectBps: 0,
        // Emergency checks fresh access with existing authority, not new enrollment.
        enrollment: emergency
          ? { mode: "disabled" }
          : {
              ...smallScenario.defaultProfile.profile.enrollment,
              compatibleBps: 10000,
              consentBps: 10000,
              createBps: 10000,
              commitBps: caseId === "rollback" ? 0 : 10000,
              proveBps: 10000,
              proofDelaySeconds: caseId === "pending" ? 180 : 60,
              ...(caseId === "source-loss"
                ? { unsafeCounterfactual: { localOverwriteBps: 10000 } }
                : {}),
            },
      },
    },
  });
  if (scenario.kind !== "scenario")
    throw new Error("Invalid model replay scenario.");
  const result = simulate({
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
    population,
    populationDigest,
    policy,
    capabilities: [
      {
        kind: catalogue.kind,
        digest: capabilityDigest,
        entries: catalogue.entries,
      },
    ],
  });
  const [run] = result.replicates;
  const view = run?.views.at(-1);
  if (
    result.basis !== "modeled" ||
    result.sourceClass !== "synthetic" ||
    result.accounts !== 1 ||
    result.replicates.length !== 1 ||
    result.policy.branch !== "prospective" ||
    (emergency && result.policy.continuity !== "verified") ||
    !run ||
    !view ||
    view.at !== at ||
    view.phase !== "observation" ||
    !view.labels.includes("horizon") ||
    view.progress.returns !== 1
  )
    throw new Error("Model replay has no comparable observation.");
  if (caseId === "rollback" && run.faults.registrationCommitFailures !== 1)
    throw new Error("Model rollback did not reach its save boundary.");
  const direct = directStatus(view);
  const pending = view.pendingProof;
  const provenance = {
    at: view.at,
    scenarioDigest: result.scenarioDigest,
    policyDigest: result.policy.digest,
    seed: result.seed,
    modelVersion: result.modelVersion,
  };
  if (emergency) return { ...provenance, facts: { direct, pending } };

  const { created, persisted, proved, retired } = view.progress;
  return {
    ...provenance,
    facts: {
      direct,
      created,
      persisted,
      proved,
      pending,
      retired,
      sourceLosses: run.faults.localSourceLosses,
    },
  };
}
