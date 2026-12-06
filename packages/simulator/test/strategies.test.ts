import { readFileSync } from "node:fs";
import {
  decodeDocument,
  payloadDigest,
  policyDigests,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import { expect, test } from "vitest";
import anchor from "../../../examples/strategies/emergency-anchor.json" with { type: "json" };
import emergencyPolicy from "../../../examples/strategies/emergency-policy.json" with { type: "json" };
import plannedPolicy from "../../../examples/strategies/planned-policy.json" with { type: "json" };
import type { SimulationResult, SimulationView } from "../src/public-result.ts";
import { simulate, type SimulationInput } from "../src/simulate.ts";

type Strategy = SimulationResult["strategy"];
const start = "2027-01-01T00:00:00.000Z";
const cutoff = "2027-01-03T00:00:00.000Z";
const hold = "2027-01-02T00:00:00.000Z";
const horizon = "2027-01-03T23:59:59.999Z";
const resumed = "2027-01-02T12:00:00.000Z";
const dormant = "a07-dormant-0000000";
const independent = "a11-independent-0000000";
const read = (file: string) =>
  decodeDocument(
    readFileSync(
      new URL(`../../../examples/strategies/${file}`, import.meta.url),
    ),
  );

function inputs(kind: Strategy, verify = true): SimulationInput {
  const scenario = read(`${kind}.json`);
  if (scenario.kind !== "scenario")
    throw new Error("Expected bundled scenario");
  const population = read(scenario.population.file);
  const policy = read(scenario.policy.file);
  const capabilities = read(scenario.capabilities.file);
  if (
    population.kind !== "population" ||
    policy.kind !== "policy" ||
    capabilities.kind !== "capabilities"
  )
    throw new Error("Incomplete bundled scenario");
  return {
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
    population,
    populationDigest: payloadDigest("population", population),
    policy: compilePolicy(
      policy,
      policyDigests,
      kind === "emergency" && verify ? anchor : undefined,
    ),
    capabilities: [
      {
        kind: "capabilities",
        digest: payloadDigest("capabilities", capabilities),
        entries: capabilities.entries,
      },
    ],
  };
}

function run(input: SimulationInput) {
  const [replicate] = simulate({
    ...input,
    scenarioDigest: payloadDigest("scenario", input.scenario),
  }).replicates;
  if (!replicate) throw new Error("Expected one replicate");
  return replicate;
}

function view(
  views: readonly SimulationView[],
  at: string,
  phase: SimulationView["phase"] = "observation",
) {
  const row = views.find((row) => row.at === at && row.phase === phase);
  if (!row) throw new Error(`Missing observation ${at} ${phase}`);
  return row;
}

// Four routine accounts can return early, two return only at the cutoff, one
// has unaffected authority, and one has a target enrolled by the old key.
// Independent RFC 8785/SHA-256 replay admits routine ordinals 0 and 3 at 20%.
test.each([
  ["opportunistic", cutoff, [5, 1, 2], [5, 1, 2]],
  ["phased", cutoff, [3, 1, 4], [3, 1, 4]],
  ["deadline-driven", cutoff, [5, 1, 2], [6, 0, 2]],
  ["emergency", start, [0, 1, 7], [1, 0, 7]],
  ["no-change", cutoff, [1, 1, 6], [1, 1, 6]],
] as const)(
  "%s compares one shared population at policy boundary and horizon",
  (kind, boundary, immediate, final) => {
    const input = inputs(kind);
    const history = run(input);
    function expectAccounts(row: SimulationView, [T, O, N]: readonly number[]) {
      expect(row.buckets).toEqual({ T, O, N, R: 0, U: 0 });
    }
    expect(input.population.accountTotal).toBe(8);
    expect(input.populationDigest).toBe(
      "32d13864238e5cfb4740b4c20f91673a096355c7931e1c900e16a567b1ac1d6d",
    );
    expectAccounts(view(history.views, boundary, "after-boundary"), immediate);
    expectAccounts(view(history.views, horizon), final);
  },
);

test("the deadline takes effect before dormant return; only the separate qualified actor enrolls", () => {
  const input = inputs("deadline-driven");
  const stranded = run({ ...input, traceAccount: dormant });
  expect(view(stranded.views, cutoff, "before-boundary").buckets).toMatchObject(
    { O: 3, N: 0 },
  );
  expect(view(stranded.views, cutoff, "after-boundary").buckets).toMatchObject({
    O: 1,
    N: 2,
  });
  expect(stranded.trace?.events).toContainEqual({
    at: cutoff,
    phase: "opportunity",
    event: "return",
    reason: "NO_QUALIFYING_SOURCE_RETURN",
  });
  expect(stranded.trace?.events).not.toContainEqual(
    expect.objectContaining({ reason: "CREATION_OFFERED" }),
  );
  const allowed = run({ ...input, traceAccount: independent });
  expect(view(allowed.views, cutoff, "after-boundary").pendingProof).toBe(0);
  expect(view(allowed.views, cutoff).pendingProof).toBe(1);
  expect(allowed.trace?.events).toContainEqual(
    expect.objectContaining({
      reason: "PROOF_STORED",
      at: "2027-01-03T00:01:00.000Z",
    }),
  );
  const disabled: SimulationInput = {
    ...input,
    scenario: {
      ...input.scenario,
      strategy: {
        kind: "deadline-driven",
        campaign: "shared-strategy",
        cutoff,
        lateEnrollment: "disabled",
      },
    },
  };
  expect(() => simulate(disabled)).toThrow("SIMULATION_ARTIFACT_MISMATCH");
  const noLate = run(disabled);
  expect(view(noLate.views, horizon).buckets).toMatchObject({
    T: 5,
    O: 1,
    N: 2,
  });
});

test("a cutoff-spanning commit outage leaves separate modeled device loss and uncommitted storage", () => {
  const input = inputs("deadline-driven");
  const result = run({
    ...input,
    traceAccount: independent,
    scenario: {
      ...input.scenario,
      strata: input.scenario.strata.map((row) => {
        const { enrollment } = row.profile;
        return row.id === "independent-wave" && enrollment.mode === "enabled"
          ? {
              ...row,
              profile: {
                ...row.profile,
                enrollment: {
                  ...enrollment,
                  unsafeCounterfactual: { localOverwriteBps: 10000 },
                },
              },
            }
          : row;
      }),
      outages: [
        {
          id: "commit-unavailable",
          kind: "sharedInterval",
          affected: "commit",
          strata: ["independent-wave"],
          start: "2027-01-02T23:59:59.000Z",
          endExclusive: "2027-01-03T00:00:01.000Z",
        },
      ],
    },
  });
  expect(result.faults).toMatchObject({
    localSourceLosses: 1,
    registrationCommitFailures: 1,
    uncommittedDeviceCreations: 1,
    stageOutages: { commit: 1 },
  });
  expect(result.counts).toMatchObject({
    created: 5,
    persisted: 4,
    proved: 4,
    retired: 0,
  });
  expect(view(result.views, cutoff, "after-boundary").buckets).toMatchObject({
    T: 5,
    O: 1,
    N: 2,
  });
  expect(view(result.views, horizon).buckets).toMatchObject({
    T: 5,
    O: 1,
    N: 2,
  });
  expect(
    result.trace?.events
      .filter(
        ({ at, reason }) =>
          at === cutoff &&
          [
            "COUNTERFACTUAL_SOURCE_OVERWRITE",
            "SHARED_STAGE_OUTAGE",
            "REGISTRATION_STORAGE_FAILED",
          ].includes(reason),
      )
      .map(({ reason }) => reason),
  ).toEqual([
    "COUNTERFACTUAL_SOURCE_OVERWRITE",
    "SHARED_STAGE_OUTAGE",
    "REGISTRATION_STORAGE_FAILED",
  ]);
});

test("incident exposure counts sessions separately and never lets a distrusted session authorize enrollment", () => {
  const input = inputs("emergency");
  const result = run({ ...input, traceAccount: dormant });
  expect(view(result.views, start, "after-boundary").sessionImpact).toEqual({
    unaffected: 0,
    blocked: 7,
    review: 2,
    expired: 0,
    accountsWithoutInventory: 0,
  });
  expect(result.trace?.events).toContainEqual(
    expect.objectContaining({
      reason: "INDEPENDENT_AUTHORITY_REQUIRED",
      at: cutoff,
    }),
  );
  expect(result.trace?.events).not.toContainEqual(
    expect.objectContaining({ reason: "CREATION_OFFERED" }),
  );
  const unverified = run(inputs("emergency", false));
  expect(view(unverified.views, horizon).buckets).toMatchObject({
    T: 0,
    N: 7,
    U: 1,
  });
  expect(unverified.counts.persisted).toBe(0);
});

test("keeps unknown session inventory separate and expires known rows at the exact boundary", () => {
  const input = inputs("emergency");
  const { strata, ...base } = input.population;
  const population = {
    ...base,
    strata: strata.map((row) => {
      if (row.id === "independent") {
        const { sessions, ...withoutInventory } = row;
        if (sessions?.length !== 0)
          throw new Error("Expected a known empty inventory");
        return withoutInventory;
      }
      if (row.id === "dormant")
        return {
          ...row,
          sessions: row.sessions?.map((session) => ({
            ...session,
            until: cutoff,
          })),
        };
      return row;
    }),
  };
  const populationDigest = payloadDigest("population", population);
  const result = run({
    ...input,
    population,
    populationDigest,
    scenario: {
      ...input.scenario,
      population: { ...input.scenario.population, digest: populationDigest },
    },
  });
  expect(
    view(result.views, start, "after-boundary").sessionImpact,
  ).toMatchObject({
    blocked: 7,
    expired: 0,
    accountsWithoutInventory: 1,
  });
  expect(view(result.views, cutoff).sessionImpact).toEqual({
    blocked: 5,
    unaffected: 0,
    expired: 2,
    review: 2,
    accountsWithoutInventory: 1,
  });
});

test("refuses oversized lineage projections before expanding a valid population", () => {
  const input = inputs("no-change");
  const group = input.population.strata[0];
  const source = group?.credentials[0];
  if (!group || !source || source.createdAt === null)
    throw new Error("Expected dated source fixture");
  const at = source.createdAt;
  function chained(
    n: number,
    count: number,
    replicates: number,
  ): SimulationInput {
    const raw = {
      ...input.population,
      accountTotal: count,
      strata: [
        {
          ...group,
          count,
          sessions: [],
          credentials: Array.from({ length: n }, (_, i) => ({
            ...source,
            id: `row-${i}`,
            ...(i === 0
              ? {}
              : {
                  authority: {
                    kind: "credential",
                    credential: `row-${i - 1}`,
                    at,
                  },
                }),
          })),
        },
      ],
    };
    const population = decodeDocument(Buffer.from(JSON.stringify(raw)));
    if (population.kind !== "population")
      throw new Error("Expected valid population");
    const digest = payloadDigest("population", population);
    const scenario = {
      ...input.scenario,
      population: { ...input.scenario.population, digest },
      limits: {
        ...input.scenario.limits,
        maxAccounts: count,
        maxExecutedEvents: 100_000_000,
        replicates,
      },
    };
    return {
      ...input,
      population,
      populationDigest: digest,
      scenario,
      scenarioDigest: payloadDigest("scenario", scenario),
    };
  }
  // 91 rows expand to 4,095 ancestor links; the 92nd adds 91.
  expect(simulate(chained(91, 1, 1)).replicates[0]?.views[0]?.buckets.T).toBe(
    0,
  );
  expect(() => simulate(chained(92, 1, 1))).toThrow("SIMULATION_LINEAGE_LIMIT");
  // The per-account projection fits, but the twenty replicates do not.
  expect(() => simulate(chained(91, 128, 20))).toThrow(
    "SIMULATION_LINEAGE_LIMIT",
  );
});

test("a reviewed expansion retains the earlier cohort, while a hold does not acquire new members", () => {
  const input = inputs("phased");
  const held = run(input);
  const continuation = {
    kind: "reviewed-schedule",
    review: "second-wave-review",
  } as const;
  const expandedInput = {
    ...input,
    scenario: {
      ...input.scenario,
      rollout: [
        ...input.scenario.rollout,
        {
          action: "resume",
          at: resumed,
          stratum: "routine-wave",
          basisPoints: 4500,
          continuation,
        } as const,
      ],
    },
  };
  const expanded = run(expandedInput);
  expect(
    held.waves.filter(({ stratum }) => stratum === "routine-wave"),
  ).toMatchObject([
    {
      action: "expand",
      basisPoints: 2000,
      pausePrompts: false,
      stratumAccounts: 4,
      admittedAccounts: 2,
      threshold: { numerator: 1, total: 8, result: "not-met" },
    },
    {
      action: "hold",
      basisPoints: 2000,
      pausePrompts: true,
      stratumAccounts: 4,
      admittedAccounts: 2,
      threshold: { numerator: 3, total: 8, result: "not-met" },
    },
  ]);
  expect(held.firstFailedWave).toBe(0);
  expect(expanded.waves.at(-1)).toMatchObject({
    action: "resume",
    continuation,
    stratumAccounts: 4,
    admittedAccounts: 3,
  });
  function offerAccounts(input: SimulationInput, at?: string) {
    return [0, 1, 2, 3].filter((i) =>
      run({
        ...input,
        traceAccount: `a07-routine-000000${i}`,
      }).trace?.events.some(
        (event) =>
          event.reason === "CREATION_OFFERED" &&
          (at === undefined || event.at <= at),
      ),
    );
  }
  expect(offerAccounts(input)).toEqual([0, 3]);
  expect(offerAccounts(expandedInput, hold)).toEqual([0, 3]);
  expect(offerAccounts(expandedInput)).toEqual([0, 1, 3]);
});

test("a prompt pause blocks a queued retry without stopping a pending proof", () => {
  const input = inputs("phased");
  const beforeHold = "2027-01-01T23:59:30.000Z";
  function withStage(createBps: number) {
    return {
      ...input,
      scenario: {
        ...input.scenario,
        retry: {
          ...input.scenario.retry,
          enrollment: {
            mode: "bounded",
            maxAttempts: 2,
            cooldownSeconds: 60,
          } as const,
        },
        strata: input.scenario.strata.map((row) =>
          row.id !== "routine-wave" || row.profile.enrollment.mode !== "enabled"
            ? row
            : {
                ...row,
                profile: {
                  ...row.profile,
                  activity: {
                    kind: "oneOpportunity",
                    opportunityAt: beforeHold,
                    returnBps: 10000,
                  } as const,
                  enrollment: { ...row.profile.enrollment, createBps },
                },
              },
        ),
      },
      traceAccount: "a07-routine-0000000",
    };
  }
  const retry = run(withStage(0));
  expect(retry.counts).toMatchObject({ offers: 2, consented: 2, created: 0 });
  expect(retry.trace?.events).toContainEqual({
    at: "2027-01-02T00:00:30.000Z",
    phase: "authority",
    event: "rollout",
    reason: "ROLLOUT_PROMPTS_PAUSED",
  });
  const pending = run(withStage(10000));
  expect(view(pending.views, hold).pendingProof).toBe(2);
  expect(pending.trace?.events).toContainEqual(
    expect.objectContaining({
      at: "2027-01-02T00:00:30.000Z",
      reason: "PROOF_STORED",
    }),
  );
});

test("ordinary rollback restores trusted active rows; a revision cannot clear incident distrust", () => {
  const input = inputs("no-change");
  const revision = plannedPolicy.revisions[0];
  if (!revision) throw new Error("Missing baseline revision");
  const rollback = {
    ...revision,
    id: "rollback",
    effective: resumed.replace("01-02", "01-03"),
  };
  const read = (value: unknown) =>
    decodeDocument(Buffer.from(JSON.stringify(value)));
  const policy = read({
    ...plannedPolicy,
    revisions: [...plannedPolicy.revisions, rollback],
  });
  if (policy.kind !== "policy")
    throw new Error("Missing planned rollback policy");
  const compiled = compilePolicy(policy, policyDigests);
  const result = run({
    ...input,
    policy: compiled,
    scenario: {
      ...input.scenario,
      policy: { ...input.scenario.policy, digest: compiled.policyDigest },
    },
  });
  expect(view(result.views, cutoff, "after-boundary").buckets.N).toBe(6);
  expect(view(result.views, horizon).buckets).toMatchObject({
    T: 1,
    O: 7,
    N: 0,
  });
  expect(() =>
    read({
      ...emergencyPolicy,
      revisions: [...emergencyPolicy.revisions, rollback],
    }),
  ).toThrow(expect.objectContaining({ code: "POLICY_CONFLICT" }));
});
