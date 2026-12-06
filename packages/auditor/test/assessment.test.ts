import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import { expect, test } from "vitest";
import campaign from "../../../examples/twelve-campaign.json" with { type: "json" };
import { decodeAccountInventory } from "../../adapters/src/account-model.ts";
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { compilePolicy } from "../../policy/src/compile.ts";
import { assess, explainAccount, type AssessmentInput } from "../src/assess.ts";

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const example = (name: string) =>
  readFileSync(new URL(`../../../examples/${name}.json`, import.meta.url));
const asOf = "2027-01-31T23:59:59.000Z";
const midnight = "2027-02-01T00:00:00.000Z";
const inventory = decodeAccountInventory(example("twelve-inventory"));

function policyDocument(name: string) {
  const document = decodeDocument(example(name));
  assert(document.kind === "policy");
  return document;
}

const planned = policyDocument("cutoff");
const input: AssessmentInput = {
  inventory: takeAccountBundles(inventory),
  policy: compilePolicy(planned, policyDigests, {
    rp: "demo",
    head: null,
    policyDigest: policyDigests.policy(planned),
  }),
  campaign: {
    asOf: campaign.asOf,
    accounts: campaign.accounts.map((row) => {
      const { sourceBearing, target } = row;
      assert(sourceBearing === "yes" || sourceBearing === "no");
      assert(target === "yes" || target === "no");
      return { ...row, sourceBearing, target };
    }),
  },
};

const emergency = policyDocument("emergency-policy");
const incident = emergency.incidents[0];
assert(incident);
const emergencyInput: AssessmentInput = {
  ...input,
  retirement: {
    kind: "emergency",
    policy: compilePolicy(emergency, policyDigests, {
      rp: "demo",
      head: policyDigests.incident("demo", incident),
      policyDigest: policyDigests.policy(emergency),
    }),
  },
};

function explanation(
  request: AssessmentInput,
  account: string,
  limit?: number,
) {
  const result = explainAccount(request, account, limit);
  assert(result);
  return result;
}

// Account labels are from docs/phase-1-review.md.
const oracle = [
  ["A", "T", "T", "T"],
  ["B", "T", "T", "N"],
  ["C", "T", "T", "T"],
  ["D", "O", "O", "O"],
  ["E", "O", "O", "O"],
  ["F", "O", "O", "O"],
  ["G", "O", "R", "R"],
  ["H", "O", "R", "R"],
  ["I", "O", "N", "N"],
  ["J", "N", "N", "N"],
  ["K", "O", "U", "U"],
  ["L", "U", "U", "U"],
] as const;

test.each(oracle)(
  "%s matches the hand-labeled account views",
  (account, current, retire, distrust) => {
    const pair = explanation(input, account);
    const emergencyPair = explanation(emergencyInput, account);
    expect([pair.current.bucket, pair.retireNow.bucket]).toEqual([
      current,
      retire,
    ]);
    expect([
      emergencyPair.current.bucket,
      emergencyPair.retireNow.bucket,
    ]).toEqual([current, distrust]);
  },
);

const currentBuckets = { T: 3, O: 7, R: 0, N: 1, U: 1 };
const plannedBuckets = { T: 3, O: 3, R: 2, N: 2, U: 2 };
const emergencyBuckets = { T: 2, O: 3, R: 2, N: 3, U: 2 };

