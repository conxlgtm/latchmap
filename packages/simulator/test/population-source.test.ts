import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import {
  payloadDigest,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
import { populationSize } from "@latchmap/core/population";
import { expect, test } from "vitest";
import example from "../../../examples/population-small.json" with { type: "json" };
import {
  generatePopulation,
  populationRecords,
  populationSnapshot,
} from "../src/generate.ts";
import {
  materializePopulation,
  replayMaterializedPopulation,
} from "../src/population-source.ts";

const definition = validatePopulationDefinition({
  ...example,
  strata: example.strata.map((stratum) =>
    stratum.id === "target-overlap"
      ? {
          ...stratum,
          sessions: [
            {
              id: "current",
              authority: "source",
              count: 3,
              since: null,
              until: null,
            },
          ],
        }
      : stratum,
  ),
});
const digest = payloadDigest("population", definition);

function stratum(id: string) {
  const match = definition.strata.find((row) => row.id === id);
  if (!match) throw new Error("Missing synthetic stratum");
  return match;
}

function expandedInventory(source = definition, sourceDigest = digest) {
  const records = [...populationRecords(source, sourceDigest)];
  return {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: populationSnapshot(source),
    accounts: records
      .filter((item) => item.table === "accounts")
      .map(({ row }) => row),
    credentials: records
      .filter((item) => item.table === "credentials")
      .map(({ row }) => row),
    methods: records
      .filter((item) => item.table === "methods")
      .map(({ row }) => row),
    evidence: records
      .filter((item) => item.table === "evidence")
      .map(({ row }) => row),
    sessions: records
      .filter((item) => item.table === "sessions")
      .map(({ row }) => row),
  };
}

function expandedData(source = definition, sourceDigest = digest) {
  return decodeAccountInventory(
    Buffer.from(JSON.stringify(expandedInventory(source, sourceDigest))),
  );
}

test("replays the generated identities and facts without copying bundles", () => {
  const expected = [...generatePopulation(definition, digest)];
  const handle = materializePopulation(definition, digest, expandedData());
  const replay = replayMaterializedPopulation(handle, digest);
  const first = [...replay];
  const second = [...replay];

  expect(handle).toEqual({
    kind: "materialized-synthetic",
    populationDigest: digest,
    accounts: expected.length,
  });
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
  for (const [index, bundle] of second.entries()) {
    expect(bundle).toBe(first[index]);
  }
});

test("replay cannot change cached account facts", () => {
  const handle = materializePopulation(definition, digest, expandedData());
  const replay = replayMaterializedPopulation(handle, digest);
  const bundle = [...replay].find(
    ({ account }) => account.cohort === "target-overlap",
  );
  const method = bundle?.methods[0];
  const proof = bundle?.evidence.find(
    ({ scope }) => typeof scope.alg === "object",
  );
  const session = bundle?.sessions[0];
  if (!bundle || !method?.factors || !proof || !session)
    throw new Error("Missing synthetic facts");

  expect(Reflect.set(handle, "accounts", 0)).toBe(false);
  expect(Reflect.set(bundle.account.coverage, "credentials", "unknown")).toBe(
    false,
  );
  expect(Reflect.set(bundle.credentials, "length", 0)).toBe(false);
  expect(Reflect.set(method.factors, 0, "changed")).toBe(false);
  expect(Reflect.set(proof.scope, "environment", null)).toBe(false);
  expect(Reflect.set(session, "count", 0)).toBe(false);
  expect([...replay]).toEqual([...generatePopulation(definition, digest)]);
});

test("rejects forged handles and mismatched digests or definitions", () => {
  const inventory = expandedData();
  const handle = materializePopulation(definition, digest, inventory);
  const other = { ...definition, aliasNamespace: "other-synthetic" };
  const otherDigest = payloadDigest("population", other);

  expect(() =>
    materializePopulation(definition, otherDigest, inventory),
  ).toThrow("POPULATION_DIGEST_MISMATCH");
  expect(() => replayMaterializedPopulation({ ...handle }, digest)).toThrow(
    "MATERIALIZED_POPULATION_MISMATCH",
  );
  expect(() => replayMaterializedPopulation(handle, otherDigest)).toThrow(
    "MATERIALIZED_POPULATION_MISMATCH",
  );
});

test("rejects an invalid definition even with its matching digest", () => {
  const group = stratum("empty");
  const invalid = { ...definition, accountTotal: 2, strata: [group, group] };

  expect(() =>
    materializePopulation(
      invalid,
      payloadDigest("population", invalid),
      expandedData(),
    ),
  ).toThrow(expect.objectContaining({ code: "DUPLICATE_STRATUM" }));
});

test("preflights the row budget including child rows and evidence", () => {
  const group = { ...stratum("target-overlap"), count: 1 };
  const single = { ...definition, accountTotal: 1, strata: [group] };
  const count = Math.floor(100_000 / populationSize(single).rows) + 1;
  const tooLarge = {
    ...single,
    accountTotal: count,
    strata: [{ ...group, count }],
  };
  const tooLargeDigest = payloadDigest("population", tooLarge);

  expect(() =>
    materializePopulation(tooLarge, tooLargeDigest, expandedData()),
  ).toThrow("POPULATION_MATERIALIZATION_LIMIT");
});

test("valid expanded rows cannot override cohort facts or omit a witness", () => {
  const expanded = expandedInventory();
  const account = expanded.accounts[0];
  if (!account) throw new Error("Missing expanded account");
  const bytes = Buffer.from(
    JSON.stringify({
      ...expanded,
      accounts: [
        { ...account, activity: "unknown" },
        ...expanded.accounts.slice(1),
      ],
    }),
  );
  expect(() =>
    materializePopulation(definition, digest, decodeAccountInventory(bytes)),
  ).toThrow("EXPANDED_POPULATION_MISMATCH: accounts");
  const withoutWitness = Buffer.from(
    JSON.stringify({
      ...expanded,
      evidence: expanded.evidence.slice(0, -1),
    }),
  );
  expect(() => decodeAccountInventory(withoutWitness)).toThrow(
    expect.objectContaining({ code: "UNKNOWN_EVIDENCE" }),
  );
});

test("checks account claims even when both cohorts have no session rows", () => {
  const empty = stratum("empty");
  const left = { ...empty, id: "left" };
  const next = { ...empty, id: "next" };
  const source = validatePopulationDefinition({
    ...definition,
    accountTotal: 2,
    strata: [
      { ...left, sessions: [], operationalGroup: "blue" },
      { ...next, operationalGroup: null },
    ],
  });
  const sourceDigest = payloadDigest("population", source);
  const inventory = expandedData(source, sourceDigest);
  const handle = materializePopulation(source, sourceDigest, inventory);
  const [known, unknown] = [
    ...replayMaterializedPopulation(handle, sourceDigest),
  ];

  expect(known).toMatchObject({
    account: {
      cohort: "left",
      sessionCoverage: "complete",
      operationalGroup: "blue",
    },
    sessions: [],
  });
  expect(unknown).toMatchObject({
    account: { cohort: "next", operationalGroup: null },
    sessions: [],
  });
  expect(unknown?.account).not.toHaveProperty("sessionCoverage");

  for (const strata of [
    [
      { ...left, operationalGroup: "blue" },
      { ...next, sessions: [], operationalGroup: null },
    ],
    [
      { ...left, sessions: [], operationalGroup: null },
      { ...next, operationalGroup: "blue" },
    ],
  ]) {
    const swapped = validatePopulationDefinition({ ...source, strata });
    expect(populationSnapshot(swapped)).toEqual(populationSnapshot(source));
    expect(() =>
      materializePopulation(
        swapped,
        payloadDigest("population", swapped),
        inventory,
      ),
    ).toThrow("EXPANDED_POPULATION_MISMATCH: accounts");
  }
});

test("decimal aliases are unpadded and emitted in byte order without collisions", () => {
  const empty = stratum("empty");
  const decimal = validatePopulationDefinition({
    ...definition,
    identity: "decimal-ordinal",
    accountTotal: 102,
    strata: [{ ...empty, count: 102 }],
  });
  const actual = [
    ...generatePopulation(decimal, payloadDigest("population", decimal)),
  ].map(({ account }) => account.account);
  expect(actual).toEqual(
    Array.from({ length: 102 }, (_, i) => String(i)).sort(),
  );
  expect(() =>
    validatePopulationDefinition({
      ...definition,
      identity: "decimal-ordinal",
    }),
  ).toThrow(
    expect.objectContaining({
      code: "INVALID_POPULATION_IDENTITY",
      path: "/identity",
    }),
  );
});
