import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { limits } from "../src/contracts/controls.ts";
import {
  resultEnvelope,
  resultPayloadDigest,
} from "../src/contracts/result-envelope.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const start = "2026-12-06T00:00:00.000Z";
const endExclusive = "2026-12-06T00:00:00.001Z";
const digest = "a".repeat(64);
const zeroBuckets = { T: 0, O: 0, R: 0, N: 0, U: 0 };
const zeroProgress = {
  returns: 0,
  offers: 0,
  consented: 0,
  created: 0,
  persisted: 0,
  proved: 0,
  retired: 0,
  censored: 0,
};
const goal = {
  metric: "targetCoverage",
  denominator: "snapshotAccounts",
  basisPoints: 5000,
};
const notReached = { status: "not-reached-by-end" };
const reached = {
  status: "reached",
  at: start,
  phase: "observation",
  earlierUncertain: false,
};
const strategy = { kind: "no-change" };
const policy = { digest, branch: "prospective", continuity: "verified" };
const assumptions = {
  defaultProfile: {
    id: "default",
    profile: {
      activity: { kind: "never" },
      enrollment: { mode: "disabled" },
      recovery: { mode: "disabled" },
      independentDirectBps: 0,
      dependence: "explicitIndependentDraws",
    },
  },
  strata: [],
  retry: { enrollment: { mode: "disabled" }, recovery: { mode: "disabled" } },
  rollout: [],
  outages: [],
  granularity: { kind: "observations" },
  observe: [start],
  limits: {
    maxAccounts: 2,
    maxPendingEventsPerAccount: 8,
    maxExecutedEvents: 100,
    maxWallSeconds: 5,
    replicates: 1,
  },
  capabilities: { initial: digest, changes: [] },
};
const basis = {
  command: "simulate",
  schemaVersion: "1.0",
  basis: "modeled",
  sourceClass: "synthetic",
  start,
  endExclusive,
  accounts: 2,
  scope: ["test-rp"],
  drawVersion: "1",
  modelVersion: "1",
  populationDigest: digest,
};
function envelope(report: object) {
  const disposition = {
    execution: "complete",
    evidence: "partial",
    decision: "unevaluated",
    gate: "not-requested",
  };
  const payload = {
    provenance: {
      product: "latchmap",
      version: "1.0.0",
      ordering: "canonical-v1",
      evidenceCut: start,
      semanticInputs: ("grid" in report
        ? ["grid", "population"]
        : ["scenario", "population", "policy", "capabilities"]
      ).map((role) => ({ role, sha256: digest })),
      limits: limits.parse({ kind: "limits", schemaVersion: "1.0" }),
    },
    report,
  };
  return {
    kind: "result",
    schemaVersion: "1.0",
    disposition,
    payload,
    payloadDigest: resultPayloadDigest(disposition, payload),
    receipt: {
      version: "1.0",
      runtime: { name: "node", version: "24.0.0" },
      os: "linux",
      architecture: "x64",
      buildId: null,
      startedAt: start,
      endedAt: endExclusive,
      resources: {
        elapsedMs: 1,
        peakRssBytes: null,
        cpuUserMicros: null,
        cpuSystemMicros: null,
      },
      rawInputDigests: [],
      rawInputCoverage: "measured-inputs-only",
      warnings: [],
      recipe: {
        version: "1.0",
        command: "simulate",
        arguments: [
          { kind: "input", flag: "--scenario", placeholder: "scenario" },
          { kind: "option", flag: "--bundle", value: null },
        ],
      },
    },
  };
}

