import { expect, test } from "vitest";
import example from "../../../examples/population-small.json" with { type: "json" };
import oracle from "../../../examples/population-small-oracle.json" with { type: "json" };
import { payloadDigest } from "../../adapters/src/contracts/canonical.ts";
import { inventory } from "../../adapters/src/contracts/inventory.ts";
import { population } from "../../adapters/src/contracts/population.ts";
import {
  generatePopulation,
  populationRecords,
  populationSnapshot,
} from "../src/generate.ts";

const definition = population.parse(example);
const digest = payloadDigest("population", definition);

function sampleStratum(id: string) {
  const value = example.strata.find((group) => group.id === id);
  if (!value) throw new Error("Missing example stratum");
  return structuredClone(value);
}

test("expands the synthetic population into the independently listed memberships and counts", () => {
  const rows = [...generatePopulation(definition, digest)];
  const counts = Object.fromEntries(
    Array.from(
      Map.groupBy(rows, ({ credentials }) => credentials.length),
      ([length, members]) => [String(length), members.length],
    ),
  );
  expect(counts).toEqual(oracle.credentialsPerAccount);
  const membership = (filter: (row: (typeof rows)[number]) => boolean) =>
    rows.filter(filter).map(({ account }) => account.account);
  expect({
    dormant: membership(({ account }) => account.activity === "dormant"),
    knownEmpty: membership(
      ({ account, credentials, methods }) =>
        !credentials.length &&
        !methods.length &&
        Object.values(account.coverage).every((value) => value === "complete"),
    ),
    targetWithAssertion: membership(({ credentials }) =>
      credentials.some((row) => row.alg === -257 && row.lastAssertion !== null),
    ),
    pendingTargetProof: membership(({ credentials }) =>
      credentials.some(
        (row) =>
          row.alg === -257 &&
          row.state === "pendingProof" &&
          row.lastAssertion === null,
      ),
    ),
    recoveryCoverageGap: membership(
      ({ account, methods }) =>
        account.coverage.recovery !== "complete" &&
        methods.every((row) => row.kind !== "recovery"),
    ),
    overlappingDirectMethods: membership(
      ({ methods }) =>
        methods.filter(
          (row) =>
            row.kind === "direct" &&
            row.status === "approved" &&
            row.independent === "yes",
        ).length === 2,
    ),
    unknownAlgorithm: membership(({ credentials }) =>
      credentials.some(
        (row) =>
          row.alg === null &&
          row.persisted === null &&
          row.evidence.length === 0,
      ),
    ),
  }).toEqual(oracle.memberships);
  const snapshot = populationSnapshot(definition);
  expect(snapshot).toMatchObject({
    sourceClass: oracle.sourceClass,
    aliasNamespace: "synthetic-small-v1",
    accountUniverse: 6,
    coverage: {
      accounts: "complete",
      credentials: "partial",
      methods: "partial",
      sessions: "unknown",
    },
  });
});

test("streams in C2 table and key order, with scoped proof strictly after storage", () => {
  const records = [...populationRecords(definition, digest)];
  const data = inventory.parse({
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: populationSnapshot(definition),
    accounts: records.flatMap(({ table, row }) =>
      table === "accounts" ? [row] : [],
    ),
    credentials: records.flatMap(({ table, row }) =>
      table === "credentials" ? [row] : [],
    ),
    methods: records.flatMap(({ table, row }) =>
      table === "methods" ? [row] : [],
    ),
    evidence: records.flatMap(({ table, row }) =>
      table === "evidence" ? [row] : [],
    ),
  });
  expect(
    Object.fromEntries(
      Array.from(
        Map.groupBy(records, ({ table }) => table),
        ([table, rows]) => [table, rows.length],
      ),
    ),
  ).toEqual(oracle.tables);
  const order = records.map(({ table, row }) => {
    switch (table) {
      case "accounts":
        return `0:${row.account}`;
      case "credentials":
        return `1:${row.credential}`;
      case "methods":
        return `2:${row.account}:${row.method}`;
      case "evidence":
        return `3:${row.id}`;
    }
  });
  expect(order).toEqual(order.toSorted());
  const account = "a14-target-overlap-0000000";
  const target = "a14-target-overlap-0000000-c0001";
  const proof = data.evidence.filter((row) => row.subject === target);
  expect(proof).toEqual([
    expect.objectContaining({
      claim: "persist-credential",
      at: "2026-12-31T23:57:00.000Z",
    }),
    expect.objectContaining({ claim: "reachable-credential" }),
    expect.objectContaining({
      claim: "assert",
      at: "2026-12-31T23:59:00.000Z",
      artifactDigest: digest,
    }),
    expect.objectContaining({
      claim: "user-verification",
      artifactDigest: digest,
      outcome: "positive",
    }),
    expect.objectContaining({
      claim: "phishing-resistance",
      artifactDigest: digest,
      outcome: "positive",
    }),
  ]);
  for (const witness of proof) {
    expect(witness).toMatchObject({
      account,
      class: "imported-account-fact",
      subtype: null,
      source: "synthetic",
      scope: { rp: "demo", environment: "synthetic-a", alg: -257 },
    });
  }
  expect(
    data.credentials.find((row) => row.account === "a09-uncertain-0000000"),
  ).toMatchObject({
    alg: null,
    curve: null,
    environment: null,
    lastAssertion: null,
    persisted: null,
    usable: "unknown",
  });
});

