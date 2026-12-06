import { expect, test } from "vitest";
import { payloadDigest } from "../src/contracts/canonical.ts";
import {
  assessmentPayload,
  providerTotalsPayload,
} from "../src/contracts/result-assessment.ts";

const asOf = "2026-12-01T00:00:00.000Z";
const digest = "a".repeat(64);
const scope = { rp: "demo", mappingRevision: "mock-v1" };
const policy = {
  revision: "mock-v1",
  digest,
  history: "unverified",
  branch: "prospective",
};
const emptyBuckets = { T: 0, O: 0, R: 0, N: 0, U: 0 };
const complete = { complete: 2, partial: 0, unknown: 0 };
const rate = {
  numerator: null,
  denominator: null,
  reason: "missing-baseline",
  unknownOutcomes: null,
};
const report = {
  kind: "result",
  schemaVersion: "1.0",
  command: "assess",
  basis: "point-in-time-model",
  asOf,
  scope,
  inventorySource: "synthetic",
  verificationAge: { newestMs: null, oldestMs: null },
  cutoff: { kind: "planned", at: null, refused: [-7] },
  policy: { current: policy, retireNow: policy },
  population: {
    included: 2,
    declared: 2,
    omitted: 0,
    excludedObserved: 0,
    coverage: "complete",
    paths: {
      credentials: complete,
      alternatives: complete,
      recovery: complete,
    },
  },
  current: {
    buckets: { ...emptyBuckets, O: 1, U: 1 },
    direct: { yes: 1, no: 0, unknown: 1 },
    recovery: { yes: 0, no: 2, unknown: 0 },
    uncertainty: { directOnly: 1, recoveryOnly: 0, both: 0 },
    targetCoverage: {
      basis: "included-accounts",
      numerator: 0,
      denominator: 2,
      reason: null,
      unknownOutcomes: 0,
    },
    reasons: [],
  },
  retireNow: {
    buckets: { ...emptyBuckets, N: 2 },
    direct: { yes: 0, no: 2, unknown: 0 },
    recovery: { yes: 0, no: 2, unknown: 0 },
    uncertainty: { directOnly: 0, recoveryOnly: 0, both: 0 },
    targetCoverage: {
      basis: "included-accounts",
      numerator: 0,
      denominator: 2,
      reason: null,
      unknownOutcomes: 0,
    },
    reasons: [],
  },
  transitions: {
    T: emptyBuckets,
    O: { ...emptyBuckets, N: 1 },
    R: emptyBuckets,
    N: emptyBuckets,
    U: { ...emptyBuckets, N: 1 },
  },
  loss: {
    certain: 1,
    possible: 1,
    alreadyWithoutDirect: 0,
    retireNowWithoutDirect: { min: 2, max: 2 },
  },
  migration: {
    baselineAt: null,
    baselineAccountsOmitted: null,
    newlyQualified: null,
    retained: null,
    lost: null,
    unknownEligibility: null,
    campaignSuccess: {
      ...rate,
      basis: "known-initially-eligible-source-accounts",
    },
    campaignGainsRetainedUnderRefusal: {
      ...rate,
      basis: "known-initially-eligible-source-accounts",
    },
    allInitiallySourceBearing: {
      ...rate,
      basis: "known-initially-source-bearing-accounts",
    },
    refusalDelta: 0,
  },
  credentials: {
    rows: 2,
    sourceRows: 2,
    sourceBearingAccounts: 2,
    sourceOnlyOnFile: 2,
    mixedOnFile: 0,
    accountsWithoutRows: 0,
    completeEmptyLists: 0,
    accountsWithUnresolvedAlgorithm: 0,
    unreadableKeyRows: 0,
    unrecognizedAlgorithmRows: 0,
    unknownAlgorithmRows: 0,
    pendingProofRows: 0,
  },
  snapshotAgeMs: null,
  nextActions: [
    {
      group: "no-eligible-method",
      accounts: 2,
      action: "Plan an approved sign-in method.",
    },
  ],
  providerRequests: [
    { code: "qualifying-sign-in", question: "Which sign-in paths qualify?" },
    {
      code: "alternative-methods",
      question: "Which alternatives are available?",
    },
  ],
};

