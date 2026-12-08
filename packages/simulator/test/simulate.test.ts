import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import {
  assumedCohortPopulation,
  decodeDocument,
  normalizeInventory,
  payloadDigest,
  policyDigests,
  type ScenarioDocument,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import { expect, test } from "vitest";
import cohortExample from "../../../examples/cohort-marginals.json" with { type: "json" };
import cutoff from "../../../examples/cutoff.json" with { type: "json" };
import small from "../../../examples/population-small.json" with { type: "json" };
import scenarioSample from "../../../examples/scenario-small.json" with { type: "json" };
import capabilitySample from "../../../examples/simulation-capabilities.json" with { type: "json" };
import { generatePopulation } from "../src/generate.ts";
import type { SimulationResult, SimulationView } from "../src/public-result.ts";
import {
  checkTotalsScenario,
  materializePopulation,
  simulate,
  simulateInventory,
  simulateMeasured,
  simulateSyntheticStream,
  type SimulationInput,
} from "../src/simulate.ts";

const start = "2027-01-01T00:00:00.000Z";
const first = "2027-01-15T12:00:00.000Z";
const proven = "2027-01-15T12:01:00.000Z";
const cutoffAt = "2027-02-01T00:00:00.000Z";
const alias = "a14-target-overlap-0000000";
const template = small.strata.find((row) => row.id === "target-overlap");
if (!template) throw new Error("Missing known synthetic stratum");
const source = template.credentials.find((row) => row.alg === -7);
if (!source) throw new Error("Missing known synthetic source credential");
const catalogEntry = capabilitySample.entries[0];
if (!catalogEntry) throw new Error("Missing synthetic catalogue entry");

const baselineProfile = {
  ...scenarioSample.defaultProfile.profile,
  activity: { kind: "oneOpportunity", opportunityAt: first, returnBps: 10000 },
  enrollment: {
    ...scenarioSample.defaultProfile.profile.enrollment,
    compatibleBps: 10000,
    consentBps: 10000,
    createBps: 10000,
    commitBps: 10000,
    proveBps: 10000,
  },
  independentDirectBps: 0,
};

function fixture(
  options: {
    scenario?: Record<string, unknown>;
    profile?: unknown;
    population?: unknown;
    capabilities?: unknown;
    capabilityChanges?: readonly { at: string; asset: unknown }[];
    policy?: unknown;
    trace?: false;
  } = {},
): SimulationInput {
  const read = (value: unknown) =>
    decodeDocument(Buffer.from(JSON.stringify(value)));
  const bases = read(
    options.population ?? {
      ...small,
      accountTotal: 1,
      strata: [{ ...template, count: 1, credentials: [source], methods: [] }],
    },
  );
  const policy = read(options.policy ?? cutoff);
  if (bases.kind !== "population" || policy.kind !== "policy")
    throw new Error("Invalid simulation fixture kind");
  function capability(asset: unknown) {
    const doc = read(asset);
    if (doc.kind !== "capabilities")
      throw new Error("Invalid capability fixture kind");
    return {
      file: "context.json",
      digest: payloadDigest("capabilities", doc),
      kind: doc.kind,
      entries: doc.entries,
    };
  }
  const initial = capability(options.capabilities ?? capabilitySample);
  const later =
    options.capabilityChanges?.map(({ at, asset }) => ({
      at,
      ...capability(asset),
    })) ?? [];
  const populationDigest = payloadDigest("population", bases);
  const compiled = compilePolicy(policy, policyDigests);
  const scenario = read({
    ...scenarioSample,
    population: { file: "population.json", digest: populationDigest },
    policy: { file: "cutoff.json", digest: compiled.policyDigest },
    capabilities: {
      file: initial.file,
      digest: initial.digest,
      kind: initial.kind,
    },
    observe: [first, proven, cutoffAt],
    defaultProfile: {
      id: "baseline",
      profile: options.profile ?? baselineProfile,
    },
    strata: [],
    capabilityChanges: later.map(({ at, file, digest, kind }) => ({
      at,
      capabilities: { file, digest, kind },
    })),
    ...options.scenario,
  });
  if (scenario.kind !== "scenario") throw new Error("Unexpected fixture kind");
  return {
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
    population: bases,
    populationDigest,
    policy: compiled,
    capabilities: [initial, ...later],
    ...(options.trace === false ? {} : { traceAccount: alias }),
  };
}

function firstReplicate(result: SimulationResult) {
  const run = result.replicates[0];
  if (!run?.trace) throw new Error("Expected the requested synthetic trace");
  return { ...run, trace: run.trace };
}

function view(
  views: readonly SimulationView[],
  at: string,
  phase: SimulationView["phase"] = "observation",
) {
  const row = views.find(
    (candidate) => candidate.at === at && candidate.phase === phase,
  );
  if (!row) throw new Error(`Missing observation ${at} ${phase}`);
  return row;
}

test("authored inventory, lazy cohorts, and streams agree across replicates", async () => {
  const input = fixture({
    population: {
      ...small,
      identity: "decimal-ordinal",
      accountTotal: 2,
      strata: [{ ...template, count: 2, credentials: [source], methods: [] }],
    },
    scenario: { limits: { ...scenarioSample.limits, replicates: 2 } },
    trace: false,
  });
  const accounts = ["0", "1"].map((account) => ({
    rp: "demo",
    account,
    assurance: "standard",
    cohort: "target-overlap",
    activity: "active",
    lastActivity: "2026-12-31T23:59:00.000Z",
    deviceProfile: "device-d",
    environment: "synthetic-a",
    coverage: {
      credentials: "complete",
      alternatives: "complete",
      recovery: "complete",
    },
  }));
  const created = "2026-11-01T00:00:00.000Z";
  const verified = "2026-12-31T23:58:00.000Z";
  const credentials = ["0", "1"].map((account) => ({
    rp: "demo",
    account,
    credential: `${account}-c0000`,
    alg: -7,
    keyType: 2,
    curve: 1,
    state: "active",
    persisted: true,
    usable: "yes",
    createdAt: created,
    lastAssertion: verified,
    assurance: "standard",
    environment: "synthetic-a",
    evidence: [0, 1, 2, 3, 4].map((i) => `e-${account}-c0000-${i}`),
  }));
  const evidence = ["0", "1"].flatMap((account) =>
    [
      ["persist-credential", created, null],
      ["reachable-credential", start, null],
      ["assert", verified, input.populationDigest],
      ["user-verification", verified, input.populationDigest],
      ["phishing-resistance", verified, input.populationDigest],
    ].map(([claim, at, artifactDigest], i) => ({
      id: `e-${account}-c0000-${i}`,
      account,
      subject: `${account}-c0000`,
      claim,
      at,
      artifactDigest,
      class: "imported-account-fact",
      subtype: null,
      source: "synthetic",
      scope: { rp: "demo", alg: -7, environment: "synthetic-a" },
      expiresAt: null,
      outcome: "positive",
      confidence: "high",
      rationale: "Authored synthetic model input.",
    })),
  );
  const bytes = Buffer.from(
    JSON.stringify({
      kind: "inventory",
      schemaVersion: "1.0",
      snapshot: {
        asOf: start,
        scope: ["demo"],
        sourceClass: "synthetic",
        accountUniverse: 2,
        coverage: {
          accounts: "complete",
          credentials: "complete",
          methods: "complete",
          evidence: "complete",
          sessions: "unknown",
        },
        mappingRevision: "synthetic-1",
        aliasNamespace: "synthetic-small-v1",
      },
      accounts,
      credentials,
      methods: [],
      evidence,
      sessions: [],
    }),
  );
  const materializedPopulation = materializePopulation(
    input.population,
    input.populationDigest,
    decodeAccountInventory(bytes),
  );
  const measured = simulateMeasured(input);
  const cohort = measured.result;
  const bundles = () =>
    generatePopulation(input.population, input.populationDigest);
  expect(await simulateSyntheticStream(input, bundles)).toEqual(measured);
  const observations = cohort.replicates.reduce(
    (total, replicate) => total + replicate.views.length * 2,
    0,
  );
  // Each account runs six scheduled turns and ten policy transitions.
  expect(measured.events).toBe(observations + 2 * 2 * (6 + 10));
  const controller = new AbortController();
  function* interrupted() {
    let seen = 0;
    for (const bundle of bundles()) {
      if (++seen === 2) controller.abort(new Error("interrupted"));
      yield bundle;
    }
  }
  await expect(
    simulateSyntheticStream(input, interrupted, controller.signal),
  ).rejects.toThrow("interrupted");
  expect(simulate({ ...input, materializedPopulation })).toEqual(cohort);
  for (const { views } of cohort.replicates) {
    expect(view(views, start).buckets).toEqual({
      T: 0,
      O: 2,
      R: 0,
      N: 0,
      U: 0,
    });
    expect(view(views, first).pendingProof).toBe(2);
    expect(view(views, proven).buckets).toEqual({
      T: 2,
      O: 0,
      R: 0,
      N: 0,
      U: 0,
    });
    expect(view(views, cutoffAt, "after-boundary").buckets).toEqual({
      T: 2,
      O: 0,
      R: 0,
      N: 0,
      U: 0,
    });
  }
});

function snapshotFixture(
  included: number,
  declared: number | null,
  maxExecutedEvents = scenarioSample.limits.maxExecutedEvents,
) {
  const inventory = decodeAccountInventory(
    Buffer.from(
      JSON.stringify({
        kind: "inventory",
        schemaVersion: "1.0",
        snapshot: {
          asOf: start,
          scope: ["demo"],
          sourceClass: "authorized-export",
          accountUniverse: declared,
          coverage: {
            accounts: "partial",
            credentials: "partial",
            methods: "unknown",
            evidence: "unknown",
            sessions: "unknown",
          },
          mappingRevision: "test-1",
          aliasNamespace: "test-1",
        },
        accounts: Array.from({ length: included }, (_, index) => ({
          rp: "demo",
          account: `private-${included - index}`,
          assurance: "standard",
          coverage: "inherit",
        })),
        credentials: [],
        methods: [],
        evidence: [],
        sessions: [],
      }),
    ),
  );
  const populationDigest = normalizeInventory(
    structuredClone(inventory),
  ).digest();
  const { scenario, scenarioDigest, policy, capabilities } = fixture({
    trace: false,
    profile: {
      activity: { kind: "never" },
      enrollment: { mode: "disabled" },
      recovery: { mode: "disabled" },
      independentDirectBps: 0,
      dependence: "explicitIndependentDraws",
    },
    scenario: {
      strategy: { kind: "no-change" },
      rollout: [],
      population: {
        kind: "inventory",
        file: "snapshot.json",
        digest: populationDigest,
      },
      limits: { ...scenarioSample.limits, maxAccounts: 2, maxExecutedEvents },
      goal: { ...scenarioSample.goal, basisPoints: 0 },
    },
  });
  return {
    scenario,
    scenarioDigest,
    policy,
    capabilities,
    inventory,
    populationDigest,
  };
}

test("a frozen partial roster uses only included rows and does not pass a full-roster goal", () => {
  const input = snapshotFixture(2, 3);
  const result = simulateInventory(input);

  expect(JSON.stringify(result)).not.toContain("private-");
  expect(result.sourceClass).toBe("authorized-export");
  expect(result.population).toEqual({
    included: 2,
    declared: 3,
    omitted: 1,
    coverage: "partial",
  });
  for (const { counts, views, goal } of result.replicates) {
    expect(views[0]?.buckets).toEqual({ T: 0, O: 0, R: 0, N: 0, U: 2 });
    expect(views[0]?.metrics.targetCoverage).toMatchObject({
      denominator: 2,
      numerator: 0,
      unknownOutcomes: 2,
    });
    expect(counts).toMatchObject({
      returns: 0,
      offers: 0,
      created: 0,
      proved: 0,
    });
    expect(goal).toMatchObject({
      first: { status: "unknown" },
      sustained: { status: "unknown" },
      reason: "INCOMPLETE_ACCOUNT_ROSTER",
    });
  }
  const inventory = {
    ...input.inventory,
    snapshot: { ...input.inventory.snapshot, accountUniverse: 4 },
  };
  expect(() => simulateInventory({ ...input, inventory })).toThrow(
    "SIMULATION_ARTIFACT_MISMATCH",
  );
  expect(() => simulateInventory(snapshotFixture(2, 3, 1))).toThrow(
    "SIMULATION_EVENT_LIMIT",
  );
});

test("an empty snapshot with an unknown universe has no rate or account traversal", () => {
  const result = simulateInventory(snapshotFixture(0, null, 1));
  expect(result.population).toEqual({
    included: 0,
    declared: null,
    omitted: null,
    coverage: "partial",
  });
  expect(result.replicates[0]?.views[0]?.metrics.targetCoverage).toMatchObject({
    denominator: 0,
    numerator: 0,
    unknownOutcomes: 0,
  });
  expect(result.replicates[0]?.goal).toMatchObject({
    first: { status: "unknown" },
    sustained: { status: "unknown" },
  });
});

test("totals validation checks unused profiles, policy bindings, and capabilities", () => {
  const input = snapshotFixture(0, null);
  const strategy = {
    kind: "deadline-driven",
    campaign: "read-only",
    cutoff: cutoffAt,
    lateEnrollment: "disabled",
  } satisfies ScenarioDocument["strategy"];
  const scenario: ScenarioDocument = {
    ...input.scenario,
    population: { ...input.scenario.population, kind: "provider-totals" },
    strategy,
    rollout: [
      { action: "expand", stratum: "baseline", at: start, basisPoints: 0 },
    ],
  };
  const totals = (doc: ScenarioDocument) => ({
    ...input,
    scenario: doc,
    scenarioDigest: payloadDigest("scenario", doc),
    rp: "demo",
    asOf: start,
  });
  expect(() =>
    checkTotalsScenario(
      totals({
        ...scenario,
        strategy: { ...strategy, cutoff: first },
      }),
    ),
  ).toThrow("SIMULATION_ARTIFACT_MISMATCH");
  expect(() =>
    checkTotalsScenario({ ...totals(scenario), capabilities: [] }),
  ).toThrow("SIMULATION_ARTIFACT_MISMATCH");
  expect(() =>
    checkTotalsScenario(
      totals({
        ...scenario,
        strata: [
          {
            id: "unmatched",
            priority: 1,
            selector: { cohort: "missing" },
            profile: {
              ...scenario.defaultProfile.profile,
              independentDirectBps: 1,
            },
          },
        ],
      }),
    ),
  ).toThrow("SIMULATION_FROZEN_REQUIRED");
});

test.each([
  [20, { both: 20, "left-only": 40, "right-only": 40, neither: 0 }],
  [60, { both: 60, "left-only": 0, "right-only": 0, neither: 40 }],
] as const)(
  "overlap assumption %i changes outcomes without changing reported margins",
  (overlap, counts) => {
    const input = decodeDocument(Buffer.from(JSON.stringify(cohortExample)));
    if (input.kind !== "cohort-marginals")
      throw new Error("Missing marginal fixture");
    const [profile] = validatePopulationDefinition({
      ...small,
      accountTotal: 1,
      strata: [{ ...template, count: 1, credentials: [source], methods: [] }],
    }).strata;
    if (!profile) throw new Error("Missing cohort profile");
    const population = assumedCohortPopulation(input, {
      aliasNamespace: "assumed-overlap",
      left: "can-return",
      right: "compatible-device",
      overlap,
      profiles: {
        both: profile,
        "left-only": profile,
        "right-only": profile,
        neither: profile,
      },
    });
    const runInput = fixture({
      population,
      profile: {
        ...baselineProfile,
        activity: { kind: "never" },
        enrollment: { mode: "disabled" },
      },
      scenario: {
        limits: {
          ...scenarioSample.limits,
          maxAccounts: 100,
          maxExecutedEvents: 100_000,
        },
        rollout: [
          {
            action: "expand",
            at: start,
            stratum: "both",
            basisPoints: 10_000,
          },
        ],
        strata: [
          {
            id: "both",
            priority: 1,
            selector: { cohort: "both" },
            profile: baselineProfile,
          },
        ],
      },
      trace: false,
    });
    const simulation = simulate(runInput);
    expect(simulation.analysis.populationAllocation).toMatchObject({
      kind: "assumed-pair-overlap",
      marginalsDigest: payloadDigest("cohort-marginals", input),
      left: { accounts: 60 },
      right: { accounts: 60 },
      relation: "unmeasured",
      reportedSource: "synthetic",
      bounds: { min: 20, max: 60 },
      overlap,
      counts,
    });
    const views = simulation.replicates[0]?.views;
    if (!views) throw new Error("No modeled views");
    expect(view(views, cutoffAt, "after-boundary").buckets).toEqual({
      T: overlap,
      O: 0,
      R: 0,
      N: 100 - overlap,
      U: 0,
    });
    const invalid = {
      ...population,
      allocation: { ...population.allocation, overlap: 19 },
    };
    expect(() => decodeDocument(Buffer.from(JSON.stringify(invalid)))).toThrow(
      expect.objectContaining({
        code: "INVALID_COHORT_ALLOCATION",
        path: "/allocation/overlap",
      }),
    );
    const left = population.strata.find(({ id }) => id === "both");
    const sibling = population.strata.find(({ id }) => id !== "both");
    if (!left || !sibling) throw new Error("Missing nonempty cells");
    expect(() =>
      validatePopulationDefinition({
        ...population,
        strata: population.strata.map((row) =>
          row === left
            ? { ...row, count: row.count + 1 }
            : row === sibling
              ? { ...row, count: row.count - 1 }
              : row,
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_COHORT_ALLOCATION" }));
    const allocation = population.allocation;
    if (!allocation) throw new Error("Missing source report");
    const forged = {
      ...population,
      allocation: {
        ...allocation,
        report: {
          ...allocation.report,
          sourceClass: "authorized-aggregate" as const,
        },
      },
    };
    const populationDigest = payloadDigest("population", forged);
    const scenario = {
      ...runInput.scenario,
      population: {
        ...runInput.scenario.population,
        digest: populationDigest,
      },
    };
    const digestFailure = {
      code: "COHORT_MARGINALS_DIGEST_MISMATCH",
      path: "/allocation/marginalsDigest",
    };
    expect(() => decodeDocument(Buffer.from(JSON.stringify(forged)))).toThrow(
      expect.objectContaining(digestFailure),
    );
    expect(() =>
      simulate({
        ...runInput,
        population: forged,
        populationDigest,
        scenario,
        scenarioDigest: payloadDigest("scenario", scenario),
      }),
    ).toThrow(expect.objectContaining(digestFailure));
  },
);

test("stores a pending key first, then proves it, and keeps modeled evidence out of the input", () => {
  const input = fixture();
  const original = JSON.stringify(input.population);
  const result = simulate(input);
  const run = firstReplicate(result);
  expect(result).toMatchObject({
    basis: "modeled",
    sourceClass: "synthetic",
    accounts: 1,
    strategy: "opportunistic",
  });
  expect(view(run.views, start).buckets).toEqual({
    T: 0,
    O: 1,
    R: 0,
    N: 0,
    U: 0,
  });
  expect(view(run.views, first)).toMatchObject({
    buckets: { T: 0, O: 1 },
    pendingProof: 1,
  });
  expect(view(run.views, proven)).toMatchObject({
    buckets: { T: 1, O: 0 },
    pendingProof: 0,
  });
  const startMetrics = view(run.views, start).metrics;
  expect(startMetrics).toMatchObject({
    included: 1,
    targetCoverage: { numerator: 0, denominator: 1, unknownOutcomes: 0 },
    retireNow: { buckets: { N: 1 } },
    transitions: { O: { N: 1 } },
    directLoss: { certain: 1, possible: 0, withoutDirect: { min: 1, max: 1 } },
    qualifyingVerification: { importedSyntheticPaths: 1, modeledPaths: 0 },
  });
  expect(startMetrics.reasons.retireNow).toContainEqual({
    code: "REFUSED_ALGORITHM",
    status: "no",
    accounts: 1,
  });
  const completion = view(run.views, proven);
  expect(completion.metrics).toMatchObject({
    activity: { recentlyActive: 1, device: { supported: 1 } },
    targetCoverage: { numerator: 1, denominator: 1, unknownOutcomes: 0 },
    targetPaths: {
      existing: 0,
      modeledReplacements: 1,
      both: 0,
      accountsWithFirstNewProof: 1,
      mappedReplacementRows: 1,
      distinctMappedSources: 1,
    },
    campaign: {
      alreadyTarget: 0,
      newlyQualified: 1,
      netTargetChange: 1,
      gainsRetainedUnderRefusal: { numerator: 1, denominator: 1 },
    },
    qualifyingVerification: { importedSyntheticPaths: 0, modeledPaths: 2 },
  });
  expect(completion.progress).toMatchObject({ persisted: 1, proved: 1 });
  expect(view(run.views, first).progress).toMatchObject({
    persisted: 1,
    proved: 0,
  });
  for (const point of run.views) {
    expect(
      Object.values(point.buckets).reduce((total, value) => total + value, 0),
    ).toBe(1);
    expect(
      Object.values(point.metrics.retireNow.buckets).reduce(
        (total, value) => total + value,
        0,
      ),
    ).toBe(1);
    expect(
      Object.values(point.metrics.active.current.buckets).reduce(
        (total, value) => total + value,
        0,
      ),
    ).toBe(point.metrics.activity.recentlyActive);
    expect(
      Object.values(point.metrics.transitions)
        .flatMap((row) => Object.values(row))
        .reduce((total, value) => total + value, 0),
    ).toBe(1);
  }
  expect(view(run.views, cutoffAt, "after-boundary").buckets.T).toBe(1);
  expect(run.counts).toEqual({
    returns: 1,
    offers: 1,
    consented: 1,
    created: 1,
    persisted: 1,
    proved: 1,
    retired: 0,
    censored: 0,
  });
  expect(
    run.trace.events.filter(({ reason }) =>
      [
        "CREATION_OFFERED",
        "REGISTRATION_STORED_PENDING",
        "PROOF_STORED",
      ].includes(reason),
    ),
  ).toMatchObject([
    { at: first, reason: "CREATION_OFFERED" },
    { at: first, reason: "REGISTRATION_STORED_PENDING" },
    { at: proven, reason: "PROOF_STORED" },
  ]);
  expect(JSON.stringify(input.population)).toBe(original);
});

test("the noon cutoff reconciles the paired view before the boundary and the actual view after it", () => {
  const noon = "2027-02-01T12:00:00.000Z";
  const run = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...baselineProfile,
          activity: { kind: "never" },
          enrollment: { mode: "disabled" },
        },
        policy: {
          ...cutoff,
          revisions: cutoff.revisions.map((row) =>
            row.id === "r2" ? { ...row, effective: noon } : row,
          ),
        },
        scenario: {
          strategy: { kind: "no-change" },
          rollout: [],
          observe: [noon],
        },
      }),
    ),
  );
  const before = view(run.views, noon, "before-boundary");
  const after = view(run.views, noon, "after-boundary");
  expect(before.evaluatesAt).toBe("2027-02-01T11:59:59.999Z");
  expect(before.metrics).toMatchObject({
    transitions: { O: { N: 1 } },
    directLoss: { certain: 1 },
    sources: {
      registered: 1,
      allowedByPolicy: { yes: 1 },
      reachability: { yes: 1 },
      solelyDependent: 1,
    },
  });
  expect(after.metrics).toMatchObject({
    transitions: { N: { N: 1 } },
    directLoss: { certain: 0, alreadyWithoutDirect: 1 },
    campaign: { baselineTransitions: { O: { N: 1 } } },
    sources: {
      registered: 1,
      allowedByPolicy: { no: 1 },
      reachability: { yes: 1 },
      solelyDependent: 0,
    },
  });
});

