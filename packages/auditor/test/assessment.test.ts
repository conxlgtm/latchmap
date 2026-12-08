import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import {
  accountAccess,
  accountAccessWithEvidence,
  modeledContext,
} from "@latchmap/auditor/account-view";
import { expect, test } from "vitest";
import campaign from "../../../examples/twelve-campaign.json" with { type: "json" };
import { decodeAccountInventory } from "../../adapters/src/account-model.ts";
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { compilePolicy } from "../../policy/src/compile.ts";
import {
  assess,
  createAssessmentAccumulator,
  explainAccount,
  explainAccountBundle,
  type AssessmentInput,
} from "../src/assess.ts";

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
    aliasNamespace: campaign.aliasNamespace,
    sources: campaign.sources,
    targets: campaign.targets,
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
    campaignGainsRetainedUnderRefusal: { numerator: 2, denominator: 8 },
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
    sourceOnlyOnFile: 4,
    mixedOnFile: 5,
    accountsWithoutRows: 3,
    completeEmptyLists: 2,
    accountsWithUnresolvedAlgorithm: 0,
    unreadableKeyRows: 0,
    unrecognizedAlgorithmRows: 0,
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
  expect(result.migration).toMatchObject({
    newlyQualified: 2,
    retained: 1,
    lost: 0,
    campaignSuccess: { numerator: 2, denominator: 8 },
    campaignGainsRetainedUnderRefusal: { numerator: 1, denominator: 8 },
    refusalDelta: -1,
  });
});

test("only compatible ES256 key metadata can confirm a WebAuthn path", () => {
  const subject = "G-source-1";
  const before = explanation(input, "G");
  expect(before.current.direct).toBe("yes");
  expect(before.current.paths).toContainEqual(
    expect.objectContaining({ subject, status: "yes" }),
  );

  const request = mutation((graph) => {
    const row = graph.credentials.find((row) => row.credential === subject);
    assert(row);
    row.curve = 2;
  });
  const after = explanation(request, "G");
  expect(after.current.direct).toBe("unknown");
  expect(after.current.paths).toContainEqual(
    expect.objectContaining({
      subject,
      status: "unknown",
      reason: "CONTRADICTORY_WEBAUTHN_KEY",
    }),
  );
  expect(after.retireNow.direct).toBe("no");
  expect(assess(request).loss).toMatchObject({ certain: 3, possible: 2 });
});

test("contradictory WebAuthn metadata leaves an authority link unresolved", () => {
  const request = mutation((graph) => {
    const ancestor = graph.credentials.find(
      (row) => row.credential === "B-source-1",
    );
    assert(ancestor);
    ancestor.curve = 2;
  });
  expect(
    explanation({ ...emergencyInput, inventory: request.inventory }, "B"),
  ).toMatchObject({
    current: { target: "yes" },
    retireNow: { target: "unknown", direct: "unknown" },
  });
});

