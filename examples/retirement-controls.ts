import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  decodeDocument,
  decodeScenarioYaml,
  payloadDigest,
  policyDigests,
  type ScenarioDocument,
  validatePopulationDefinition,
} from "../packages/adapters/src/contracts/index.ts";
import type { HistoryAnchor } from "../packages/core/src/policy-types.ts";
import { compilePolicy } from "../packages/policy/src/compile.ts";
import {
  simulate,
  type SimulationInput,
} from "../packages/simulator/src/simulate.ts";

const million = 1_000_000;
const counts = (T: number, O: number, N: number) => ({ T, O, R: 0, N, U: 0 });

export function mathematicalExpectation() {
  const accounts = BigInt(million);
  const returns = (accounts * 85n) / 100n;
  const compatibleReturners = (returns * 75n) / 100n;
  const completed = (compatibleReturners * 95n) / 100n;
  const other = ((accounts - completed) * 60n) / 100n;
  const alternatives = (accounts * 60n) / 100n;
  const alpha = 1e-6;
  return {
    accounts: million,
    assumptions: {
      independentDraws: true,
      opportunitiesPerAccount: 1,
      coexistence: "assumedGuaranteed",
      sourceProofFreshnessDays: 90,
      clockDriftMs: 0,
      probabilities: {
        return: "85/100",
        compatible: "75/100",
        create: "95/100",
        alternative: "60/100",
      },
      recovery: false,
      replacementInEmergency: false,
    },
    stages: {
      returns: Number(returns),
      compatibleReturners: Number(compatibleReturners),
    },
    planned: counts(
      Number(completed),
      Number(other),
      Number(accounts - completed - other),
    ),
    emergency: counts(0, Number(alternatives), Number(accounts - alternatives)),
    plannedSimultaneousBound: {
      buckets: ["T", "O", "N"],
      alpha,
      epsilon: Math.sqrt(Math.log((2 * 3) / alpha) / (2 * million)),
    },
  };
}

// This oracle uses only the published draw fields and the ASCII array encoding.
function draw(account: string, subject: string, event: string, bps: number) {
  const fields = [
    "pml-draw-v1",
    "pml-control-1",
    0,
    "demo",
    account,
    subject,
    event,
    0,
    0,
  ];
  const first64 = createHash("sha256")
    .update(JSON.stringify(fields), "ascii")
    .digest()
    .readBigUInt64BE();
  return first64 * 10_000n < BigInt(bps) * (1n << 64n);
}

export function independentPrefix(accounts: number) {
  let returns = 0;
  let compatibleReturners = 0;
  let alternatives = 0;
  let target = 0;
  let other = 0;
  for (let ordinal = 0; ordinal < accounts; ordinal++) {
    const account = String(ordinal);
    const alternative = draw(account, "account", "alternative", 6_000);
    const returned = draw(account, "account", "return", 8_500);
    const compatible =
      returned && draw(account, "device1", "compatible", 7_500);
    if (alternative) alternatives++;
    if (returned) returns++;
    if (compatible) compatibleReturners++;
    if (compatible && draw(account, "device1", "create", 9_500)) target++;
    else if (alternative) other++;
  }
  return {
    stages: { returns, compatibleReturners },
    alternatives,
    planned: counts(target, other, accounts - target - other),
    emergency: counts(0, alternatives, accounts - alternatives),
  };
}

const local = (file: string) => readFileSync(new URL(file, import.meta.url));

type ControlFile = "es256-retirement.yaml" | "emergency.yaml";

function readAnchor(file: string | URL): HistoryAnchor {
  const anchor = decodeDocument(readFileSync(file));
  if (anchor.kind !== "policy-history-anchor")
    throw new Error("Expected a policy history anchor.");
  return anchor;
}

export function retirementInput(
  file: ControlFile,
  historyAnchor?: string | URL,
): SimulationInput {
  const scenario = decodeScenarioYaml(local(file));
  const population = decodeDocument(local(scenario.population.file));
  const policy = decodeDocument(local(scenario.policy.file));
  const capabilities = decodeDocument(local(scenario.capabilities.file));
  if (
    population.kind !== "population" ||
    policy.kind !== "policy" ||
    capabilities.kind !== "capabilities"
  )
    throw new Error("Expected retirement control inputs.");
  return {
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
    population,
    populationDigest: payloadDigest("population", population),
    policy: compilePolicy(
      policy,
      policyDigests,
      historyAnchor === undefined ? undefined : readAnchor(historyAnchor),
    ),
    capabilities: [
      {
        kind: capabilities.kind,
        digest: payloadDigest("capabilities", capabilities),
        entries: capabilities.entries,
      },
    ],
  };
}

