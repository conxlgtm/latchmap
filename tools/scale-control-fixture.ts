import assert from "node:assert/strict";
import {
  independentPrefix,
  mathematicalExpectation,
  retirementInput,
} from "../examples/retirement-controls.ts";
import {
  decodeDocument,
  payloadDigest,
  validatePopulationDefinition,
} from "../packages/adapters/src/contracts/index.ts";
import type { PopulationMethod } from "../packages/core/src/population.ts";
import { winsDecision } from "../packages/simulator/src/draw.ts";
import {
  generatePopulation,
  populationSnapshot,
  type PopulationBundle,
  type PopulationRecord,
} from "../packages/simulator/src/generate.ts";
import type { SimulationResult } from "../packages/simulator/src/public-result.ts";

export type ControlStrategy = "planned" | "emergency";
export const fullScale = 1_000_000;
const compatible = "compatible";
const unsupported = "unsupported";

function scenarioDocument(value: unknown) {
  const scenario = decodeDocument(Buffer.from(JSON.stringify(value)));
  if (scenario.kind !== "scenario")
    throw new Error("Expected the fixed benchmark scenario");
  return scenario;
}
const cutoff = "2027-02-01T00:00:00.000Z";
const anchor = new URL(
  "../examples/retirement-control-emergency-anchor.json",
  import.meta.url,
);

export function scaleControlFixture(
  accounts: number,
  strategy: ControlStrategy,
  maxWallSeconds: number,
) {
  const base =
    strategy === "planned"
      ? retirementInput("es256-retirement.yaml")
      : retirementInput("emergency.yaml", anchor);
  const population = validatePopulationDefinition({
    ...base.population,
    accountTotal: accounts,
    strata: base.population.strata.map((row) => ({ ...row, count: accounts })),
  });
  const populationDigest = payloadDigest("population", population);
  const scenario = scenarioDocument({
    ...base.scenario,
    id: `scale-f2-${strategy}`,
    population: { ...base.scenario.population, digest: populationDigest },
    limits: {
      ...base.scenario.limits,
      maxAccounts: accounts,
      maxExecutedEvents: 125_000_000,
      maxWallSeconds,
    },
  });
  return {
    ...base,
    population,
    populationDigest,
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
  };
}

function exactGroups(accounts: number) {
  return {
    returns: Math.floor((accounts * 850_000) / fullScale),
    eligible: Math.floor((accounts * 637_500) / fullScale),
    target: Math.floor((accounts * 605_625) / fullScale),
    other: Math.floor((accounts * 236_625) / fullScale),
  };
}

export function scaleCohortFixture(accounts: number, fixed = false) {
  const base = scaleControlFixture(accounts, "planned", fixed ? 600 : 900);
  const { profile } = base.scenario.defaultProfile;
  if (
    profile.enrollment.mode !== "enabled" ||
    profile.activity.kind !== "oneOpportunity"
  )
    throw new Error("Expected the single-opportunity enrollment model");
  const baseline = {
    ...profile,
    enrollment: { ...profile.enrollment, compatibleBps: 0 },
    independentDirectBps: 0,
  };
  const [wave] = base.scenario.rollout;
  const [stratum] = base.population.strata;
  assert(wave?.action === "expand" && stratum !== undefined);
  const exact = fixed ? exactGroups(accounts) : undefined;
  const strata = [
    {
      id: compatible,
      profile: {
        ...baseline,
        enrollment: { ...baseline.enrollment, compatibleBps: 10_000 },
      },
    },
  ];
  if (fixed) {
    for (const [id, returnBps, compatibleBps, createBps] of [
      ["exact-absent", 0, 0, 0],
      ["exact-ineligible", 10_000, 0, 0],
      ["exact-incomplete", 10_000, 10_000, 0],
      ["exact-proved", 10_000, 10_000, 10_000],
    ] as const)
      strata.push({
        id,
        profile: {
          ...baseline,
          activity: { ...profile.activity, returnBps },
          enrollment: { ...baseline.enrollment, compatibleBps, createBps },
        },
      });
  }
  const scenario = scenarioDocument({
    ...base.scenario,
    id: fixed ? "scale-f2-constructed" : "scale-f2-resolved",
    defaultProfile: { id: unsupported, profile: baseline },
    strata: strata.map(({ id, profile }) => ({
      id,
      selector: { cohort: id },
      priority: 1,
      profile,
    })),
    rollout: [...strata.map(({ id }) => id), unsupported].map((stratum) => ({
      ...wave,
      stratum,
    })),
  });
  const input = {
    ...base,
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
  };
  const alternative: PopulationMethod = {
    id: "alternative",
    kind: "direct",
    status: "approved",
    assurance: stratum.assurance,
    independent: "yes",
    available: "yes",
    userVerified: true,
    phishingResistant: true,
    lastVerified: base.population.asOf,
    expiresAt: null,
    dependencyGroup: null,
    algorithms: [],
    factors: [],
  };
  const example = {
    ...base.population,
    accountTotal: 1,
    strata: [{ ...stratum, count: 1, methods: [alternative] }],
  };
  const first = generatePopulation(
    example,
    payloadDigest("population", example),
  ).next();
  assert(!first.done);
  const template = first.value;
  const templateMethod = template.methods[0];
  assert(templateMethod !== undefined);
  const method = templateMethod;
  const witnesses = template.evidence.filter(
    ({ subject }) => subject === method.method,
  );
  const alternatives =
    exact?.other ??
    (accounts === fullScale
      ? 599_215
      : independentPrefix(accounts).alternatives);
  const snapshot = populationSnapshot(base.population);
  const counts = {
    accounts,
    credentials: template.credentials.length * accounts,
    methods: alternatives,
    evidence:
      (template.evidence.length - witnesses.length) * accounts +
      witnesses.length * alternatives,
    sessions: 0,
  };
  return { input, snapshot, counts, bundles, records };

  function* bundles(): Generator<PopulationBundle> {
    for (const bundle of generatePopulation(
      base.population,
      base.populationDigest,
    )) {
      const { rp, account, deviceProfile } = bundle.account;
      let hasMethod: boolean;
      if (exact) {
        const ordinal = Number(account);
        hasMethod =
          ordinal >= exact.target && ordinal < exact.target + exact.other;
        bundle.account.cohort =
          ordinal < exact.target
            ? "exact-proved"
            : ordinal < exact.eligible
              ? "exact-incomplete"
              : ordinal < exact.returns
                ? "exact-ineligible"
                : "exact-absent";
      } else {
        const draw = { seed: scenario.seed, replicate: 0, rp, account };
        const supported = winsDecision(
          draw,
          { kind: "compatible", device: deviceProfile },
          7500,
        );
        hasMethod = winsDecision(draw, { kind: "alternative" }, 6000);
        bundle.account.cohort = supported ? compatible : unsupported;
      }
      if (hasMethod) {
        const subject = `${account}${method.method.slice(1)}`;
        const ids = witnesses.map((_, n) => `e-${subject}-${n}`);
        bundle.methods.push({
          ...method,
          account,
          method: subject,
          evidence: ids,
        });
        for (const witness of witnesses)
          bundle.evidence.push({
            ...witness,
            account,
            subject,
            id: `e-${account}${witness.id.slice(3)}`,
          });
      }
      yield bundle;
    }
  }

  function* records(): Generator<PopulationRecord> {
    for (const bundle of bundles()) {
      yield { table: "accounts", row: bundle.account };
      for (const row of bundle.credentials) yield { table: "credentials", row };
      for (const row of bundle.methods) yield { table: "methods", row };
      for (const row of bundle.evidence) yield { table: "evidence", row };
      for (const row of bundle.sessions) yield { table: "sessions", row };
    }
  }
}