test("an incompatible independence claim cannot complete emergency lineage", () => {
  for (const [alg, target, possible] of [
    [-7, "unknown", 2],
    [-257, "yes", 1],
  ] as const) {
    const snapshot = mutation((graph) => {
      const ancestor = graph.credentials.find(
        (row) => row.credential === "B-source-1",
      );
      const independence = graph.evidence.find(
        (row) => row.id === "B-source-1-independent-authority",
      );
      assert(ancestor && independence);
      ancestor.alg = null;
      ancestor.keyType = 3;
      ancestor.curve = { state: "not-applicable" };
      ancestor.state = "retired";
      for (const record of graph.evidence)
        if (record.subject === ancestor.credential) record.scope.alg = -257;
      independence.scope.alg = alg;
      if (alg === -257) {
        const otherScope = {
          ...independence,
          id: "B-ancestor-other-scope",
          scope: { ...independence.scope, alg: -7 },
          at: proofAt,
          outcome: "negative",
        } as const;
        graph.evidence.push(otherScope);
        ancestor.evidence.push(otherScope.id);
      }
    });
    const request = { ...emergencyInput, inventory: snapshot.inventory };
    expect(explanation(request, "B")).toMatchObject({
      current: { bucket: "T", direct: "yes" },
      retireNow: {
        bucket: target === "yes" ? "T" : "U",
        target,
        direct: target,
      },
    });
    expect(assess(request).loss).toMatchObject({ certain: 4, possible });
  }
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

test("aggregate output shows RP scope but omits subject aliases and bounds local explanations", () => {
  const aggregate = assess(input);
  expect(aggregate.scope.rp).toBe("demo");
  const result = JSON.stringify(aggregate);
  const aliases = [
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
      for (const path of full[view].paths)
        expect(path).not.toHaveProperty("pathType");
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

test("account evidence distinguishes path types with the same alias", () => {
  const { inventory, policy } = input;
  const bundle = inventory.accounts.find(
    ({ account }) => account.account === "H",
  );
  assert(bundle);
  const credential = bundle.credentials.find(
    (row) => row.credential === "H-target",
  );
  const method = bundle.methods.find((row) => row.method === "H-recovery");
  assert(credential && method);
  const reasons: string[] = [];
  const paths: string[] = [];
  const access = accountAccessWithEvidence(
    {
      ...bundle,
      coverage: {
        credentials: "partial",
        alternatives: "complete",
        recovery: "unknown",
      },
      credentials: [{ ...credential, state: "pendingProof" }],
      methods: [
        { ...method, method: credential.credential, status: "unavailable" },
      ],
    },
    new Map(),
    modeledContext(policy, asOf),
    {
      onReason: (status, reason) => reasons.push(`${status}:${reason}`),
      onPath: ({ pathType, subject }) => paths.push(`${pathType}:${subject}`),
    },
  );
  expect(paths).toEqual(["credential:H-target", "method:H-target"]);
  expect(reasons).toEqual([
    "unknown:CREDENTIAL_LIST_INCOMPLETE",
    "unknown:RECOVERY_LIST_INCOMPLETE",
    "no:PENDING_PROOF",
    "no:METHOD_UNAVAILABLE",
  ]);
  expect(access).toMatchObject({ direct: "unknown", recovery: "unknown" });
});

test("modeled proof requires an explicit context and exact scope", () => {
  const request = mutation((graph) => addHProof(graph, "demo"));
  const { inventory, policy } = request;
  const bundle = inventory.accounts.find(
    ({ account }) => account.account === "H",
  );
  assert(bundle);
  const evidence = inventory.evidence.map((record) =>
    record.id.startsWith("demo-H-proof-")
      ? { ...record, class: "modeled-outcome" as const, subtype: null }
      : record,
  );
  const ordinary = { ...request, inventory: { ...inventory, evidence } };
  expect(explanation(ordinary, "H").current).toMatchObject({
    bucket: "O",
    target: "unknown",
  });

  const linked = new Map(
    evidence.map((record) => [record.id, record] as const),
  );
  const context = modeledContext(policy, asOf);
  expect(accountAccess(bundle, linked, context)).toMatchObject({
    bucket: "T",
    target: "yes",
  });

  const assertion = linked.get("demo-H-proof-assert");
  assert(assertion);
  for (const record of [
    { ...assertion, account: "C" },
    { ...assertion, account: undefined },
    { ...assertion, subject: "C-target" },
    { ...assertion, scope: { ...assertion.scope, rp: "other" } },
    { ...assertion, scope: { ...assertion.scope, environment: "other" } },
  ]) {
    linked.set(record.id, record);
    expect(accountAccess(bundle, linked, context).target).toBe("unknown");
  }

  linked.set(assertion.id, assertion);
  const uv = linked.get("demo-H-proof-user-verification");
  assert(uv);
  linked.set(uv.id, { ...uv, source: "other" });
  expect(accountAccess(bundle, linked, context).target).toBe("unknown");
});

test("modeled independence cannot complete lineage in ordinary assessments", () => {
  const { retirement, inventory } = emergencyInput;
  assert(retirement?.kind === "emergency");
  const bundle = inventory.accounts.find(
    ({ account }) => account.account === "A",
  );
  assert(bundle);
  const evidence = inventory.evidence.map((record) =>
    record.id === "A-target-independent-authority"
      ? { ...record, class: "modeled-outcome" as const, subtype: null }
      : record,
  );
  const ordinary = { ...emergencyInput, inventory: { ...inventory, evidence } };
  expect(explanation(ordinary, "A").retireNow.target).toBe("unknown");

  const linked = new Map(
    evidence.map((record) => [record.id, record] as const),
  );
  const context = modeledContext(retirement.policy, "2027-01-31T23:59:59Z");
  expect(context.asOf).toBe(asOf);
  expect(accountAccess(bundle, linked, context).bucket).toBe("T");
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

function restrictTarget(action: "authenticate" | "recover") {
  return compilePolicy(
    {
      ...planned,
      revisions: planned.revisions.map((revision) => ({
        ...revision,
        restrictions: [
          {
            alg: -257,
            actions: [action],
            cohorts: ["staff"],
            from: null,
            until: null,
            requireUV: true,
          },
        ],
      })),
    },
    policyDigests,
  );
}

test("a recovery dependency uses its recovery restriction, not the sign-in restriction", () => {
  for (const [cohort, recovery, bucket] of [
    ["external", "no", "N"],
    [null, "unknown", "U"],
    ["staff", "yes", "R"],
  ] as const) {
    const request = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "G");
      const method = graph.methods.find((row) => row.method === "G-recovery");
      assert(account && method);
      account.cohort = cohort;
      method.algorithms = [-257];
    });
    expect(
      explanation({ ...request, policy: restrictTarget("recover") }, "G")
        .retireNow,
    ).toMatchObject({ bucket, direct: "no", recovery });
    expect(
      explanation({ ...request, policy: restrictTarget("authenticate") }, "G")
        .retireNow,
    ).toMatchObject({ bucket: "R", recovery: "yes" });
  }
});

test("a partial credential list cannot hide a known cohort denial", () => {
  for (const [cohort, after, certain] of [
    ["external", "no", 4],
    [null, "unknown", 3],
  ] as const) {
    const evidence = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "I");
      assert(account && account.coverage !== "inherit");
      account.cohort = cohort;
      account.coverage.credentials = "partial";
    });
    const request = { ...evidence, policy: restrictTarget("authenticate") };
    expect(explanation(request, "I")).toMatchObject({
      current: { direct: "yes" },
      retireNow: { direct: after, bucket: after === "no" ? "N" : "U" },
    });
    expect(assess(request).loss.certain).toBe(certain);
  }
});

test.each([
  ["complete", 1],
  ["partial", 2],
] as const)(
  "missing direct methods may depend on a refused algorithm with %s alternative coverage",
  (alternatives, possible) => {
    const request = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "J");
      assert(account && account.coverage !== "inherit");
      account.coverage.alternatives = alternatives;
      account.coverage.recovery = "partial";
    });
    const direct = alternatives === "complete" ? "no" : "unknown";
    expect(explanation(request, "J")).toMatchObject({
      current: { direct, recovery: "unknown" },
      retireNow: { direct, recovery: "unknown" },
    });
    expect(assess(request).loss).toMatchObject({ certain: 4, possible });
  },
);