const groups = [
  {
    id: "complete-with-alternative",
    accounts: 2,
    returns: true,
    compatible: true,
    creates: true,
    alternative: true,
  },
  {
    id: "complete-source-only",
    accounts: 3,
    returns: true,
    compatible: true,
    creates: true,
    alternative: false,
  },
  {
    id: "failed-creation",
    accounts: 1,
    returns: true,
    compatible: true,
    creates: false,
    alternative: true,
  },
  {
    id: "incompatible-with-alternative",
    accounts: 1,
    returns: true,
    compatible: false,
    creates: false,
    alternative: true,
  },
  {
    id: "incompatible-source-only",
    accounts: 1,
    returns: true,
    compatible: false,
    creates: false,
    alternative: false,
  },
  {
    id: "absent-with-alternative",
    accounts: 1,
    returns: false,
    compatible: true,
    creates: true,
    alternative: true,
  },
  {
    id: "absent-source-only",
    accounts: 1,
    returns: false,
    compatible: true,
    creates: true,
    alternative: false,
  },
] as const;

function constructed(input: SimulationInput): SimulationInput {
  const [template] = input.population.strata;
  const { profile } = input.scenario.defaultProfile;
  if (
    !template ||
    profile.enrollment.mode !== "enabled" ||
    profile.activity.kind !== "oneOpportunity"
  )
    throw new Error("Expected a single-opportunity retirement control.");
  const { enrollment, activity } = profile;
  const definition = {
    ...input.population,
    accountTotal: groups.reduce((total, group) => total + group.accounts, 0),
    strata: groups.map(({ id, accounts }) => ({
      ...template,
      id,
      count: accounts,
    })),
  };
  // Decimal ordinals are only available for a single synthetic stratum.
  delete definition.identity;
  const population = validatePopulationDefinition(definition);
  const populationDigest = payloadDigest("population", population);
  const certain = (yes: boolean) => (yes ? 10_000 : 0);
  const scenario: ScenarioDocument = {
    ...input.scenario,
    id: `${input.scenario.id}-constructed`,
    population: { ...input.scenario.population, digest: populationDigest },
    rollout: groups.map(({ id }) => ({
      action: "expand",
      at: input.scenario.start,
      stratum: id,
      basisPoints: 10_000,
    })),
    strata: groups.map((group) => ({
      id: group.id,
      priority: 1,
      selector: { cohort: group.id },
      profile: {
        ...profile,
        activity: { ...activity, returnBps: certain(group.returns) },
        enrollment: {
          ...enrollment,
          compatibleBps: certain(group.compatible),
          createBps: certain(group.creates),
        },
        independentDirectBps: certain(group.alternative),
      },
    })),
  };
  const normalized = decodeDocument(Buffer.from(JSON.stringify(scenario)));
  if (normalized.kind !== "scenario")
    throw new Error("Expected a constructed retirement scenario.");
  return {
    ...input,
    scenario: normalized,
    scenarioDigest: payloadDigest("scenario", normalized),
    population,
    populationDigest,
  };
}

function summary(input: SimulationInput) {
  const result = simulate(input);
  const [replicate] = result.replicates;
  const final = replicate?.views.at(-1);
  if (!replicate || !final)
    throw new Error("Expected a retirement control result.");
  return {
    accounts: result.accounts,
    at: final.at,
    buckets: final.buckets,
    counts: replicate.counts,
    alternatives: final.metrics.alternatives.confirmedAccounts,
    continuity: result.policy.continuity,
    digests: {
      scenario: result.scenarioDigest,
      population: result.populationDigest,
      policy: result.policy.digest,
      capabilities: input.scenario.capabilities.digest,
    },
  };
}

export function retirementControls(historyAnchor: string | URL) {
  const planned = retirementInput("es256-retirement.yaml");
  const emergency = retirementInput("emergency.yaml", historyAnchor);
  if (emergency.policy.continuity !== "verified")
    throw new Error("The operator anchor does not match the emergency policy.");
  return {
    mathematicalExpectation: mathematicalExpectation(),
    exactConstructedCounts: {
      groups,
      planned: summary(constructed(planned)),
      emergency: summary(constructed(emergency)),
    },
    sampledCounts: {
      seed: planned.scenario.seed,
      drawVersion: planned.scenario.drawVersion,
      independentPrefix: independentPrefix(planned.population.accountTotal),
      planned: summary(planned),
      emergency: summary(emergency),
    },
  };
}

if (import.meta.main) {
  const [option, anchor, ...rest] = process.argv.slice(2);
  if (option !== "--history-anchor" || !anchor || rest.length) {
    process.stderr.write(
      "Usage: node examples/retirement-controls.ts --history-anchor PATH\n",
    );
    process.exitCode = 2;
  } else {
    process.stdout.write(
      `${JSON.stringify(retirementControls(anchor), null, 2)}\n`,
    );
  }
}