test("input order cannot change witnesses or identities, even with prefix stratum IDs", () => {
  const overlap = sampleStratum("target-overlap");
  const prefix = { ...sampleStratum("empty"), id: "x" };
  const extension = { ...overlap, id: "x-0" };
  const source = { ...example, accountTotal: 3, strata: [prefix, extension] };
  const reordered = structuredClone(source);
  reordered.strata.reverse();
  for (const group of reordered.strata) {
    group.credentials.reverse();
    group.methods.reverse();
    for (const row of group.methods) row.factors.reverse();
  }
  const original = population.parse(source);
  const equivalent = population.parse(reordered);
  const sourceDigest = payloadDigest("population", original);
  const equivalentDigest = payloadDigest("population", equivalent);
  expect([...populationRecords(equivalent, equivalentDigest)]).toEqual([
    ...populationRecords(original, sourceDigest),
  ]);
  expect(
    [...generatePopulation(original, sourceDigest)].map(
      ({ account }) => account.account,
    ),
  ).toEqual(["a01-x-0000000", "a03-x-0-0000000", "a03-x-0-0000001"]);
});

test("an explicit empty universe emits no rows without inventing session coverage", () => {
  const empty = population.parse({ ...example, accountTotal: 0, strata: [] });
  expect(populationSnapshot(empty)).toMatchObject({
    accountUniverse: 0,
    coverage: {
      accounts: "complete",
      credentials: "complete",
      sessions: "unknown",
    },
  });
  expect([
    ...populationRecords(empty, payloadDigest("population", empty)),
  ]).toEqual([]);
});

test("a known last-activity instant cannot precede the same account's successful assertion", () => {
  const overlap = sampleStratum("target-overlap");
  const source = { ...example, accountTotal: 2, strata: [overlap] };
  const inconsistent = population.safeParse({
    ...source,
    strata: [{ ...overlap, lastActivity: "2026-12-31T23:58:59.999Z" }],
  });
  expect(inconsistent.success ? [] : inconsistent.error.issues).toMatchObject([
    {
      message: "INVALID_CHRONOLOGY",
      path: ["strata", 0, "credentials", 1, "lastAssertion"],
    },
  ]);
  const unknown = population.parse({
    ...source,
    strata: [{ ...overlap, lastActivity: null }],
  });
  const [owner] = generatePopulation(
    unknown,
    payloadDigest("population", unknown),
  );
  expect(owner).toMatchObject({ account: { lastActivity: null } });
});

test("rejects malformed profiles and preflights weighted resource limits", () => {
  const overlap = sampleStratum("target-overlap");
  const firstCredential = definition.strata.flatMap(
    (group) => group.credentials,
  )[0];
  if (!firstCredential) throw new Error("Missing example credential");
  const cases = [
    [{ ...example, accountTotal: 7 }, "POPULATION_TOTAL_MISMATCH"],
    [
      { ...example, accountTotal: 8, strata: [...example.strata, overlap] },
      "DUPLICATE_STRATUM",
    ],
    [
      { ...example, accountTotal: Number.MAX_SAFE_INTEGER },
      "POPULATION_RESOURCE_LIMIT",
    ],
    [
      {
        ...example,
        accountTotal: 500_000,
        strata: [{ ...overlap, count: 500_000 }],
      },
      "POPULATION_RESOURCE_LIMIT",
    ],
    [
      {
        ...example,
        accountTotal: 1,
        strata: [
          {
            ...overlap,
            count: 1,
            credentials: Array.from({ length: 820 }, (_, i) => ({
              ...firstCredential,
              id: `c-${i}`,
            })),
          },
        ],
      },
      "POPULATION_RESOURCE_LIMIT",
    ],
  ] as const;
  for (const [input, code] of cases) {
    const result = population.safeParse(input);
    expect(
      result.success ? [] : result.error.issues.map((issue) => issue.message),
    ).toContain(code);
  }
  expect(
    population.safeParse({
      ...example,
      accountTotal: 2,
      strata: [{ ...overlap, device: undefined }],
    }).success,
  ).toBe(false);
  expect(
    population.safeParse({
      ...example,
      accountTotal: 2,
      strata: [{ ...overlap, id: "x".repeat(65) }],
    }).success,
  ).toBe(false);
  expect(() =>
    populationRecords(
      { ...definition, accountTotal: Number.MAX_SAFE_INTEGER },
      digest,
    ),
  ).toThrow("POPULATION_RESOURCE_LIMIT");
});