test("a missing cohort cannot make a known expired source assertion a refusal loss", () => {
  for (const [maxAgeMs, direct, possible, preExisting] of [
    [43_199_000, "no", 1, 2],
    [43_199_001, "unknown", 2, 1],
  ] as const) {
    const request = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "I");
      assert(account);
      account.assurance = "short-observation";
      for (const row of graph.accounts)
        if (row !== account) row.cohort = "staff";
    });
    const original = planned.profiles.find(
      (profile) => profile.id === "standard",
    );
    assert(original);
    const policy = compilePolicy(
      {
        ...planned,
        profiles: [
          ...planned.profiles,
          {
            ...original,
            id: "short-observation",
            requirements: {
              ...original.requirements,
              authenticate: { ...original.requirements.authenticate, maxAgeMs },
            },
          },
        ],
        revisions: planned.revisions.map((revision) =>
          revision.id === "r1"
            ? {
                ...revision,
                restrictions: [
                  {
                    alg: -7,
                    actions: ["authenticate"],
                    cohorts: ["staff"],
                    from: null,
                    until: null,
                    requireUV: false,
                  },
                ],
              }
            : revision,
        ),
      },
      policyDigests,
    );
    const scoped = { ...request, policy };
    expect(explanation(scoped, "I")).toMatchObject({
      current: { direct },
      retireNow: { direct: "no" },
    });
    expect(assess(scoped).loss).toMatchObject({
      certain: 3,
      possible,
      alreadyWithoutDirect: preExisting,
    });
  }
});

test("reapplying an existing source denial does not place an opaque method at risk", () => {
  const snapshot = mutation((graph) => {
    const method = graph.methods.find((row) => row.method === "D-direct");
    assert(method);
    method.algorithms = null;
  });
  const policy = compilePolicy(
    {
      ...planned,
      revisions: planned.revisions.map((revision) => ({
        ...revision,
        authenticate: [-257],
      })),
    },
    policyDigests,
  );
  const request: AssessmentInput = {
    ...snapshot,
    policy,
    retirement: { kind: "planned", refused: [-7] },
  };
  expect(explanation(request, "D")).toMatchObject({
    current: { direct: "yes" },
    retireNow: { direct: "yes" },
  });
  const result = assess(request);
  expect(result.current).toEqual(result.retireNow);
  expect(result.loss).toMatchObject({ certain: 0, possible: 0 });
});