test("first target coverage attainment remains distinct from sustained attainment after proof expires", () => {
  const ageMs = 15 * 86_400_000;
  const run = firstReplicate(
    simulate(
      fixture({
        policy: {
          ...cutoff,
          profiles: cutoff.profiles.map((profile) => ({
            ...profile,
            requirements: {
              ...profile.requirements,
              authenticate: {
                ...profile.requirements.authenticate,
                maxAgeMs: ageMs,
              },
            },
          })),
        },
        scenario: {
          goal: {
            metric: "targetCoverage",
            basisPoints: 10000,
            denominator: "snapshotAccounts",
          },
        },
      }),
    ),
  );
  expect(run.goal.first).toEqual({
    status: "reached",
    at: proven,
    phase: "observation",
    earlierUncertain: false,
  });
  expect(run.goal.sustained.status).toBe("not-reached-by-end");
  expect(view(run.views, cutoffAt).metrics.targetCoverage).toMatchObject({
    numerator: 0,
    denominator: 1,
    unknownOutcomes: 0,
  });
  expect(view(run.views, cutoffAt).metrics.targetPaths).toMatchObject({
    accountsWithFirstNewProof: 1,
    modeledReplacements: 0,
  });
});

test("a restored existing target and a newly proved replacement share one account bucket", () => {
  const initial = cutoff.revisions[0];
  const final = cutoff.revisions[1];
  const existing = template.credentials.find((row) => row.alg === -257);
  if (!initial || !final || !existing)
    throw new Error("Missing the known policies and existing target");
  const run = firstReplicate(
    simulate(
      fixture({
        population: {
          ...small,
          accountTotal: 1,
          strata: [
            {
              ...template,
              count: 1,
              credentials: [source, existing],
              methods: [],
            },
          ],
        },
        policy: {
          ...cutoff,
          revisions: [
            { ...initial, authenticate: [-7] },
            { ...initial, id: "restore-target", effective: proven },
            final,
          ],
        },
      }),
    ),
  );
  expect(
    view(run.views, proven, "after-boundary").metrics.targetPaths,
  ).toMatchObject({
    existing: 1,
    modeledReplacements: 0,
    both: 0,
  });
  expect(view(run.views, proven)).toMatchObject({
    buckets: { T: 1, O: 0 },
    metrics: {
      targetCoverage: { numerator: 1, denominator: 1 },
      targetPaths: {
        existing: 1,
        modeledReplacements: 1,
        both: 1,
        accountsWithFirstNewProof: 1,
      },
    },
  });
});