test("planned refusal counts accounts, credentials and campaign rates separately", () => {
  const result = assess(input);
  expect(result.asOf).toBe(asOf);
  expect(result.cutoff).toEqual({
    at: midnight,
    refused: [-7],
    kind: "planned",
  });
  expect(result.population).toMatchObject({
    included: 12,
    declared: 12,
    omitted: 0,
    excludedObserved: 0,
    coverage: "complete",
  });
  expect(result.current.buckets).toEqual(currentBuckets);
  expect(result.retireNow.buckets).toEqual(plannedBuckets);
  expect(result.transitions).toEqual({
    T: { T: 3, O: 0, R: 0, N: 0, U: 0 },
    O: { T: 0, O: 3, R: 2, N: 1, U: 1 },
    R: { T: 0, O: 0, R: 0, N: 0, U: 0 },
    N: { T: 0, O: 0, R: 0, N: 1, U: 0 },
    U: { T: 0, O: 0, R: 0, N: 0, U: 1 },
  });
  expect(result.current.direct).toEqual({ yes: 10, no: 1, unknown: 1 });
  expect(result.retireNow.direct).toEqual({ yes: 6, no: 5, unknown: 1 });
  for (const view of [result.current, result.retireNow]) {
    expect(view.recovery).toEqual({ yes: 2, no: 8, unknown: 2 });
    expect(view.targetCoverage).toMatchObject({
      numerator: 3,
      denominator: 12,
      basis: "included-accounts",
      reason: null,
    });
  }
  expect(result.loss).toEqual({
    certain: 4,
    possible: 1,
    alreadyWithoutDirect: 1,
    retireNowWithoutDirect: { min: 5, max: 6 },
  });
  expect(result.migration).toMatchObject({
    newlyQualified: 2,
    retained: 1,
    lost: 0,
    campaignSuccess: {
      numerator: 2,
      denominator: 8,
      basis: "known-initially-eligible-source-accounts",
      reason: null,
    },
    allInitiallySourceBearing: {
      numerator: 2,
      denominator: 9,
      basis: "known-initially-source-bearing-accounts",
      reason: null,
    },
  });
  expect(result.credentials).toEqual({
    rows: 15,
    sourceRows: 10,
    sourceBearingAccounts: 9,
    unknownAlgorithmRows: 0,
    pendingProofRows: 1,
  });
});

test("incident distrust removes only B in addition to planned refusal", () => {
  const result = assess(emergencyInput);
  expect(result.asOf).toBe(asOf);
  expect(result.cutoff).toEqual({ at: asOf, refused: [-7], kind: "emergency" });
  expect(result.current.buckets).toEqual(currentBuckets);
  expect(result.retireNow.buckets).toEqual(emergencyBuckets);
  expect(result.transitions).toEqual({
    T: { T: 2, O: 0, R: 0, N: 1, U: 0 },
    O: { T: 0, O: 3, R: 2, N: 1, U: 1 },
    R: { T: 0, O: 0, R: 0, N: 0, U: 0 },
    N: { T: 0, O: 0, R: 0, N: 1, U: 0 },
    U: { T: 0, O: 0, R: 0, N: 0, U: 1 },
  });
  expect(result.retireNow.direct).toEqual({ yes: 5, no: 6, unknown: 1 });
  expect(result.retireNow.recovery).toEqual({ yes: 2, no: 8, unknown: 2 });
  expect(result.retireNow.targetCoverage).toMatchObject({
    numerator: 2,
    denominator: 12,
  });
  expect(result.loss).toEqual({
    certain: 5,
    possible: 1,
    alreadyWithoutDirect: 1,
    retireNowWithoutDirect: { min: 6, max: 7 },
  });
});

test("an emergency with no independent history anchor cannot confirm a route", () => {
  const request: AssessmentInput = {
    ...input,
    retirement: {
      kind: "emergency",
      policy: compilePolicy(emergency, policyDigests),
    },
  };
  const result = assess(request);
  expect(result.current.buckets).toEqual(currentBuckets);
  expect(result.policy.retireNow.history).toBe("unverified");
  expect(result.retireNow.direct.yes).toBe(0);
  expect(result.retireNow.recovery.yes).toBe(0);
  expect(explanation(request, "A").retireNow).toMatchObject({
    bucket: "U",
    target: "unknown",
  });
});

test("an emergency preview cannot silently change the sign-in assurance profile", () => {
  const changed = {
    ...emergency,
    profiles: emergency.profiles.map((profile) => ({
      ...profile,
      requirements: {
        ...profile.requirements,
        authenticate: {
          ...profile.requirements.authenticate,
          requireUV: false,
        },
      },
    })),
  };
  expect(() =>
    assess({
      ...input,
      retirement: {
        kind: "emergency",
        policy: compilePolicy(changed, policyDigests),
      },
    }),
  ).toThrow("INCOMPATIBLE_EMERGENCY_POLICY");
});