function requireSourceUv() {
  const original = planned.profiles.find(
    (profile) => profile.id === "standard",
  );
  assert(original);
  return compilePolicy(
    {
      ...planned,
      profiles: [
        ...planned.profiles,
        {
          ...original,
          id: "no-uv-required",
          requirements: {
            ...original.requirements,
            authenticate: {
              ...original.requirements.authenticate,
              requireUV: false,
            },
          },
        },
      ],
      revisions: planned.revisions.map((revision) =>
        revision.id === "r1"
          ? {
              ...revision,
              restrictions: [
                {
                  alg: -7,
                  actions: ["authenticate"],
                  cohorts: null,
                  from: null,
                  until: null,
                  requireUV: true,
                },
              ],
            }
          : revision,
      ),
    },
    policyDigests,
  );
}

test("possible loss uses each exact method witness, including a known UV denial", () => {
  const policy = requireSourceUv();
  for (const [outcome, secondProof, possible] of [
    ["negative", false, 1],
    ["inconclusive", false, 2],
    ["negative", true, 2],
  ] as const) {
    const snapshot = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "D");
      const method = graph.methods.find((row) => row.method === "D-direct");
      const proof = graph.evidence.find(
        (row) => row.id === "D-direct-verify-method",
      );
      const uv = graph.evidence.find(
        (row) => row.id === "D-direct-user-verification",
      );
      const phishing = graph.evidence.find(
        (row) => row.id === "D-direct-phishing-resistance",
      );
      assert(account && method && proof && uv && phishing);
      graph.credentials = graph.credentials.filter(
        (row) => row.account !== "D",
      );
      graph.evidence = graph.evidence.filter(
        (row) => row.account !== "D" || row.subject === method.method,
      );
      account.assurance = "no-uv-required";
      method.algorithms = null;
      uv.outcome = outcome;
      phishing.outcome = "inconclusive";
      if (secondProof) {
        const witness = {
          ...proof,
          id: "D-direct-second-verification",
          artifactDigest: "8".repeat(64),
        };
        graph.evidence.push(witness);
        method.evidence.push(witness.id);
      }
    });
    const request = { ...snapshot, policy };
    expect(explanation(request, "D")).toMatchObject({
      current: { direct: "unknown" },
      retireNow: { direct: "unknown" },
    });
    expect(assess(request).loss.possible).toBe(possible);
  }
});

test("an exact credential witness can rule out its algorithm without supplying the missing row field", () => {
  const policy = requireSourceUv();
  for (const [uvOutcome, keyKnown, current, target, other, after, possible] of [
    ["negative", true, "no", "no", "no", "no", 1],
    ["positive", true, "unknown", "no", "unknown", "no", 2],
    ["negative", false, "unknown", "unknown", "no", "unknown", 1],
  ] as const) {
    const snapshot = mutation((graph) => {
      const account = graph.accounts.find((row) => row.account === "I");
      const credential = graph.credentials.find(
        (row) => row.credential === "I-source-1",
      );
      const uv = graph.evidence.find(
        (row) => row.id === "I-source-1-user-verification",
      );
      assert(account && credential && uv);
      account.assurance = "no-uv-required";
      credential.alg = null;
      if (!keyKnown) {
        credential.keyType = null;
        credential.curve = null;
      }
      uv.outcome = uvOutcome;
    });
    const request = { ...snapshot, policy };
    expect(explanation(request, "I")).toMatchObject({
      current: { direct: current, target, other },
      retireNow: { direct: after, other: "no" },
    });
    expect(assess(request).loss).toMatchObject({
      certain: 3,
      possible,
      alreadyWithoutDirect: current === "no" ? 2 : 1,
    });
  }
});

function leaveOnlyUnprovenTarget(graph: Graph) {
  graph.credentials = graph.credentials.filter(
    (row) => row.account !== "F" || row.alg === -257,
  );
  graph.methods = graph.methods.filter((row) => row.account !== "F");
  graph.evidence = graph.evidence.filter(
    (record) => record.account !== "F" || record.subject === "F-target",
  );
}

test("recorded RSA metadata excludes possible loss from ES256 even without an algorithm ID", () => {
  for (const [keyType, other, possible] of [
    [3, "no", 1],
    [null, "unknown", 2],
  ] as const) {
    const request = mutation((graph) => {
      leaveOnlyUnprovenTarget(graph);
      const row = graph.credentials.find(
        (item) => item.credential === "F-target",
      );
      assert(row);
      row.alg = null;
      row.keyType = keyType;
      if (keyType === null) row.curve = null;
      for (const record of graph.evidence)
        if (record.subject === row.credential) record.scope.alg = null;
    });
    expect(explanation(request, "F")).toMatchObject({
      current: { direct: "unknown", other },
      retireNow: { direct: "unknown", other: "no" },
    });
    expect(assess(request).loss.possible).toBe(possible);
    if (keyType === 3)
      expect(
        assess({ ...emergencyInput, inventory: request.inventory }).loss
          .possible,
      ).toBe(1);
  }
});