test("a zero population has no denominator or goal attainment", () => {
  const [run] = simulate(
    fixture({
      population: { ...small, accountTotal: 0, strata: [] },
      trace: false,
    }),
  ).replicates;
  expect(run?.views[0]?.metrics).toMatchObject({
    included: 0,
    targetCoverage: {
      numerator: 0,
      denominator: 0,
      unknownOutcomes: 0,
      reason: "zero-denominator",
    },
    campaign: {
      campaignSuccess: { denominator: 0, reason: "zero-denominator" },
    },
  });
  expect(run?.goal).toMatchObject({
    first: { status: "unknown" },
    sustained: { status: "unknown" },
  });
  expect(run?.activity.peaks).toEqual({
    returningAccounts: null,
    promptedAccounts: null,
    offers: null,
  });
});

test("sole fallback and campaign exclusion require the relevant evidence, not every list", () => {
  const [method] = template.methods;
  const target = template.credentials.find((row) => row.alg === -257);
  if (!method || !target) throw new Error("Missing synthetic proof fixtures");
  const base = {
    ...template,
    count: 1,
    credentials: [],
    methods: [method],
    coverage: {
      ...template.coverage,
      credentials: "complete",
      alternatives: "complete",
    },
  };
  const partialCredentials = { ...base.coverage, credentials: "partial" };
  const [run] = simulate(
    fixture({
      population: {
        ...small,
        accountTotal: 6,
        strata: [
          { ...base, id: "sole" },
          { ...base, id: "two", methods: [method, { ...method, id: "other" }] },
          {
            ...base,
            id: "unresolved",
            methods: [
              method,
              {
                ...method,
                id: "other",
                lastVerified: null,
                userVerified: null,
                phishingResistant: null,
              },
            ],
          },
          {
            ...base,
            id: "partial",
            coverage: { ...base.coverage, alternatives: "partial" },
          },
          {
            ...base,
            id: "already-target",
            credentials: [target],
            methods: [],
            coverage: partialCredentials,
          },
          {
            ...base,
            id: "unknown-source",
            methods: [],
            coverage: partialCredentials,
          },
        ],
      },
      scenario: { strategy: { kind: "no-change" }, rollout: [] },
      trace: false,
    }),
  ).replicates;
  expect(run?.views[0]?.metrics).toMatchObject({
    included: 6,
    alternatives: { confirmedAccounts: 4, onlyConfirmedDirect: 1 },
    campaign: {
      alreadyTarget: 1,
      excluded: 5,
      unknownEligibility: 1,
      campaignSuccess: { denominator: 0, reason: "zero-denominator" },
    },
  });
});