function frozenReport() {
  const current = {
    buckets: { ...zeroBuckets, T: 1, U: 1 },
    direct: { yes: 1, no: 0, unknown: 1 },
    recovery: { yes: 0, no: 1, unknown: 1 },
  };
  const retired = {
    buckets: { ...zeroBuckets, N: 1, U: 1 },
    direct: { yes: 0, no: 1, unknown: 1 },
    recovery: current.recovery,
  };
  const uncertainty = { directOnly: 0, recoveryOnly: 0, both: 1 };
  const recentStatus = { yes: 0, no: 0, unknown: 0 };
  const emptyActive = {
    buckets: zeroBuckets,
    direct: recentStatus,
    recovery: recentStatus,
    uncertainty: { directOnly: 0, recoveryOnly: 0, both: 0 },
    targetCoverage: {
      numerator: 0,
      denominator: 0,
      unknownOutcomes: 0,
      basis: "recently-active-accounts",
      reason: "zero-denominator",
    },
  };
  const target = {
    numerator: 1,
    denominator: 2,
    unknownOutcomes: 1,
    basis: "included-accounts",
    reason: null,
  };
  const eligible = {
    numerator: 0,
    denominator: 0,
    unknownOutcomes: 0,
    basis: "known-initially-eligible-source-accounts",
    reason: "zero-denominator",
  };
  const transition = {
    T: { ...zeroBuckets, N: 1 },
    O: zeroBuckets,
    R: zeroBuckets,
    N: zeroBuckets,
    U: { ...zeroBuckets, U: 1 },
  };
  const view = {
    ...current,
    at: start,
    evaluatesAt: start,
    phase: "observation",
    labels: ["start", "daily", "requested", "horizon"],
    pendingProof: 0,
    sessionImpact: {
      unaffected: 0,
      blocked: 0,
      review: 0,
      expired: 0,
      accountsWithoutInventory: 2,
    },
    progress: zeroProgress,
    metrics: {
      included: 2,
      targetCoverage: target,
      currentUncertainty: uncertainty,
      retireNow: {
        ...retired,
        uncertainty,
        targetCoverage: { ...target, numerator: 0 },
      },
      transitions: transition,
      directLoss: {
        certain: 1,
        possible: 0,
        alreadyWithoutDirect: 0,
        withoutDirect: { min: 1, max: 2 },
      },
      activity: {
        recentlyActive: 0,
        dormant: 0,
        unknown: 2,
        device: { supported: 0, unsupported: 0, unknown: 2 },
      },
      active: { current: emptyActive, retireNow: emptyActive },
      campaign: {
        baselineTransitions: { ...transition, T: { ...zeroBuckets, T: 1 } },
        alreadyTarget: 1,
        newlyQualified: 0,
        retained: 1,
        lost: 0,
        netTargetChange: 0,
        excluded: 1,
        unknownEligibility: 1,
        campaignSuccess: eligible,
        gainsRetainedUnderRefusal: eligible,
        allInitiallySourceBearing: {
          ...eligible,
          denominator: 1,
          reason: null,
          basis: "known-initially-source-bearing-accounts",
        },
      },
      targetPaths: {
        existing: 1,
        modeledReplacements: 0,
        both: 0,
        accountsWithFirstNewProof: 0,
        mappedReplacementRows: 0,
        distinctMappedSources: 0,
      },
      sources: {
        registered: 1,
        allowedByPolicy: { yes: 1, no: 0, unknown: 0 },
        reachability: { yes: 1, no: 0, unknown: 0 },
        lastProofAge: { withinDay: 1, withinWindow: 0, older: 0, unknown: 0 },
        accountsWithUnknownLineage: 0,
        solelyDependent: 1,
        uncertainDependence: 0,
      },
      alternatives: {
        confirmedAccounts: 0,
        onlyConfirmedDirect: 0,
        recoveryEligibleAccounts: 0,
      },
      qualifyingVerification: { importedSyntheticPaths: 1, modeledPaths: 0 },
      reasons: { current: [], retireNow: [] },
    },
  };
  const replicate = {
    replicate: 0,
    views: [view],
    waves: [],
    firstFailedWave: null,
    counts: zeroProgress,
    activity: {
      days: [
        {
          day: start.slice(0, 10),
          observedMs: 1,
          returnEvents: 0,
          returningAccounts: 0,
          offers: 0,
          promptedAccounts: 0,
        },
      ],
      peaks: { returningAccounts: null, promptedAccounts: null, offers: null },
    },
    goal: {
      ...goal,
      basis: "observed-points",
      first: reached,
      sustained: reached,
    },
    faults,
  };
  const report = {
    ...basis,
    kind: "simulation",
    scenario: "frozen",
    scenarioDigest: digest,
    strategy: strategy.kind,
    policy,
    seed: "seed",
    analysis: {
      snapshot: start,
      activeWindowMs: 2_592_000_000,
      refusal: [-7],
      sampling: "reported-observations",
    },
    population: { included: 2, declared: 2, omitted: 0, coverage: "complete" },
    inputReceipt: {
      population: "frozen-inventory",
      historyAnchor: "not-supplied",
      overrides: [],
    },
    assumptions: {
      ...assumptions,
      strategy,
      preWindow: "matchingSnapshot",
      calibration: "frozen-snapshot",
    },
    replicates: [replicate],
  };
  return { report, replicate, view };
}