export function checkScaleControl(
  result: SimulationResult,
  accounts: number,
  strategy: ControlStrategy | "constructed",
) {
  assert.equal(result.accounts, accounts);
  assert.equal(result.replicates.length, 1);
  const [run] = result.replicates;
  assert(run !== undefined);
  const final = run.views.at(-1);
  assert(final !== undefined);
  const baseline =
    accounts === fullScale
      ? {
          planned: { T: 605_147, O: 236_672, R: 0, N: 158_181, U: 0 },
          emergency: { T: 0, O: 599_215, R: 0, N: 400_785, U: 0 },
          alternatives: 599_215,
        }
      : independentPrefix(accounts);
  const exact = strategy === "constructed" ? exactGroups(accounts) : undefined;
  const fullExpectation =
    exact && accounts === fullScale ? mathematicalExpectation() : undefined;
  const expected =
    fullExpectation?.planned ??
    (exact
      ? {
          T: exact.target,
          O: exact.other,
          N: accounts - exact.target - exact.other,
          R: 0,
          U: 0,
        }
      : baseline[strategy === "emergency" ? "emergency" : "planned"]);
  assert.deepEqual(final.buckets, expected);
  assert.equal(
    final.metrics.alternatives.confirmedAccounts,
    exact?.other ?? baseline.alternatives,
  );
  assert.equal(run.counts.created, expected.T);
  assert.equal(run.counts.proved, expected.T);
  assert.equal(run.counts.retired, 0);
  if (exact) {
    assert.equal(
      run.counts.returns,
      fullExpectation?.stages.returns ?? exact.returns,
    );
    assert.equal(
      run.counts.offers,
      fullExpectation?.stages.compatibleReturners ?? exact.eligible,
    );
  }
  if (strategy !== "emergency") {
    const before = run.views.find(
      (row) => row.at === cutoff && row.phase === "before-boundary",
    );
    const after = run.views.find(
      (row) => row.at === cutoff && row.phase === "after-boundary",
    );
    assert.equal(before?.direct.yes, accounts);
    assert.deepEqual(after?.buckets, expected);
    assert.equal(
      run.views.filter(({ labels }) => labels.includes("daily")).length,
      32,
    );
  } else {
    assert.equal(result.policy.continuity, "verified");
    assert.equal(run.counts.offers, 0);
    const start = "2027-01-01T00:00:00.000Z";
    const [first] = run.views;
    assert.equal(result.start, start);
    assert(first !== undefined && first.labels.includes("policy-cutoff"));
    assert.equal(first.at, start);
    assert.equal(first.evaluatesAt, start);
    assert.equal(first.phase, "after-boundary");
    for (const view of run.views) {
      assert.deepEqual(
        view.buckets,
        expected,
        `Emergency result at ${view.at}`,
      );
      assert.deepEqual(view.direct, {
        yes: expected.O,
        no: expected.N,
        unknown: 0,
      });
    }
  }
  return final.buckets;
}