test.each([
  ["complete", 0],
  ["partial", 1],
] as const)(
  "uncertain source dependence accounts for %s direct method coverage",
  (alternatives, possible) => {
    const [run] = simulate(
      fixture({
        population: {
          ...small,
          accountTotal: 1,
          strata: [
            {
              ...template,
              count: 1,
              credentials: [],
              methods: [],
              coverage: {
                ...template.coverage,
                credentials: "complete",
                alternatives,
                recovery: "partial",
              },
            },
          ],
        },
        scenario: { strategy: { kind: "no-change" }, rollout: [] },
        trace: false,
      }),
    ).replicates;
    expect(run?.views[0]).toMatchObject({
      buckets: { U: 1 },
      metrics: {
        retireNow: { buckets: { U: 1 } },
        directLoss: { certain: 0, possible },
        sources: { registered: 0, uncertainDependence: possible },
      },
    });
  },
);

test("neither zero returns nor the no-change strategy can start enrollment", () => {
  const zero = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...baselineProfile,
          activity: { ...baselineProfile.activity, returnBps: 0 },
        },
      }),
    ),
  );
  const unchanged = firstReplicate(
    simulate(
      fixture({ scenario: { strategy: { kind: "no-change" }, rollout: [] } }),
    ),
  );
  expect(zero.counts).toMatchObject({ returns: 0, offers: 0, proved: 0 });
  expect(unchanged.counts).toMatchObject({ returns: 1, offers: 0, proved: 0 });
  for (const run of [zero, unchanged]) {
    expect(view(run.views, cutoffAt, "before-boundary").buckets.O).toBe(1);
    expect(view(run.views, cutoffAt, "after-boundary").buckets.N).toBe(1);
  }
});