test("an independent Draft 2020-12 reader accepts frozen results without overrides", () => {
  const verify = new Ajv2020({
    strict: true,
    // Enum-keyed records declare propertyNames, not individual properties.
    strictRequired: false,
    // A constraint can sit next to a $ref that declares its type.
    strictTypes: false,
    validateFormats: false,
  }).compile(exportSchema("result"));
  const { report } = frozenReport();
  expect(verify(envelope(report))).toBe(true);
  const withOverride = {
    ...report,
    inputReceipt: {
      ...report.inputReceipt,
      overrides: [{ role: "expanded-inventory", sha256: digest }],
    },
  };
  expect(verify(envelope(withOverride))).toBe(false);
});

test("known session coverage does not clear unresolved sign-in evidence", () => {
  const { report, replicate, view } = frozenReport();
  const configured = {
    ...report,
    replicates: [
      {
        ...replicate,
        views: [
          {
            ...view,
            sessionImpact: {
              ...view.sessionImpact,
              accountsWithoutInventory: 0,
            },
          },
        ],
      },
    ],
  };
  const partial = envelope(configured);
  expect(resultEnvelope.safeParse(partial).success).toBe(true);
  const disposition = { ...partial.disposition, evidence: "complete" };
  const complete = {
    ...partial,
    disposition,
    payloadDigest: resultPayloadDigest(disposition, partial.payload),
  };
  expect(resultEnvelope.safeParse(complete).error?.issues).toContainEqual(
    expect.objectContaining({
      path: ["disposition", "evidence"],
      message: "INCONSISTENT_RESULT",
    }),
  );
});

const faults = {
  enrollmentRefusals: 0,
  abandonedPrompts: 0,
  localSourceLosses: 0,
  registrationCommitFailures: 0,
  creationFailures: 0,
  proofFailures: 0,
  uncommittedDeviceCreations: 0,
  visibilityWaits: 0,
  secondaryDeviceUnavailable: 0,
  stageOutages: {},
};

