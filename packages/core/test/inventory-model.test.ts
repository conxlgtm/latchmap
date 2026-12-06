import { expect, expectTypeOf, it } from "vitest";
import {
  buildAccountBundles,
  credentialFacts,
  takeAccountBundles,
} from "../src/inventory-model.ts";

const asOf = "2027-02-01T00:00:00.000Z";
const earlier = "2027-01-31T23:59:59.000Z";
const a = { rp: "A", account: "same" };
const b = { rp: "a", account: "same" };
const empty = { rp: "A", account: "Same" };
const complete = {
  credentials: "complete",
  alternatives: "complete",
  recovery: "complete",
} as const;

function inventory() {
  const session = {
    ...a,
    authority: "local",
    since: earlier,
    until: null,
    incidentExposure: "unknown",
    count: 2,
  };
  return {
    snapshot: {
      asOf,
      accountUniverse: 7,
      coverage: {
        accounts: "partial",
        credentials: "partial",
        methods: "unknown",
        evidence: "partial",
        sessions: "unknown",
      } as const,
    },
    accounts: [
      { ...b, coverage: complete },
      { ...a, coverage: complete },
      { ...empty, coverage: "inherit" as const },
    ],
    credentials: [
      { ...b, credential: "z", authority: { kind: "unknown" } },
      { ...a, credential: "z", authority: { kind: "unknown" } },
      { ...a, credential: "Z", authority: { kind: "unknown" } },
    ],
    methods: [
      { ...a, method: "m", evidence: ["neg", "pos"] },
      { ...a, method: "M", evidence: [] },
      { ...b, method: "m", evidence: [] },
    ],
    sessions: [
      { ...session, evidence: ["pos"] },
      { ...session, evidence: ["neg"] },
      { ...session, authority: null, evidence: [] },
      { ...session, ...b, evidence: [] },
    ],
    evidence: [
      { id: "pos", outcome: "positive", scope: { rp: a.rp } },
      { id: "neg", outcome: "negative", scope: { rp: a.rp } },
    ],
  };
}

it("orders accounts within RP and keeps each observed path with its owner", () => {
  const input = inventory();
  const graph = buildAccountBundles(input);
  expect(
    graph.accounts.map(({ account, credentials, methods, sessions }) => [
      account.rp,
      account.account,
      credentials.map((row) => row.credential),
      methods.map((row) => row.method),
      sessions.map((row) => [row.authority, ...row.evidence]),
    ]),
  ).toEqual([
    ["A", "Same", [], [], []],
    [
      "A",
      "same",
      ["Z", "z"],
      ["M", "m"],
      [[null], ["local", "neg"], ["local", "pos"]],
    ],
    ["a", "same", ["z"], ["m"], [["local"]]],
  ]);
  expect(graph.evidence.map(({ id, outcome }) => [id, outcome])).toEqual([
    ["neg", "negative"],
    ["pos", "positive"],
  ]);
  for (const rows of [
    input.accounts,
    input.credentials,
    input.methods,
    input.sessions,
    input.evidence,
  ]) {
    rows.reverse();
  }
  expect(buildAccountBundles(input)).toEqual(graph);
});

it("reports unobserved accounts without creating paths or filling coverage gaps", () => {
  const input = inventory();
  const graph = buildAccountBundles(input);
  expect(graph).toMatchObject({
    observedAccounts: 3,
    declaredUniverse: 7,
    unobservedAccounts: 4,
  });
  expect(graph.accounts[0]).toMatchObject({
    account: { ...empty, coverage: "inherit" },
    coverage: {
      credentials: "partial",
      alternatives: "unknown",
      recovery: "unknown",
    },
    credentials: [],
  });
  expect(graph.accounts[1]?.coverage).toEqual(complete);
  expect(graph.snapshot.coverage.sessions).toBe("unknown");
  expect(
    buildAccountBundles({
      ...input,
      snapshot: { ...input.snapshot, accountUniverse: null },
    }),
  ).toMatchObject({
    observedAccounts: 3,
    declaredUniverse: null,
    unobservedAccounts: null,
  });
});