test("no-change keeps known empty accounts distinct from unresolved evidence", () => {
  const run = firstReplicate(
    simulate(
      fixture({
        population: small,
        scenario: { strategy: { kind: "no-change" }, rollout: [] },
      }),
    ),
  );
  expect(view(run.views, start).buckets).toEqual({
    T: 2,
    O: 1,
    R: 0,
    N: 1,
    U: 2,
  });
  expect(view(run.views, cutoffAt, "after-boundary").buckets).toEqual({
    T: 2,
    O: 0,
    R: 0,
    N: 2,
    U: 2,
  });
});

test("a qualifying return can refresh an accepted non-source credential without starting a campaign", () => {
  const observed = "2027-01-01T00:02:00.000Z";
  const policy = {
    ...cutoff,
    revisions: cutoff.revisions.map((revision) => ({
      ...revision,
      authenticate: [...revision.authenticate, -35],
    })),
    profiles: cutoff.profiles.map((entry) => ({
      ...entry,
      requirements: {
        ...entry.requirements,
        authenticate: { ...entry.requirements.authenticate, maxAgeMs: 120_000 },
      },
    })),
  };
  const population = {
    ...small,
    accountTotal: 1,
    strata: [
      {
        ...template,
        count: 1,
        methods: [],
        lastActivity: "2026-12-31T23:59:30Z",
        credentials: [
          {
            ...source,
            alg: -35,
            curve: 2,
            lastAssertion: "2026-12-31T23:59:30Z",
          },
        ],
      },
    ],
  };
  const run = firstReplicate(
    simulate(
      fixture({
        scenario: {
          strategy: { kind: "no-change" },
          rollout: [],
          observe: [observed],
        },
        profile: {
          ...baselineProfile,
          activity: {
            ...baselineProfile.activity,
            opportunityAt: "2027-01-01T00:00:30.000Z",
          },
        },
        population,
        policy,
      }),
    ),
  );
  expect(run.counts).toMatchObject({ returns: 1, offers: 0 });
  expect(view(run.views, observed).buckets.O).toBe(1);
});

test("a proof at the exact cutoff cannot use the refused source as authority", () => {
  const returnAt = "2027-01-31T23:59:00.000Z";
  const run = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...baselineProfile,
          activity: { ...baselineProfile.activity, opportunityAt: returnAt },
        },
      }),
    ),
  );
  expect(view(run.views, cutoffAt, "before-boundary")).toMatchObject({
    evaluatesAt: "2027-01-31T23:59:59.999Z",
    buckets: { O: 1 },
    pendingProof: 1,
  });
  expect(view(run.views, cutoffAt, "after-boundary")).toMatchObject({
    buckets: { N: 1 },
    pendingProof: 1,
  });
  expect(view(run.views, cutoffAt)).toMatchObject({
    buckets: { N: 1, T: 0 },
    pendingProof: 1,
  });
  expect(run.counts).toMatchObject({ persisted: 1, proved: 0, retired: 0 });
  expect(
    run.trace.events.some(
      ({ at, event, reason }) =>
        at === cutoffAt &&
        event === "issue-proof" &&
        reason.startsWith("PROOF_AUTHORIZER_"),
    ),
  ).toBe(true);
  const returned = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...baselineProfile,
          activity: { ...baselineProfile.activity, opportunityAt: cutoffAt },
        },
      }),
    ),
  );
  expect(returned.counts).toMatchObject({ returns: 1, offers: 0, created: 0 });
  expect(view(returned.views, cutoffAt).buckets.N).toBe(1);
});