function experimentReport() {
  const control = {
    id: "reference",
    templateDigest: digest,
    strategy,
    policy,
    assumptions,
  };
  const variant = {
    ...control,
    id: "alternative",
    templateDigest: "b".repeat(64),
  };
  const common = {
    status: "complete",
    at: start,
    counts: zeroProgress,
    faults,
  };
  const missing = {
    status: "missing",
    reason: "event-limit",
    scenarioDigest: digest,
  };
  const left = {
    ...common,
    scenarioDigest: control.templateDigest,
    buckets: { ...zeroBuckets, O: 2 },
    goal: {
      ...goal,
      basis: "observed-points",
      first: notReached,
      sustained: notReached,
    },
  };
  const right = {
    ...common,
    scenarioDigest: variant.templateDigest,
    buckets: { ...zeroBuckets, O: 1, T: 1 },
    goal: {
      ...goal,
      basis: "observed-points",
      first: reached,
      sustained: reached,
    },
  };
  const pair = { status: "paired", buckets: { ...zeroBuckets, T: 1, O: -1 } };
  const none = { status: "missing" };
  const distribution = (value: number) => ({
    min: value,
    max: value,
    sum: value,
    p05: null,
    median: null,
    p95: null,
  });
  const zeros = {
    T: distribution(0),
    O: distribution(0),
    R: distribution(0),
    N: distribution(0),
    U: distribution(0),
  };
  const setting = {
    id: "setting",
    control,
    variant,
    perSeed: [
      { seed: "one", control: left, variant: right, paired: pair },
      { seed: "two", control: missing, variant: missing, paired: none },
    ],
    controlSummary: {
      requested: 2,
      completed: 1,
      missing: 1,
      buckets: { ...zeros, O: distribution(2) },
      goal: {
        reached: 0,
        censored: 1,
        unknown: 0,
        missing: 1,
        firstConfirmationMs: null,
      },
    },
    variantSummary: {
      requested: 2,
      completed: 1,
      missing: 1,
      buckets: { ...zeros, O: distribution(1), T: distribution(1) },
      goal: {
        reached: 1,
        censored: 0,
        unknown: 0,
        missing: 1,
        firstConfirmationMs: distribution(0),
      },
    },
    pairedSummary: {
      requested: 2,
      paired: 1,
      missing: 1,
      buckets: { ...zeros, T: distribution(1), O: distribution(-1) },
    },
  };
  const excluded = {
    includedSettings: [],
    excludedSettings: [{ setting: "setting", reason: "incomplete" }],
    buckets: { T: null, O: null, R: null, N: null, U: null },
  };
  const report = {
    ...basis,
    kind: "simulation-experiment",
    grid: "experiment",
    gridDigest: digest,
    snapshot: start,
    calibration: "illustrative",
    goal,
    seeds: ["one", "two"],
    limits: {
      maxRuns: 4,
      maxAccountRuns: 8,
      maxExecutedEvents: 400,
      maxWallSeconds: 5,
    },
    runs: { requested: 4, completed: 2, missing: 2 },
    settings: [setting],
    acrossAssumptions: { control: excluded, variant: excluded },
  };
  return { report, setting, pair };
}

test("rejects changed transition margins even with a new digest", () => {
  const { report, view } = frozenReport();
  expect(resultEnvelope.safeParse(envelope(report)).success).toBe(true);
  view.metrics.transitions.T.N = 0;
  view.metrics.transitions.T.T = 1;
  const rejected = resultEnvelope.safeParse(envelope(report));
  expect(rejected.error?.issues).toContainEqual(
    expect.objectContaining({
      path: [
        "payload",
        "report",
        "replicates",
        0,
        "views",
        0,
        "metrics",
        "transitions",
        "T",
      ],
      message: "INCONSISTENT_RESULT",
    }),
  );
});

test("rejects private trace fields even with a new digest", () => {
  const { report, replicate } = frozenReport();
  const privateReport = {
    ...report,
    replicates: [
      {
        ...replicate,
        trace: { rp: "test-rp", account: "example", events: [] },
      },
    ],
  };
  expect(resultEnvelope.safeParse(envelope(privateReport)).success).toBe(false);
});

test("rejects paired deltas and distribution changes even with a new digest", () => {
  const { report, setting, pair } = experimentReport();
  expect(resultEnvelope.safeParse(envelope(report)).success).toBe(true);
  pair.buckets.O = -2;
  expect(
    resultEnvelope.safeParse(envelope(report)).error?.issues,
  ).toContainEqual(
    expect.objectContaining({
      path: ["payload", "report", "settings", 0, "perSeed", 0, "paired"],
      message: "INCONSISTENT_RESULT",
    }),
  );
  pair.buckets.O = -1;
  setting.controlSummary.buckets.O.sum++;
  expect(
    resultEnvelope.safeParse(envelope(report)).error?.issues,
  ).toContainEqual(
    expect.objectContaining({
      path: [
        "payload",
        "report",
        "settings",
        0,
        "controlSummary",
        "buckets",
        "O",
      ],
      message: "INCONSISTENT_RESULT",
    }),
  );
});
