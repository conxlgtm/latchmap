import { deepStrictEqual, ok } from "node:assert/strict";
import {
  decodeDocument,
  payloadDigest,
  policyDigests,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import { expect, test } from "vitest";
import cutoffPolicy from "../../../examples/cutoff.json" with { type: "json" };
import populationFixture from "../../../examples/population-small.json" with { type: "json" };
import scenarioFixture from "../../../examples/scenario-small.json" with { type: "json" };
import capabilityFixture from "../../../examples/simulation-capabilities.json" with { type: "json" };
import incidentFixture from "../../../examples/strategies/emergency-policy.json" with { type: "json" };
import { simulate, type SimulationInput } from "../src/simulate.ts";

const boundary = Date.parse("2027-01-03T00:00:00Z");
const date = (offset: number) => new Date(boundary + offset).toISOString();
const decode = (value: unknown) =>
  decodeDocument(Buffer.from(JSON.stringify(value)));
const second = 1000;
const truth = ["yes", "no", "unknown"] as const;
type Truth = (typeof truth)[number];
type Recovery = Truth | "address-only";
type Policy = "ordinary" | "incident";
type Campaign = "deadline" | "opportunistic" | "none" | "emergency";
type Outcome = "pass" | "fail" | "outage";
type Playback = {
  arrival: number;
  commitDelay?: number;
  consent?: false;
  create?: "fail";
  commit?: Outcome;
  proof?: Outcome;
};
type Action = { offset: number; reason: string };
type Effect =
  "returns" | "offers" | "consented" | "created" | "persisted" | "proved";

// C7/F3: one candidate. A failed write can retry the attempt. A failed proof
// can retry the assertion on the same pending row. Neither failure grants access.
function reference(
  policy: Policy,
  sourceRows: number,
  play: Playback,
  campaign: Campaign,
) {
  const actions: Action[] = [];
  const effects: Record<Effect, number[]> = {
    returns: [],
    offers: [],
    consented: [],
    created: [],
    persisted: [],
    proved: [],
  };
  const note = (offset: number, reason: string) =>
    actions.push({ offset, reason });
  const { arrival, commitDelay = 0 } = play;
  const sourceAvailable = sourceRows > 0 && arrival < 0;
  effects.returns.push(arrival);
  note(
    arrival,
    sourceAvailable
      ? "QUALIFYING_CREDENTIAL_RETURN"
      : "NO_QUALIFYING_SOURCE_RETURN",
  );
  if (!sourceAvailable || campaign === "none" || campaign === "emergency")
    return { actions, effects };

  function refuseAtBoundary(at: number) {
    if (at < 0 || campaign !== "deadline") return false;
    note(at, "CAMPAIGN_ENROLLMENT_DISABLED");
    return true;
  }
  function prove(at: number, mayRetry: boolean, outcome: Outcome) {
    if (refuseAtBoundary(at)) return;
    if (outcome === "pass") {
      if (policy === "incident" && at >= 0) {
        note(at, "PROOF_AUTHORIZER_DISTRUSTED_KEY");
        return;
      }
      effects.proved.push(at);
      note(at, "PROOF_STORED");
      return;
    }
    note(
      at,
      outcome === "fail" ? "MODELED_PROOF_FAILED" : "SHARED_STAGE_OUTAGE",
    );
    if (mayRetry)
      prove(at + second, false, outcome === "outage" ? "pass" : outcome);
  }
  function enroll(at: number, first: boolean) {
    if (at >= 0) {
      if (campaign === "opportunistic") {
        note(at, "AUTHORIZER_DISTRUSTED_KEY");
        note(at, "NO_ALLOWED_CANDIDATE");
      }
      return;
    }
    // A replacement with susceptible enrollment lineage loses its proof
    // path at distrust. A strictly later proof cannot fit in the last tick.
    if (policy === "incident" && at + 1 >= 0) {
      note(at, "NO_LATER_PROOF_PATH");
      note(at, "NO_ALLOWED_CANDIDATE");
      return;
    }
    effects.offers.push(at);
    note(at, "CREATION_OFFERED");
    if (play.consent === false) {
      note(at, "USER_DEFERRED");
      return;
    }
    effects.consented.push(at);
    if (play.create === "fail") {
      note(at, "MODELED_CREATION_FAILED");
      if (first) enroll(at + second, false);
      return;
    }
    effects.created.push(at);
    note(at, "DEVICE_CREATION_RECORDED");
    const commit = at + commitDelay;
    if (refuseAtBoundary(commit)) return;
    if (policy === "incident" && commit >= 0) {
      note(commit, "STALE_BINDING");
      return;
    }
    if (policy === "incident" && commit + 1 === 0) {
      note(commit, "NO_LATER_PROOF_PATH");
      return;
    }
    if (play.commit === "fail" || (first && play.commit === "outage")) {
      if (play.commit === "outage") note(commit, "SHARED_STAGE_OUTAGE");
      note(commit, "REGISTRATION_STORAGE_FAILED");
      if (first) enroll(commit + second, false);
      return;
    }
    effects.persisted.push(commit);
    note(commit, "REGISTRATION_STORED_PENDING");
    prove(commit + second, first, play.proof ?? "pass");
  }
  enroll(arrival, true);
  return { actions, effects };
}

function partition(
  target: boolean,
  source: boolean,
  alternative: Truth,
  recovery: Recovery,
) {
  const direct = target || source ? "yes" : alternative;
  const help = recovery === "address-only" ? "unknown" : recovery;
  const bucket = target
    ? "T"
    : direct === "yes"
      ? "O"
      : direct === "unknown" || help === "unknown"
        ? "U"
        : help === "yes"
          ? "R"
          : "N";
  return {
    buckets: {
      T: Number(bucket === "T"),
      O: Number(bucket === "O"),
      R: Number(bucket === "R"),
      N: Number(bucket === "N"),
      U: Number(bucket === "U"),
    },
    direct: {
      yes: Number(direct === "yes"),
      no: Number(direct === "no"),
      unknown: Number(direct === "unknown"),
    },
    recovery: {
      yes: Number(help === "yes"),
      no: Number(help === "no"),
      unknown: Number(help === "unknown"),
    },
  };
}

const stratum = populationFixture.strata.find(
  ({ id }) => id === "target-overlap",
);
const source = stratum?.credentials.find(({ id }) => id === "source");
const method = stratum?.methods[0];
const incident = incidentFixture.incidents[0];
ok(stratum && source && method && incident);
const sourceWithOrigin = {
  ...source,
  authority: { kind: "independent", at: source.createdAt },
};
const capability = decode(capabilityFixture);
ok(capability.kind === "capabilities");
const capabilities = {
  kind: capability.kind,
  file: "context.json",
  digest: payloadDigest("capabilities", capability),
  entries: capability.entries,
};

function policyDocument(kind: Policy) {
  return {
    ...cutoffPolicy,
    revisions:
      kind === "ordinary"
        ? cutoffPolicy.revisions.map((revision) =>
            revision.id === "r2"
              ? { ...revision, effective: date(0) }
              : revision,
          )
        : cutoffPolicy.revisions.slice(0, 1),
    incidents: kind === "ordinary" ? [] : [{ ...incident, effective: date(0) }],
  };
}
function compiledPolicy(kind: Policy) {
  const doc = decode(policyDocument(kind));
  ok(doc.kind === "policy");
  const last = doc.incidents.at(-1);
  return compilePolicy(
    doc,
    policyDigests,
    last && {
      rp: doc.rp,
      head: policyDigests.incident(doc.rp, last),
      policyDigest: policyDigests.policy(doc),
    },
  );
}
const policies = {
  ordinary: compiledPolicy("ordinary"),
  incident: compiledPolicy("incident"),
};

function facts(sourceRows: number, alternative: Truth, recovery: Recovery) {
  function witness(kind: "direct" | "recovery", status: Recovery) {
    return {
      ...method,
      id: kind,
      kind,
      algorithms: [],
      factors: [],
      dependencyGroup: null,
      available: status === "address-only" ? "yes" : status,
      ...(status === "address-only"
        ? { lastVerified: null, userVerified: null, phishingResistant: null }
        : {}),
    };
  }
  const population = decode({
    ...populationFixture,
    accountTotal: 1,
    strata: [
      {
        ...stratum,
        count: 1,
        credentials: Array.from({ length: sourceRows }, (_, index) => ({
          ...sourceWithOrigin,
          id: `source-${index}`,
        })),
        methods: [
          witness("direct", alternative),
          witness("recovery", recovery),
        ],
      },
    ],
  });
  ok(population.kind === "population");
  return {
    population,
    populationDigest: payloadDigest("population", population),
  };
}

type ObservedView = ReturnType<
  typeof simulate
>["replicates"][number]["views"][number];

function check(
  kind: Policy,
  sourceRows: number,
  alternative: Truth,
  recovery: Recovery,
  base: Pick<SimulationInput, "population" | "populationDigest">,
  play: Playback,
  campaign: Campaign = kind === "incident" ? "opportunistic" : "deadline",
  observe?: (view: ObservedView) => ObservedView,
) {
  const expected = reference(kind, sourceRows, play, campaign);
  const policy = policies[kind];
  const { arrival, commitDelay = 0 } = play;
  const outages = [];
  for (const stage of ["commit", "proof"] as const) {
    if (play[stage] !== "outage") continue;
    const write = arrival + commitDelay;
    const retryDelay = play.commit === "outage" ? commitDelay + second : 0;
    const at = stage === "commit" ? write : write + retryDelay + second;
    outages.push({
      id: `${stage}-stop`,
      kind: "sharedInterval",
      affected: stage,
      strata: ["baseline"],
      start: date(at),
      endExclusive: date(at + 1),
    });
  }
  // One playback gives every exercised prefix, including both views at the boundary.
  const points = new Set([arrival, -1, 0, 1]);
  for (const { offset } of expected.actions) points.add(offset);
  const day = 86_400_000;
  const expectedViews = [
    ...new Set([-2 * day, -day, 10 * second - 1, ...points]),
  ]
    .sort((a, b) => a - b)
    .flatMap((time) => {
      const at = date(time);
      const normal = { at, evaluatesAt: at, phase: "observation", time };
      if (time === -2 * day)
        return [{ ...normal, phase: "after-boundary" }, normal];
      return time === 0
        ? [
            { at, evaluatesAt: date(-1), phase: "before-boundary", time: -1 },
            { at, evaluatesAt: at, phase: "after-boundary", time },
            normal,
          ]
        : [normal];
    });
  const scenario = decode({
    ...scenarioFixture,
    population: { file: "population.json", digest: base.populationDigest },
    policy: { file: "policy.json", digest: policy.policyDigest },
    capabilities: {
      kind: capabilities.kind,
      file: capabilities.file,
      digest: capabilities.digest,
    },
    strategy:
      campaign === "none"
        ? { kind: "no-change" }
        : campaign === "emergency"
          ? {
              kind: "emergency",
              campaign: "finite",
              incidentAt: date(0),
              replacement: "disabled",
            }
          : campaign === "opportunistic"
            ? { kind: "opportunistic", campaign: "finite" }
            : {
                kind: "deadline-driven",
                campaign: "finite",
                cutoff: date(0),
                lateEnrollment: "disabled",
              },
    endExclusive: date(10 * second),
    observe: [...points].sort((a, b) => a - b).map(date),
    rollout: campaign === "none" ? [] : scenarioFixture.rollout,
    strata: [],
    retry: {
      enrollment: { mode: "bounded", maxAttempts: 2, cooldownSeconds: 1 },
      recovery: { mode: "disabled" },
    },
    defaultProfile: {
      id: "baseline",
      profile: {
        activity: {
          kind: "oneOpportunity",
          opportunityAt: date(arrival),
          returnBps: 10000,
        },
        enrollment: {
          ...scenarioFixture.defaultProfile.profile.enrollment,
          compatibleBps: 10000,
          consentBps: play.consent === false ? 0 : 10000,
          createBps: play.create === "fail" ? 0 : 10000,
          commitBps: play.commit === "fail" ? 0 : 10000,
          proveBps: play.proof === "fail" ? 0 : 10000,
          commitDelaySeconds: commitDelay / second,
          proofDelaySeconds: 1,
        },
        recovery: { mode: "disabled" },
        independentDirectBps: 0,
        dependence: "explicitIndependentDraws",
      },
    },
    outages,
  });
  ok(scenario.kind === "scenario");
  const input: SimulationInput = {
    ...base,
    scenario,
    policy,
    capabilities: [capabilities],
    scenarioDigest: payloadDigest("scenario", scenario),
    traceAccount: "a14-target-overlap-0000000",
  };
  const [run] = simulate(input).replicates;
  const label = JSON.stringify({
    kind,
    sourceRows,
    alternative,
    recovery,
    play,
    campaign,
  });
  ok(run?.trace, label);
  expect(
    run.views.map(({ at, evaluatesAt, phase }) => ({ at, evaluatesAt, phase })),
    label,
  ).toEqual(
    expectedViews.map(({ at, evaluatesAt, phase }) => ({
      at,
      evaluatesAt,
      phase,
    })),
  );
  const actionReasons = new Set([
    "QUALIFYING_CREDENTIAL_RETURN",
    "NO_QUALIFYING_SOURCE_RETURN",
    "CREATION_OFFERED",
    "USER_DEFERRED",
    "MODELED_CREATION_FAILED",
    "DEVICE_CREATION_RECORDED",
    "CAMPAIGN_ENROLLMENT_DISABLED",
    "SHARED_STAGE_OUTAGE",
    "REGISTRATION_STORAGE_FAILED",
    "REGISTRATION_STORED_PENDING",
    "MODELED_PROOF_FAILED",
    "PROOF_STORED",
    "NO_LATER_PROOF_PATH",
    "NO_ALLOWED_CANDIDATE",
    "STALE_BINDING",
    "AUTHORIZER_DISTRUSTED_KEY",
    "PROOF_AUTHORIZER_DISTRUSTED_KEY",
  ]);
  deepStrictEqual(
    run.trace.events
      .filter(({ reason }) => actionReasons.has(reason))
      .map(({ at, reason }) => ({ offset: Date.parse(at) - boundary, reason })),
    expected.actions,
    `${label}; trace ${run.trace.events.map(({ reason }) => reason).join(", ")}`,
  );
  const effects = Object.entries(expected.effects);
  run.views.forEach((reported, index) => {
    const view = observe?.(reported) ?? reported;
    const point = expectedViews[index];
    ok(point, label);
    const { time, phase } = point;
    const cutoffView = phase === "after-boundary";
    const reached = (offset: number) =>
      cutoffView ? offset < time : offset <= time;
    const proved = expected.effects.proved.some(reached);
    const persisted = expected.effects.persisted.some(reached);
    const target = proved && (kind === "ordinary" || time < 0);
    const current = partition(
      target,
      time < 0 && sourceRows > 0,
      alternative,
      recovery,
    );
    const retired = partition(target, false, alternative, recovery);
    const at = `${label} ${view.at} ${view.phase}`;
    expect(
      { buckets: view.buckets, direct: view.direct, recovery: view.recovery },
      at,
    ).toEqual(current);
    const {
      buckets,
      direct,
      recovery: retireRecovery,
    } = view.metrics.retireNow;
    deepStrictEqual({ buckets, direct, recovery: retireRecovery }, retired, at);
    deepStrictEqual(view.pendingProof, Number(persisted && !proved), at);
    deepStrictEqual(view.metrics.sources.registered, sourceRows, at);
    for (const [effect, times] of effects)
      deepStrictEqual(
        view.progress[effect as Effect],
        times.filter(reached).length,
        `${at} ${effect}`,
      );
  });
  for (const [effect, times] of effects)
    deepStrictEqual(
      run.counts[effect as Effect],
      times.length,
      `${label} ${effect}`,
    );
}

const faultControls = [
  {
    fault: "distrust",
    name: "distrusted source counted as usable",
    kind: "incident",
    sourceRows: 1,
    alternative: "no",
    play: { arrival: -1 },
    at: date(0),
    phase: "after-boundary",
    change: (view: ObservedView) => ({
      buckets: { ...view.buckets, O: 1, N: 0 },
    }),
  },
  {
    fault: "proof",
    name: "pending registration counted as proof",
    kind: "ordinary",
    sourceRows: 1,
    alternative: "no",
    play: { arrival: -1 },
    at: date(0),
    phase: "after-boundary",
    change: (view: ObservedView) => ({
      buckets: { ...view.buckets, T: 1, N: 0 },
    }),
  },
  {
    fault: "transaction-failure",
    name: "failed write counted as persisted",
    kind: "ordinary",
    sourceRows: 1,
    alternative: "no",
    play: { arrival: -4000, commit: "fail" },
    at: date(-4000),
    phase: "observation",
    change: (view: ObservedView) => ({
      progress: { ...view.progress, persisted: view.progress.persisted + 1 },
    }),
  },
  {
    fault: "unknown",
    name: "unknown treated as no path",
    kind: "ordinary",
    sourceRows: 0,
    alternative: "unknown",
    play: { arrival: -1 },
    at: date(0),
    phase: "after-boundary",
    change: (view: ObservedView) => ({
      buckets: { ...view.buckets, N: 1, U: 0 },
    }),
  },
  {
    fault: "deduplication",
    name: "one account counted twice",
    kind: "ordinary",
    sourceRows: 2,
    alternative: "no",
    play: { arrival: -1, consent: false },
    at: date(0),
    phase: "before-boundary",
    change: (view: ObservedView) => ({ buckets: { ...view.buckets, O: 2 } }),
  },
] as const;

test.for(faultControls)(
  "the simulator oracle rejects $name",
  (control, { task }) => {
    const { kind, sourceRows, alternative, play, at, phase, change } = control;
    const base = facts(sourceRows, alternative, "no");
    check(kind, sourceRows, alternative, "no", base, play);
    expect(() =>
      check(
        kind,
        sourceRows,
        alternative,
        "no",
        base,
        play,
        undefined,
        (view) =>
          view.at === at && view.phase === phase
            ? { ...view, ...change(view) }
            : view,
      ),
    ).toThrow();
    task.meta.latchmapRelease = { kind: "fault", fault: control.fault };
  },
);

function* playbacks(): Generator<Playback> {
  for (const arrival of [-4000, -2000, -1000, -1]) {
    yield { arrival, consent: false };
    yield { arrival, create: "fail" };
    for (const commitDelay of [0, second]) {
      yield { arrival, commitDelay };
      if (arrival + commitDelay >= 0) continue;
      yield { arrival, commitDelay, commit: "fail" };
      yield { arrival, commitDelay, commit: "outage" };
      if (arrival + commitDelay + second >= 0) continue;
      yield { arrival, commitDelay, proof: "fail" };
      yield { arrival, commitDelay, proof: "outage" };
      if (arrival + 2 * commitDelay + 2 * second < 0)
        yield { arrival, commitDelay, commit: "outage", proof: "outage" };
    }
  }
  yield { arrival: 0 };
  yield { arrival: 1 };
}

test(
  "finite oracle agrees with simulation across cutoff and bounded retry",
  { timeout: 20_000 },
  () => {
    let histories = 0;
    for (const sourceRows of [0, 1, 2]) {
      for (const alternative of truth) {
        for (const recovery of [...truth, "address-only"] as const) {
          const base = facts(sourceRows, alternative, recovery);
          for (const kind of ["ordinary", "incident"] as const) {
            const plays =
              sourceRows === 0
                ? [{ arrival: -1 }, { arrival: 0 }]
                : playbacks();
            for (const play of plays) {
              check(kind, sourceRows, alternative, recovery, base, play);
              histories++;
            }
          }
        }
      }
    }
    expect(histories).toBeGreaterThanOrEqual(1000);
  },
);

test("policy cutoff equality refuses ordinary use without a deadline campaign", () => {
  const base = facts(1, "no", "no");
  for (const arrival of [-1, 0, 1])
    check("ordinary", 1, "no", "no", base, { arrival }, "none");
});

test("synthetic distrust refuses use at equality and cannot be cleared by a later revision", () => {
  const base = facts(1, "no", "address-only");
  for (const arrival of [-1, 0, 1])
    check("incident", 1, "no", "address-only", base, { arrival }, "emergency");
  for (const arrival of [-1001, -1000, -999, 0, 1])
    check("incident", 1, "no", "address-only", base, {
      arrival,
      commitDelay: second,
    });
  for (const arrival of [-1001, -1000, -999])
    check("incident", 1, "no", "address-only", base, { arrival });
  const doc = policyDocument("incident");
  expect(() =>
    decode({
      ...doc,
      revisions: [
        ...doc.revisions,
        { ...doc.revisions[0], id: "restore", effective: date(second) },
      ],
    }),
  ).toThrow(expect.objectContaining({ code: "POLICY_CONFLICT" }));
});