test("proof at the exclusive end stays censored and pending at the last observation", () => {
  const run = firstReplicate(
    simulate(fixture({ scenario: { endExclusive: proven, observe: [first] } })),
  );
  const end = view(run.views, "2027-01-15T12:00:59.999Z");
  expect(end).toMatchObject({
    labels: ["horizon"],
    buckets: { O: 1, T: 0 },
    pendingProof: 1,
  });
  expect(run.counts).toMatchObject({ persisted: 1, proved: 0, censored: 1 });
  expect(run.views.some(({ at }) => at >= proven)).toBe(false);
});

test("the scheduled return wins its phase tie with an earlier queued retry", () => {
  const retryAt = "2027-01-15T12:00:01.000Z";
  // Independent SHA-256 prefixes for slot 0, attempts 0 and 1 cross the 5000 bps boundary in opposite directions.
  const run = firstReplicate(
    simulate(
      fixture({
        scenario: {
          seed: "phase14-retry",
          retry: {
            enrollment: { mode: "bounded", maxAttempts: 2, cooldownSeconds: 1 },
            recovery: { mode: "disabled" },
          },
        },
        profile: {
          ...baselineProfile,
          activity: {
            kind: "schedule",
            opportunities: [first, retryAt],
            returnBps: 10000,
          },
          enrollment: { ...baselineProfile.enrollment, createBps: 5000 },
        },
      }),
    ),
  );
  expect(run.counts).toMatchObject({
    returns: 2,
    offers: 2,
    consented: 2,
    created: 1,
    persisted: 1,
    proved: 1,
  });
  expect(run.activity.days).toContainEqual(
    expect.objectContaining({
      day: "2027-01-15",
      returnEvents: 2,
      returningAccounts: 1,
      offers: 2,
      promptedAccounts: 1,
    }),
  );
  expect(
    run.trace.events.filter(
      ({ at, event }) =>
        at === retryAt && (event === "return" || event === "offer"),
    ),
  ).toMatchObject([
    { event: "return" },
    { event: "offer", reason: "CREATION_OFFERED" },
    { event: "offer", reason: "ATTEMPT_NOT_AVAILABLE" },
  ]);
});

test.each([
  [{ consentBps: 0 }, { enrollmentRefusals: 1 }, [0, 0, 0, 0]],
  [{ abandonBps: 10000 }, { abandonedPrompts: 1 }, [1, 0, 0, 0]],
  [{ createBps: 0 }, { creationFailures: 1 }, [1, 0, 0, 0]],
  [
    { commitBps: 0 },
    { registrationCommitFailures: 1, uncommittedDeviceCreations: 1 },
    [1, 1, 0, 0],
  ],
  [{ proveBps: 0 }, { proofFailures: 1 }, [1, 1, 1, 1]],
  [
    { secondaryDeviceAvailabilityBps: 0 },
    { secondaryDeviceUnavailable: 1 },
    [1, 1, 1, 1],
  ],
] as const)(
  "operational failure %j preserves the legacy path and publishes no target proof",
  (rates, faults, [consented, created, persisted, pendingProof]) => {
    const enrollment = { ...baselineProfile.enrollment, ...rates };
    const run = firstReplicate(
      simulate(fixture({ profile: { ...baselineProfile, enrollment } })),
    );
    expect(view(run.views, proven)).toMatchObject({
      buckets: { T: 0, O: 1 },
      pendingProof,
    });
    expect(run.counts).toMatchObject({
      offers: 1,
      consented,
      created,
      persisted,
      proved: 0,
      retired: 0,
    });
    expect(run.faults).toMatchObject(faults);
  },
);

test("an explicit local overwrite cannot preserve the only source authority", () => {
  const run = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...baselineProfile,
          enrollment: {
            ...baselineProfile.enrollment,
            unsafeCounterfactual: { localOverwriteBps: 10000 },
          },
        },
      }),
    ),
  );
  expect(view(run.views, first).buckets).toMatchObject({ T: 0, O: 0, N: 1 });
  expect(run.counts).toMatchObject({
    created: 1,
    persisted: 0,
    proved: 0,
    retired: 0,
  });
  expect(run.faults).toMatchObject({
    localSourceLosses: 1,
    uncommittedDeviceCreations: 1,
    registrationCommitFailures: 0,
  });
});

test("delayed visibility leaves proof pending until the modeled secondary device is available", () => {
  const visible = "2027-01-15T12:03:00.000Z";
  const run = firstReplicate(
    simulate(
      fixture({
        scenario: { observe: [first, proven, visible, cutoffAt] },
        profile: {
          ...baselineProfile,
          enrollment: {
            ...baselineProfile.enrollment,
            secondaryDeviceAvailabilityBps: 10000,
            visibilityDelaySeconds: 180,
            abandonBps: 0,
            unsafeCounterfactual: { localOverwriteBps: 0 },
          },
        },
      }),
    ),
  );
  expect(view(run.views, proven)).toMatchObject({
    buckets: { T: 0, O: 1 },
    pendingProof: 1,
  });
  expect(view(run.views, visible)).toMatchObject({
    buckets: { T: 1, O: 0 },
    pendingProof: 0,
  });
  expect(run.faults).toMatchObject({
    visibilityWaits: 1,
    localSourceLosses: 0,
    abandonedPrompts: 0,
    secondaryDeviceUnavailable: 0,
  });
});

test("a delayed commit fails at outage start and a bounded retry succeeds after its exclusive end", () => {
  const outageStart = "2027-01-15T12:00:01.000Z";
  const outageEnd = "2027-01-15T12:00:02.000Z";
  const retriedCommit = "2027-01-15T12:00:03.000Z";
  const run = firstReplicate(
    simulate(
      fixture({
        scenario: {
          observe: [first, outageStart, outageEnd, retriedCommit, cutoffAt],
          retry: {
            enrollment: { mode: "bounded", maxAttempts: 2, cooldownSeconds: 1 },
            recovery: { mode: "disabled" },
          },
          outages: [
            {
              id: "write-stop",
              kind: "sharedInterval",
              affected: "commit",
              strata: ["baseline"],
              start: outageStart,
              endExclusive: outageEnd,
            },
          ],
        },
        profile: {
          ...baselineProfile,
          enrollment: { ...baselineProfile.enrollment, commitDelaySeconds: 1 },
        },
      }),
    ),
  );
  expect(view(run.views, outageStart).pendingProof).toBe(0);
  expect(view(run.views, retriedCommit).pendingProof).toBe(1);
  expect(run.faults).toMatchObject({
    registrationCommitFailures: 1,
    uncommittedDeviceCreations: 1,
    stageOutages: { commit: 1 },
  });
  expect(run.counts).toMatchObject({ created: 2, persisted: 1, proved: 1 });
  expect(run.trace.events).toContainEqual({
    at: outageStart,
    phase: "commit",
    event: "commit",
    reason: "SHARED_STAGE_OUTAGE",
  });
});