test("unknown direct access counts as possible incident loss only with relevant exposure", () => {
  const uncertainTarget = (affected: boolean) =>
    mutation((graph) => {
      leaveOnlyUnprovenTarget(graph);
      if (affected) {
        const source = graph.credentials.find(
          (row) => row.credential === "B-source-1",
        );
        const target = graph.credentials.find(
          (row) => row.credential === "B-target",
        );
        assert(source && target);
        graph.methods.push({
          rp: "demo",
          account: "B",
          method: "B-unresolved-direct",
          kind: "direct",
          status: "unknown",
          assurance: null,
          independent: "unknown",
          available: "unknown",
          algorithms: [],
          factors: [],
          evidence: [],
        });
        source.state = "retired";
        target.usable = "unknown";
      }
    });
  const unaffected = {
    ...emergencyInput,
    inventory: uncertainTarget(false).inventory,
  };
  expect(explanation(unaffected, "F")).toMatchObject({
    current: { direct: "unknown" },
    retireNow: { direct: "unknown" },
  });
  expect(assess(unaffected).loss.possible).toBe(1);
  const affected = {
    ...emergencyInput,
    inventory: uncertainTarget(true).inventory,
  };
  expect(explanation(affected, "B")).toMatchObject({
    current: { direct: "unknown", target: "unknown" },
    retireNow: { direct: "unknown", target: "no" },
  });
  expect(assess(affected).loss.possible).toBe(2);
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
    sourceOnlyOnFile: 4,
    mixedOnFile: 5,
    accountsWithoutRows: 3,
    completeEmptyLists: 2,
    accountsWithUnresolvedAlgorithm: 0,
    unreadableKeyRows: 0,
    unrecognizedAlgorithmRows: 0,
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

test("streaming facts retain the campaign denominator and account path order", () => {
  const request = mutation((graph) => {
    graph.snapshot.coverage.accounts = "partial";
    graph.accounts = graph.accounts.filter((row) => row.account !== "I");
    graph.credentials = graph.credentials.filter((row) => row.account !== "I");
    graph.evidence = graph.evidence.filter((row) => row.account !== "I");
  });
  const {
    inventory: { accounts, evidence, ...inventoryFacts },
    ...policyFacts
  } = request;
  const facts = { ...policyFacts, inventory: inventoryFacts };
  const records = new Map(evidence.map((record) => [record.id, record]));
  const lookup = { get: (id: string) => records.get(id) };
  const accumulator = createAssessmentAccumulator(facts);
  for (const bundle of accounts) accumulator.count(bundle, lookup);
  const result = accumulator.finish();
  expect(result).toMatchObject({
    population: { included: 11, declared: 12, omitted: 1 },
    migration: {
      baselineAccountsOmitted: 1,
      campaignSuccess: { numerator: 2, denominator: 8, unknownOutcomes: 2 },
    },
  });
  expect(bytes(result)).toEqual(bytes(assess(request)));
  const bundle = accounts.find(({ account }) => account.account === "H");
  expect(bytes(explainAccountBundle(facts, bundle, lookup, 1))).toEqual(
    bytes(explanation(request, "H", 1)),
  );
});

test("a known target excludes an account even if its source inventory is incomplete", () => {
  const baseline = input.campaign;
  assert(baseline);
  const knownTarget = baseline.accounts.find((row) => row.target === "yes");
  assert(knownTarget);
  expect(
    assess({
      ...input,
      campaign: {
        ...baseline,
        accounts: baseline.accounts.map((row) =>
          row.account === knownTarget.account && row.rp === knownTarget.rp
            ? { ...row, sourceBearing: "unknown" }
            : row,
        ),
      },
    }).migration,
  ).toMatchObject({
    // L is absent from the baseline. A's known target adds no uncertainty.
    unknownEligibility: 1,
    campaignSuccess: { numerator: 2, denominator: 8 },
  });
});

test("matching RP and account aliases cannot join a different campaign namespace", () => {
  const baseline = input.campaign;
  assert(baseline);
  expect(() =>
    assess({
      ...input,
      campaign: { ...baseline, aliasNamespace: "separate-namespace" },
    }),
  ).toThrow("INVALID_CAMPAIGN_BASELINE");
});