test("aggregate output omits aliases and local explanations bound both views", () => {
  const result = JSON.stringify(assess(input));
  const aliases = [
    "demo",
    ...inventory.accounts.map((row) => row.account),
    ...inventory.credentials.map((row) => row.credential),
    ...inventory.methods.map((row) => row.method),
    ...inventory.evidence.map((row) => row.id),
  ];
  for (const alias of aliases)
    expect(result).not.toContain(JSON.stringify(alias));
  expect(explainAccount(input, "not-in-roster")).toBeNull();
  const full = explanation(input, "C");
  expect(full).toMatchObject({ rp: "demo", account: "C" });
  for (const limit of [0, 1]) {
    const limited = explanation(input, "C", limit);
    for (const view of ["current", "retireNow"] as const) {
      expect(full[view].paths.length).toBeGreaterThan(1);
      expect(limited[view].paths).toEqual(full[view].paths.slice(0, limit));
      expect(limited[view].omittedPaths).toBe(full[view].paths.length - limit);
      expect(limited[view]).toMatchObject({
        bucket: "T",
        target: "yes",
        direct: "yes",
      });
    }
  }
  expect(explanation(input, "K").retireNow).toMatchObject({
    direct: "no",
    recovery: "unknown",
  });
  expect(explanation(input, "L").retireNow).toMatchObject({
    direct: "unknown",
    recovery: "unknown",
  });
});

type Graph = typeof inventory;
type Evidence = Graph["evidence"][number];
const proofAt = "2027-01-31T18:00:00.000Z";
function witness(
  rp: string,
  account: string,
  subject: string,
  alg: Evidence["scope"]["alg"],
  prefix: string,
) {
  return (claim: string, artifactDigest: string | null = null): Evidence => ({
    id: `${prefix}-${claim}`,
    claim,
    account,
    subject,
    artifactDigest,
    at: proofAt,
    expiresAt: null,
    outcome: "positive",
    confidence: "high",
    rationale: "Synthetic witness record.",
    source: "paper-mill-mutation",
    scope: { rp, environment: "paper-mill", alg },
    class: "imported-account-fact",
    subtype: null,
  });
}

function mutation(change: (graph: Graph) => void): AssessmentInput {
  const graph = structuredClone(inventory);
  change(graph);
  return {
    ...input,
    inventory: takeAccountBundles(decodeAccountInventory(bytes(graph))),
  };
}

function addHProof(graph: Graph, rp: string) {
  const row = graph.credentials.find(
    (c) => c.rp === rp && c.credential === "H-target",
  );
  assert(row);
  const record = witness(rp, "H", "H-target", -257, `${rp}-H-proof`);
  const digest = "1".repeat(64);
  const proofs = ["assert", "user-verification", "phishing-resistance"].map(
    (claim) => record(claim, digest),
  );
  graph.evidence.push(...proofs);
  row.evidence.push(...proofs.map((proof) => proof.id));
  row.lastAssertion = proofAt;
  row.state = "active";
}

test("H gains a direct path only when the persisted target has proof", () => {
  const request = mutation((graph) => addHProof(graph, "demo"));
  const result = assess(request);
  expect(explanation(request, "H").retireNow).toMatchObject({
    bucket: "T",
    direct: "yes",
    recovery: "yes",
  });
  expect(result.current.buckets).toEqual({ T: 4, O: 6, R: 0, N: 1, U: 1 });
  expect(result.retireNow.buckets).toEqual({ T: 4, O: 3, R: 1, N: 2, U: 2 });
  expect(result.loss).toEqual({
    certain: 3,
    possible: 1,
    alreadyWithoutDirect: 1,
    retireNowWithoutDirect: { min: 4, max: 5 },
  });
  expect(result.migration.campaignSuccess).toMatchObject({
    numerator: 3,
    denominator: 8,
  });
});

test("a separate verification record cannot supply assurance for H's assertion", () => {
  const request = mutation((graph) => {
    addHProof(graph, "demo");
    const uv = graph.evidence.find(
      (record) => record.id === "demo-H-proof-user-verification",
    );
    assert(uv);
    uv.artifactDigest = "3".repeat(64);
  });
  expect(explanation(request, "H").retireNow).toMatchObject({
    bucket: "U",
    target: "unknown",
    direct: "unknown",
    recovery: "yes",
  });
  expect(assess(request).retireNow.targetCoverage.numerator).toBe(3);
});