const cutoffForRecovery = "2027-01-03T00:00:00.000Z";
const recoveryContact = "2027-01-03T00:00:01.000Z";
const recoveryResult = "2027-01-03T00:00:02.000Z";
const alternateMethod = template.methods[0];
if (!alternateMethod) throw new Error("Missing synthetic independent method");
const recoveryProfile = {
  activity: { kind: "never" },
  enrollment: { mode: "disabled" },
  recovery: {
    mode: "enabled",
    eligibleBps: 10000,
    contactBps: 10000,
    completeBps: 10000,
    contactDelaySeconds: 1,
    completionDelaySeconds: 1,
  },
  independentDirectBps: 0,
  dependence: "explicitIndependentDraws",
};

function recoveryInput(
  options: {
    rates?: Partial<typeof recoveryProfile.recovery>;
    expiresAt?: string;
    directExpiresAt?: string;
    extraObservation?: string;
    dormant?: boolean;
    outage?: boolean;
  } = {},
) {
  const help = {
    ...alternateMethod,
    kind: "recovery",
    expiresAt: options.expiresAt ?? null,
  };
  const active = {
    ...template,
    count: 1,
    credentials: options.directExpiresAt ? [] : [source],
    methods: options.directExpiresAt
      ? [
          {
            ...alternateMethod,
            id: "dated-direct",
            expiresAt: options.directExpiresAt,
          },
          help,
        ]
      : [help],
  };
  const standby = { ...active, id: "standby", activity: "dormant" };
  return fixture({
    profile: {
      ...recoveryProfile,
      recovery: { ...recoveryProfile.recovery, ...options.rates },
    },
    policy: {
      ...cutoff,
      revisions: cutoff.revisions.map((row) =>
        row.id === "r2" ? { ...row, effective: cutoffForRecovery } : row,
      ),
    },
    population: {
      ...small,
      accountTotal: options.dormant ? 2 : 1,
      strata: options.dormant ? [active, standby] : [active],
    },
    scenario: {
      observe: [
        ...(options.extraObservation ? [options.extraObservation] : []),
        cutoffForRecovery,
        recoveryContact,
        recoveryResult,
      ],
      strategy: { kind: "no-change" },
      rollout: [],
      ...(options.dormant
        ? {
            strata: [
              {
                id: "standby",
                priority: 1,
                selector: { cohort: "standby" },
                profile: {
                  ...recoveryProfile,
                  recovery: { ...recoveryProfile.recovery, contactBps: 0 },
                },
              },
            ],
          }
        : {}),
      ...(options.outage
        ? {
            retry: {
              enrollment: { mode: "disabled" },
              recovery: { mode: "bounded", maxAttempts: 2, cooldownSeconds: 1 },
            },
            outages: [
              {
                id: "help-stalled",
                kind: "sharedInterval",
                affected: "recovery-complete",
                strata: ["baseline"],
                start: "2027-01-02T23:59:59.000Z",
                endExclusive: "2027-01-03T00:00:03.000Z",
              },
            ],
            capacity: {
              kind: "dailyBacklog",
              unit: "recoveryCase",
              initialBacklog: 0,
              casesPerDay: 1,
            },
          }
        : {}),
    },
  });
}

test("modeled recovery needs include dormant accounts, and repeated contacts do not inflate distinct arrivals", () => {
  const result = firstReplicate(
    simulate(recoveryInput({ dormant: true, outage: true })),
  );
  expect(result.recoveryWorkload).toMatchObject({
    accountsWithRecoveryModel: 2,
    totals: {
      firstNeeds: 2,
      firstContacts: 1,
      repeatContacts: 1,
      attempts: 2,
      failedAttempts: 1,
      completed: 1,
      unresolvedAtHorizon: 1,
    },
    peaks: {
      firstContacts: { day: "2027-01-03", count: 1 },
      attempts: { day: "2027-01-03", count: 2 },
    },
  });
  expect(result.recoveryWorkload?.capacity?.days).toContainEqual(
    expect.objectContaining({
      day: "2027-01-03",
      arrivals: 1,
      served: 1,
      carryover: 0,
    }),
  );
  expect(
    view(result.views, cutoffForRecovery, "after-boundary").buckets,
  ).toMatchObject({ R: 2, T: 0, O: 0 });
  expect(view(result.views, recoveryContact).direct).toEqual({
    yes: 0,
    no: 2,
    unknown: 0,
  });
  expect(result.counts).toMatchObject({
    offers: 0,
    persisted: 0,
    proved: 0,
    retired: 0,
  });
  expect(result.trace.events).toContainEqual({
    at: recoveryContact,
    phase: "opportunity",
    event: "recovery-contact",
    reason: "RECOVERY_PENDING",
  });
  expect(result.trace.events).toContainEqual({
    at: "2027-01-03T00:00:04.000Z",
    phase: "opportunity",
    event: "recovery-complete",
    reason: "MODELED_INDEPENDENT_RECOVERY_COMPLETED",
  });
});

test("adding an intermediate report observation does not start recovery sooner", () => {
  const expires = "2027-01-02T12:00:00.000Z";
  const basic = firstReplicate(
    simulate(recoveryInput({ directExpiresAt: expires })),
  );
  const detailed = firstReplicate(
    simulate(
      recoveryInput({
        directExpiresAt: expires,
        extraObservation: expires,
      }),
    ),
  );
  expect(view(detailed.views, expires).direct).toEqual({
    yes: 0,
    no: 1,
    unknown: 0,
  });
  expect(detailed.recoveryWorkload).toEqual(basic.recoveryWorkload);
  expect(detailed.recoveryWorkload?.peaks.firstContacts).toEqual({
    day: "2027-01-03",
    count: 1,
  });
});

test.each([
  [{ eligibleBps: 0 }, undefined, [1, 0, 0]],
  [{ contactBps: 0 }, undefined, [0, 0, 0]],
  [{ completeBps: 0 }, undefined, [1, 1, 1]],
  [{}, recoveryResult, [1, 1, 1]],
] as const)(
  "does not complete recovery from missing modeled outcome or current authority: %j",
  (rates, expiresAt, [firstContacts, attempts, failedAttempts]) => {
    const result = firstReplicate(
      simulate(recoveryInput({ rates, ...(expiresAt ? { expiresAt } : {}) })),
    );
    expect(result.recoveryWorkload?.totals).toMatchObject({
      firstNeeds: 1,
      firstContacts,
      attempts,
      failedAttempts,
      completed: 0,
      unresolvedAtHorizon: 1,
    });
    expect(result.counts.proved).toBe(0);
  },
);