test("cannot assign a transition from unknown to no direct access to confirmed loss", () => {
  expect(assessmentPayload.parse(report).loss).toEqual(report.loss);
  const tampered = assessmentPayload.safeParse({
    ...report,
    loss: { ...report.loss, certain: 2, possible: 0 },
  });
  expect(tampered.error?.issues).toContainEqual(
    expect.objectContaining({
      message: "INCONSISTENT_RESULT",
      path: ["loss", "certain"],
    }),
  );
});

test("cannot hide possible loss when a previously unknown direct path becomes unavailable", () => {
  const tampered = assessmentPayload.safeParse({
    ...report,
    loss: { ...report.loss, possible: 0 },
  });
  expect(tampered.error?.issues).toContainEqual(
    expect.objectContaining({
      message: "INCONSISTENT_RESULT",
      path: ["loss", "possible"],
    }),
  );
});

test("an unmatched synthetic sample does not change the test slot or observed state", () => {
  const integration = {
    inventoryDigest: digest,
    policyDigest: digest,
    evidenceCut: asOf,
    referenceTime: asOf,
    audit: {
      status: "unmatched",
      environment: "mock",
      rp: "other",
      asOf,
      manifestDigest: digest,
      reasons: ["scope"],
    },
    forecasts: [],
    tests: {
      state: "untested",
      observed: "untested",
      targets: [],
      samples: [
        {
          artifact: "mock",
          digest,
          target: "demo",
          outcome: "passed",
          at: asOf,
          expiresAt: "2026-12-02T00:00:00.000Z",
          status: "unmatched",
          reasons: ["environment-unavailable"],
        },
      ],
    },
    highestPriorityBlocker: {
      kind: "direct-access-loss",
      confirmed: 1,
      possibleAdditional: 1,
      includedAccounts: 2,
      next: "Check the qualifying sign-in paths.",
    },
  };
  expect(
    assessmentPayload.parse({ ...report, integration }).integration?.tests
      .observed,
  ).toBe("untested");
  for (const change of [
    { observed: "passed" },
    { state: "synthetic-fixture" },
  ]) {
    expect(
      assessmentPayload.safeParse({
        ...report,
        integration: {
          ...integration,
          tests: { ...integration.tests, ...change },
        },
      }).success,
    ).toBe(false);
  }
});

test("checks credential totals without inferring account coverage", () => {
  const algorithms = [
    { alg: -7, credentials: 4 },
    { alg: null, credentials: 2 },
  ];
  const provider = {
    kind: "result",
    schemaVersion: "1.0",
    command: "simulate",
    basis: "provider-algorithm-totals",
    asOf,
    scope,
    inventorySource: "synthetic",
    inputDigest: payloadDigest("provider-totals", {
      kind: "provider-totals",
      schemaVersion: "1.0",
      asOf,
      ...scope,
      sourceClass: "synthetic",
      accountUniverse: null,
      algorithms,
    }),
    population: { declared: null, included: null, omitted: null },
    credentials: { unit: "credential-rows", rows: 6, algorithms },
    accountMetrics: null,
    unavailableReason: "account-mapping-not-supplied",
    providerRequests: [
      "account-roster",
      "credential-mapping",
      "qualifying-sign-in",
      "alternative-methods",
      "approved-recovery",
    ].map((code) => ({ code, question: "What evidence is available?" })),
    scenario: "mock",
    scenarioDigest: digest,
    strategy: "no-change",
    policy: { digest, branch: "prospective", continuity: "unverified" },
    start: asOf,
    endExclusive: "2026-12-02T00:00:00.000Z",
    requestedObservations: [asOf],
    replicates: null,
  };
  expect(providerTotalsPayload.parse(provider).population).toEqual({
    declared: null,
    included: null,
    omitted: null,
  });
  const tampered = providerTotalsPayload.safeParse({
    ...provider,
    credentials: { ...provider.credentials, rows: 5 },
  });
  expect(tampered.error?.issues).toContainEqual(
    expect.objectContaining({
      message: "INCONSISTENT_RESULT",
      path: ["credentials", "rows"],
    }),
  );
});
