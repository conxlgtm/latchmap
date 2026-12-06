import {
  decodeDocument,
  payloadDigest,
  policyDigests,
  type ScenarioGridDocument,
} from "../packages/adapters/src/contracts/index.ts";
import { compilePolicy } from "../packages/policy/src/compile.ts";
import { simulateExperiment } from "../packages/simulator/src/experiment.ts";
import type { SimulationInput } from "../packages/simulator/src/simulate.ts";
import cutoff from "./cutoff.json" with { type: "json" };
import populationExample from "./population-small.json" with { type: "json" };
import scenarioExample from "./scenario-small.json" with { type: "json" };
import capabilityExample from "./simulation-capabilities.json" with { type: "json" };

const decode = (value: unknown) =>
  decodeDocument(Buffer.from(JSON.stringify(value)));

export function sensitivityExample() {
  const initial = decode(populationExample);
  const capability = decode(capabilityExample);
  const policyDocument = decode(cutoff);
  const baseline = decode(scenarioExample);
  if (
    initial.kind !== "population" ||
    capability.kind !== "capabilities" ||
    policyDocument.kind !== "policy" ||
    baseline.kind !== "scenario"
  )
    throw new Error("Invalid synthetic experiment assets");
  const template = initial.strata.find(({ id }) => id === "target-overlap");
  if (!template) throw new Error("Missing synthetic account template");
  const population = decode({
    ...initial,
    identity: "decimal-ordinal",
    accountTotal: 6,
    strata: [
      {
        ...template,
        count: 6,
        credentials: template.credentials.filter(({ alg }) => alg === -7),
        methods: [],
      },
    ],
  });
  if (population.kind !== "population")
    throw new Error("Invalid synthetic experiment population");
  const populationDigest = payloadDigest("population", population);
  const catalogueDigest = payloadDigest("capabilities", capability);
  const capabilities = [
    {
      kind: capability.kind,
      digest: catalogueDigest,
      entries: capability.entries,
    },
  ];
  const planned = compilePolicy(policyDocument, policyDigests);
  const time = "2027-01-15T12:00:00.000Z";
  const proofAt = "2027-01-15T12:01:00.000Z";
  const cutoffAt = "2027-02-01T00:00:00.000Z";
  const earlier = compilePolicy(
    {
      ...policyDocument,
      revisions: policyDocument.revisions.map((row) =>
        row.id === "r2" ? { ...row, effective: time } : row,
      ),
    },
    policyDigests,
  );
  const enrollment = baseline.defaultProfile.profile.enrollment;
  if (enrollment.mode !== "enabled")
    throw new Error("Missing synthetic enrollment profile");
  const certain = { ...enrollment, compatibleBps: 10_000, createBps: 10_000 };
  const stress = {
    ...certain,
    compatibleBps: 8_000,
    commitBps: 9_000,
    proveBps: 8_000,
    unsafeCounterfactual: { localOverwriteBps: 1_000 },
  };
  const scenariosByFile = new Map<string, SimulationInput>();
  const scenario = (
    id: string,
    returnBps: number,
    early = false,
    stressed = false,
  ) => {
    const policy = early ? earlier : planned;
    const document = decode({
      ...baseline,
      id,
      population: { file: "six-accounts.json", digest: populationDigest },
      policy: {
        file: early ? "early-cutoff.json" : "cutoff.json",
        digest: policy.policyDigest,
      },
      capabilities: {
        kind: capability.kind,
        file: "simulation-capabilities.json",
        digest: catalogueDigest,
      },
      observe: [time, proofAt, cutoffAt],
      strategy: early
        ? {
            kind: "deadline-driven",
            campaign: "small-planned",
            cutoff: time,
            lateEnrollment: "disabled",
          }
        : baseline.strategy,
      goal: { ...baseline.goal, basisPoints: 5_000 },
      strata: [],
      defaultProfile: {
        id: baseline.defaultProfile.id,
        profile: {
          activity: { kind: "oneOpportunity", opportunityAt: time, returnBps },
          enrollment: stressed ? stress : certain,
          recovery: stressed
            ? {
                mode: "enabled",
                eligibleBps: 5_000,
                contactBps: 6_000,
                completeBps: 9_000,
                contactDelaySeconds: 60,
                completionDelaySeconds: 60,
              }
            : { mode: "disabled" },
          independentDirectBps: 0,
          dependence: "explicitIndependentDraws",
        },
      },
    });
    if (document.kind !== "scenario")
      throw new Error("Invalid synthetic experiment scenario");
    const file = `${id}.json`;
    const digest = payloadDigest("scenario", document);
    scenariosByFile.set(file, {
      scenario: document,
      scenarioDigest: digest,
      population,
      populationDigest,
      policy,
      capabilities,
    });
    return { file, digest };
  };
  const grid: ScenarioGridDocument = {
    kind: "scenario-grid",
    schemaVersion: "1.0",
    id: "six-account-sensitivity",
    seeds: Array.from(
      { length: 20 },
      (_, i) => `return-${String(i + 1).padStart(2, "0")}`,
    ),
    settings: [
      { id: "low", control: scenario("no-return", 0) },
      {
        id: "central",
        control: scenario("seeded-return", 5_000),
        variant: scenario("earlier-cutoff", 5_000, true),
      },
      { id: "high", control: scenario("certain-return", 10_000) },
      {
        id: "joint-stress",
        control: scenario("joint-stress", 7_000, false, true),
      },
    ],
    limits: {
      maxRuns: 100,
      maxAccountRuns: 600,
      maxExecutedEvents: 250_000,
      maxWallSeconds: 30,
    },
  };
  return { grid, scenariosByFile };
}

if (import.meta.main) {
  const { grid, scenariosByFile } = sensitivityExample();
  process.stdout.write(
    `${JSON.stringify(simulateExperiment(grid, scenariosByFile))}\n`,
  );
}