test.each([
  { entries: [], expected: "DEVICE_SUPPORT_CHANGED" },
  {
    entries: [
      { ...catalogEntry, id: "target-only", operation: "assert", peer: null },
    ],
    expected: "AUTHORITY_DEVICE_CHANGED",
  },
])(
  "withholds proof when scoped support changes: $expected",
  ({ entries, expected }) => {
    const run = firstReplicate(
      simulate(
        fixture({
          capabilityChanges: [
            {
              at: "2027-01-15T12:00:30.000Z",
              asset: { ...capabilitySample, revision: "removed", entries },
            },
          ],
        }),
      ),
    );
    expect(view(run.views, proven)).toMatchObject({
      buckets: { T: 0, O: 1 },
      pendingProof: 1,
    });
    expect(run.counts).toMatchObject({ persisted: 1, proved: 0, retired: 0 });
    expect(
      run.trace.events.some(
        ({ event, reason }) => event === "proof" && reason === expected,
      ),
    ).toBe(true);
  },
);

test("a return selects the currently supported source when both credentials still qualify for sign-in", () => {
  const second = {
    ...catalogEntry,
    id: "second-source-template",
    peer: { ...catalogEntry.peer, alg: -9 },
  };
  const input = fixture({
    population: {
      ...small,
      accountTotal: 1,
      strata: [
        {
          ...template,
          count: 1,
          methods: [],
          credentials: [
            { ...source, id: "first-source" },
            { ...source, id: "second-source", alg: -9 },
          ],
        },
      ],
    },
    policy: {
      ...cutoff,
      sources: [-7, -9],
      revisions: cutoff.revisions.map((revision) => ({
        ...revision,
        deprecatedForRegistration: [-7, -9],
        authenticate: revision.authenticate.includes(-7)
          ? [...revision.authenticate, -9]
          : revision.authenticate,
      })),
    },
    capabilities: { ...capabilitySample, entries: [catalogEntry, second] },
    capabilityChanges: [
      {
        at: first,
        asset: {
          ...capabilitySample,
          revision: "only-second",
          entries: [second],
        },
      },
    ],
  });
  const result = firstReplicate(simulate(input));
  expect(result.counts).toMatchObject({ offers: 1, persisted: 1, proved: 1 });
  expect(view(result.views, proven).buckets.T).toBe(1);
});

test("only a separately consented, independently authorized modeled retirement proceeds", () => {
  const returnAt = "2027-01-01T00:01:00.000Z";
  const profile = {
    ...baselineProfile,
    activity: { ...baselineProfile.activity, opportunityAt: returnAt },
    enrollment: { ...baselineProfile.enrollment, retirementConsentBps: 10000 },
  };
  const cap = {
    ...capabilitySample,
    entries: [
      catalogEntry,
      {
        ...catalogEntry,
        id: "unaffected-device-key",
        alg: -35,
        operation: "assert",
        key: { type: "EC2", curve: "P-384" },
        peer: null,
      },
    ],
  };
  const policy = {
    ...cutoff,
    revisions: cutoff.revisions.map((revision) => ({
      ...revision,
      authenticate: [...revision.authenticate, -35],
    })),
  };
  function population(independentAuthority: boolean) {
    return {
      ...small,
      accountTotal: 1,
      strata: [
        {
          ...template,
          count: 1,
          methods: [],
          credentials: [
            source,
            {
              ...source,
              id: "independent",
              alg: -35,
              curve: 2,
              independentAuthority,
              lastAssertion: "2026-12-31T23:59:00Z",
            },
          ],
        },
      ],
    };
  }
  const permitted = firstReplicate(
    simulate(
      fixture({
        profile,
        capabilities: cap,
        policy,
        population: population(true),
      }),
    ),
  );
  expect(permitted.counts).toMatchObject({ proved: 1, retired: 1 });
  const missing = firstReplicate(
    simulate(
      fixture({
        profile,
        capabilities: cap,
        policy,
        population: population(false),
      }),
    ),
  );
  expect(missing.counts).toMatchObject({ proved: 1, retired: 0 });
  const declined = firstReplicate(
    simulate(
      fixture({
        profile: {
          ...profile,
          enrollment: { ...profile.enrollment, retirementConsentBps: 0 },
        },
        capabilities: cap,
        policy,
        population: population(true),
      }),
    ),
  );
  expect(declined.counts).toMatchObject({ proved: 1, retired: 0 });
});

test("rejects unbound artifacts, a missing deadline policy, interruption, and event exhaustion", () => {
  const input = fixture();
  expect(() =>
    simulate({ ...input, populationDigest: "0".repeat(64) }),
  ).toThrow("SIMULATION_ARTIFACT_MISMATCH");
  expect(() =>
    simulate({
      ...input,
      population: { ...input.population, aliasNamespace: "different-snapshot" },
    }),
  ).toThrow("SIMULATION_ARTIFACT_MISMATCH");
  expect(() => simulate({ ...input, capabilities: [] })).toThrow(
    "CAPABILITY_DIGEST_MISMATCH",
  );
  expect(() =>
    simulate(
      fixture({
        scenario: {
          strategy: {
            kind: "deadline-driven",
            campaign: "deadline",
            cutoff: first,
            lateEnrollment: "disabled",
          },
        },
      }),
    ),
  ).toThrow("SIMULATION_DEADLINE_NOT_ENFORCED");
  const limits: ScenarioDocument["limits"] = {
    ...input.scenario.limits,
    maxExecutedEvents: 8,
  };
  expect(() =>
    simulate(
      fixture({ scenario: { observe: [first], endExclusive: proven, limits } }),
    ),
  ).toThrow("SIMULATION_EVENT_LIMIT");
  expect(() =>
    simulate(input, AbortSignal.abort(new Error("CONTROLLED_INTERRUPT"))),
  ).toThrow("CONTROLLED_INTERRUPT");
  expect(() =>
    simulate(
      fixture({
        trace: false,
        scenario: {
          endExclusive: "2027-01-01T01:00:00.000Z",
          observe: [start],
          granularity: { kind: "fixedBins", seconds: 1 },
          limits: { ...input.scenario.limits, replicates: 16 },
        },
        profile: {
          ...baselineProfile,
          activity: { kind: "never" },
          enrollment: { mode: "disabled" },
        },
      }),
    ),
  ).toThrow("SIMULATION_VIEW_LIMIT");
  expect(() =>
    simulate(
      fixture({
        scenario: { limits: { ...input.scenario.limits, replicates: 2 } },
      }),
    ),
  ).toThrow("SIMULATION_TRACE_REPLICATE_REQUIRED");
});