test("a proof with incomplete key or device metadata cannot confirm a target", () => {
  for (const change of [
    { keyType: null },
    { curve: null },
    { environment: null },
  ]) {
    const request = mutation((graph) => {
      addHProof(graph, "demo");
      const row = graph.credentials.find(
        (row) => row.credential === "H-target",
      );
      assert(row);
      Object.assign(row, change);
      if ("environment" in change)
        for (const record of graph.evidence)
          if (record.subject === row.credential)
            record.scope.environment = null;
    });
    expect(explanation(request, "H").retireNow).toMatchObject({
      bucket: "U",
      target: "unknown",
      recovery: "yes",
    });
  }
});

test("a known expired assertion cannot qualify even if its UV result is missing", () => {
  const request = mutation((graph) => {
    addHProof(graph, "demo");
    const uv = graph.evidence.find(
      (record) => record.id === "demo-H-proof-user-verification",
    );
    assert(uv);
    uv.artifactDigest = null;
  });
  const doc = {
    ...planned,
    profiles: planned.profiles.map((profile) => ({
      ...profile,
      requirements: {
        ...profile.requirements,
        authenticate: {
          ...profile.requirements.authenticate,
          maxAgeMs: 21_599_000,
        },
      },
    })),
  };
  expect(
    explanation({ ...request, policy: compilePolicy(doc, policyDigests) }, "H")
      .retireNow,
  ).toMatchObject({ bucket: "R", target: "no", recovery: "yes" });
});

test("known refused and unknown method dependencies have different outcomes", () => {
  for (const [algorithms, bucket, direct] of [
    [[-7], "N", "no"],
    [null, "U", "unknown"],
  ] as const) {
    const request = mutation((graph) => {
      const method = graph.methods.find((item) => item.method === "D-direct");
      assert(method);
      method.algorithms = algorithms === null ? null : [...algorithms];
    });
    expect(explanation(request, "D").retireNow).toMatchObject({
      bucket,
      direct,
    });
  }
});

test("K gains recovery without regaining direct access", () => {
  const request = mutation((graph) => {
    const record = witness(
      "demo",
      "K",
      "K-recovery",
      { state: "not-applicable" },
      "K-recovery",
    );
    const digest = "2".repeat(64);
    const proofs = [
      record("approve-method"),
      record("independent-method"),
      record("available-method"),
      ...["verify-method", "user-verification", "phishing-resistance"].map(
        (claim) => record(claim, digest),
      ),
    ];
    graph.evidence.push(...proofs);
    graph.methods.push({
      rp: "demo",
      account: "K",
      method: "K-recovery",
      kind: "recovery",
      status: "approved",
      assurance: "standard",
      independent: "yes",
      available: "yes",
      lastVerified: proofAt,
      algorithms: [],
      factors: [],
      evidence: proofs.map((proof) => proof.id),
    });
    const account = graph.accounts.find((row) => row.account === "K");
    assert(account && account.coverage !== "inherit");
    account.coverage.recovery = "complete";
  });
  const result = assess(request);
  expect(explanation(request, "K").retireNow).toMatchObject({
    bucket: "R",
    direct: "no",
    recovery: "yes",
  });
  expect(result.current.buckets).toEqual(currentBuckets);
  expect(result.retireNow.buckets).toEqual({ T: 3, O: 3, R: 3, N: 2, U: 1 });
  expect(result.retireNow.direct).toEqual({ yes: 6, no: 5, unknown: 1 });
  expect(result.loss.certain).toBe(4);
  expect(result.loss.retireNowWithoutDirect).toEqual({ min: 5, max: 6 });
});

test("removing C's redundant source row changes only credential counts", () => {
  const request = mutation((graph) => {
    graph.credentials = graph.credentials.filter(
      (row) => row.credential !== "C-source-2",
    );
    graph.evidence = graph.evidence.filter(
      (row) => row.subject !== "C-source-2",
    );
  });
  const { credentials, ...reduced } = assess(request);
  const { credentials: original, ...baseline } = assess(input);
  expect(credentials).toEqual({
    rows: 14,
    sourceRows: 9,
    sourceBearingAccounts: 9,
    unknownAlgorithmRows: 0,
    pendingProofRows: 1,
  });
  expect(original.sourceRows).toBe(10);
  expect(reduced).toEqual(baseline);
});