it("owns and freezes nested facts without freezing the input", () => {
  const input = inventory();
  const graph = buildAccountBundles(input);
  const bundle = graph.accounts.find(({ account }) => account.rp === "a");
  const inputMethod = input.methods.find((row) => row.rp === "a");
  const inputEvidence = input.evidence.find((row) => row.id === "neg");
  const credential = bundle?.credentials[0];
  const method = bundle?.methods[0];
  const claim = graph.evidence[0];
  if (
    !bundle ||
    !inputMethod ||
    !inputEvidence ||
    !credential ||
    !method ||
    !claim
  ) {
    throw new Error("Missing model test row");
  }
  expectTypeOf(method.evidence).toEqualTypeOf<readonly string[]>();
  expect(Reflect.set(graph, "observedAccounts", 42)).toBe(false);
  expect(Reflect.deleteProperty(graph.accounts, 1)).toBe(false);
  expect(Reflect.set(bundle.coverage, "credentials", "unknown")).toBe(false);
  expect(Reflect.set(credential.authority, "kind", "independent")).toBe(false);
  expect(Reflect.set(method.evidence, 0, "neg")).toBe(false);
  expect(Reflect.set(claim.scope, "rp", "elsewhere")).toBe(false);
  inputMethod.evidence.push("new");
  inputEvidence.scope.rp = "elsewhere";
  input.snapshot.accountUniverse = 0;
  expect(method.evidence).toEqual([]);
  expect(claim.scope.rp).toBe("A");
  expect(graph.snapshot.accountUniverse).toBe(7);
});

it("freezes transferred rows in place and keeps their nested facts immutable", () => {
  const owned = structuredClone(inventory());
  const source = owned.methods.find((row) => row.evidence.length > 0);
  if (!source) throw new Error("Missing method evidence");

  const graph = takeAccountBundles(owned);
  const account = graph.accounts.find(
    ({ account }) =>
      account.rp === source.rp && account.account === source.account,
  );
  const method = account?.methods.find((row) => row.method === source.method);
  expect(method).toBe(source);
  expect(Reflect.deleteProperty(source, "evidence")).toBe(false);
  expect(Reflect.set(source.evidence, 0, "replacement")).toBe(false);
  expect(method?.evidence).toEqual(["neg", "pos"]);
});

const futureAlg = {
  alg: -2147483648,
  keyType: 2147483647,
  curve: { state: "not-applicable" },
  state: "active",
  usable: "yes",
  lastAssertion: earlier,
} as const;

it("does not use registration, persistence or backup state as assertion proof", () => {
  const pending = {
    alg: null,
    keyType: null,
    state: "pendingProof",
    createdAt: earlier,
    persisted: true,
    backupState: true,
    evidence: ["registered"],
    usable: "unknown",
    lastAssertion: null,
  };
  expect(credentialFacts(pending, asOf, 2000)).toEqual([
    "MISSING_ALGORITHM",
    "UNKNOWN_KEY_TYPE",
    "UNKNOWN_CURVE",
    "PENDING_PROOF",
    "MISSING_ASSERTION",
    "UNKNOWN_REACHABILITY",
  ]);
  expect(
    credentialFacts({ ...futureAlg, lastAssertion: null }, asOf, 2000),
  ).toEqual(["MISSING_ASSERTION"]);
  expect(credentialFacts({ ...futureAlg, curve: null }, asOf, 2000)).toEqual([
    "UNKNOWN_CURVE",
  ]);
});

it("uses the supplied instant and an exclusive age limit for assertion facts", () => {
  expect(credentialFacts(futureAlg, asOf, 1001)).toEqual([]);
  expect(credentialFacts(futureAlg, asOf, 1000)).toEqual(["STALE_ASSERTION"]);
  expect(credentialFacts(futureAlg, asOf, 999)).toEqual(["STALE_ASSERTION"]);
  expect(credentialFacts(futureAlg, earlier, 0)).toEqual(["STALE_ASSERTION"]);
  expect(() => credentialFacts(futureAlg, earlier, -1)).toThrow(RangeError);
  expect(() =>
    credentialFacts({ ...futureAlg, lastAssertion: asOf }, earlier, 1000),
  ).toThrow(RangeError);
});