test("proof for the same alias in another RP cannot change the selected RP", () => {
  const request = mutation((graph) => {
    const account = graph.accounts.find((row) => row.account === "H");
    const target = graph.credentials.find(
      (row) => row.credential === "H-target",
    );
    assert(account && target && target.authority?.kind === "independent");
    graph.snapshot.scope.push("other");
    graph.snapshot.accountUniverse = 15;
    graph.snapshot.coverage.accounts = "partial";
    graph.accounts.push({ ...account, rp: "other" });
    const records = graph.evidence.filter((row) => row.subject === "H-target");
    graph.evidence.push(
      ...records.map((row) => ({
        ...row,
        id: `other-${row.id}`,
        scope: { ...row.scope, rp: "other" },
      })),
    );
    graph.credentials.push({
      ...target,
      rp: "other",
      evidence: target.evidence.map((id) => `other-${id}`),
      authority: {
        ...target.authority,
        evidence: `other-${target.authority.evidence}`,
      },
    });
    addHProof(graph, "other");
  });
  const result = assess(request);
  expect(explanation(request, "H")).toEqual(explanation(input, "H"));
  expect(result.current.buckets).toEqual(currentBuckets);
  expect(result.retireNow.buckets).toEqual(plannedBuckets);
  expect(result.population).toMatchObject({
    included: 12,
    declared: null,
    omitted: null,
    excludedObserved: 1,
    coverage: "partial",
  });
  expect(result.retireNow.targetCoverage).toMatchObject({
    numerator: 3,
    denominator: 12,
  });
});

test("moving the scheduled refusal does not expire snapshot evidence", () => {
  const request = mutation((graph) => {
    const method = graph.methods.find((row) => row.method === "D-direct");
    assert(method);
    method.expiresAt = midnight;
  });
  const later = "2027-02-15T00:00:00.000Z";
  const delayed = {
    ...planned,
    revisions: planned.revisions.map((row) =>
      row.id === "r2" ? { ...row, effective: later } : row,
    ),
  };
  const shifted = {
    ...request,
    policy: compilePolicy(delayed, policyDigests, {
      rp: "demo",
      head: null,
      policyDigest: policyDigests.policy(delayed),
    }),
  };
  for (const [assessment, at] of [
    [request, midnight],
    [shifted, later],
  ] as const) {
    const result = assess(assessment);
    expect(result.asOf).toBe(asOf);
    expect(result.cutoff).toEqual({ at, refused: [-7], kind: "planned" });
    expect(explanation(assessment, "D").retireNow).toMatchObject({
      bucket: "O",
      direct: "yes",
    });
    expect(result.retireNow.direct).toEqual({ yes: 6, no: 5, unknown: 1 });
  }
});

test("an ambiguous schedule needs an explicit source and a missing baseline stays unknown", () => {
  const { campaign: baseline, ...withoutBaseline } = input;
  assert(baseline);
  const request = {
    ...withoutBaseline,
    policy: compilePolicy(
      { ...planned, revisions: planned.revisions.slice(0, 1) },
      policyDigests,
    ),
  };
  expect(() => assess(request)).toThrow("AMBIGUOUS_RETIREMENT_SET");
  const explicit = assess({
    ...request,
    retirement: { kind: "planned", refused: [-7] },
  });
  expect(explicit.cutoff).toEqual({ at: null, kind: "planned", refused: [-7] });
  expect(explicit.retireNow.buckets).toEqual(plannedBuckets);
  expect(explicit.migration).toMatchObject({
    newlyQualified: null,
    campaignSuccess: {
      numerator: null,
      denominator: null,
      reason: "missing-baseline",
    },
  });
  expect(() =>
    assess({
      ...request,
      retirement: { kind: "planned", refused: [-257] },
    }),
  ).toThrow("INVALID_RETIREMENT_SET");
});

test("an omitted snapshot account does not shrink the fixed campaign denominator", () => {
  const request = mutation((graph) => {
    graph.snapshot.coverage.accounts = "partial";
    graph.accounts = graph.accounts.filter((row) => row.account !== "I");
    graph.credentials = graph.credentials.filter((row) => row.account !== "I");
    graph.evidence = graph.evidence.filter((row) => row.account !== "I");
  });
  expect(assess(request)).toMatchObject({
    population: { included: 11, declared: 12, omitted: 1 },
    migration: {
      baselineAccountsOmitted: 1,
      campaignSuccess: { numerator: 2, denominator: 8, unknownOutcomes: 2 },
    },
  });
});
