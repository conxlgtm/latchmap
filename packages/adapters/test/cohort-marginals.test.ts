import { expect, test } from "vitest";
import {
  assumedCohortPopulation,
  type CohortMarginalsDocument,
  decodeDocument,
  summarizeMarginals,
  validationFacts,
} from "../src/contracts/index.ts";

const specimen: CohortMarginalsDocument = {
  kind: "cohort-marginals",
  schemaVersion: "1.0",
  sourceClass: "synthetic",
  rp: "fixture-rp",
  asOf: "2026-01-01T00:00:00Z",
  population: 100,
  marginals: [
    { id: "b", accounts: 60 },
    { id: "a", accounts: 60 },
  ],
  pairs: [{ left: "b", right: "a", relation: "unmeasured" }],
};

function document(input: unknown) {
  return decodeDocument(Buffer.from(JSON.stringify(input)));
}

function summaryFor(input = specimen) {
  const doc = document(input);
  if (doc.kind !== "cohort-marginals")
    throw new Error("Expected cohort marginals");
  return summarizeMarginals(doc);
}

function savedReport() {
  const summary = summaryFor();
  return {
    kind: "validation",
    schemaVersion: "1.0",
    inputKind: "cohort-marginals",
    summary,
    ...validationFacts(summary, []),
  };
}

test("normalizes aliases and fingerprints the reported aggregate", () => {
  const summary = summaryFor();
  expect(summary.input).toMatchObject({
    asOf: "2026-01-01T00:00:00.000Z",
    marginals: [
      { id: "a", accounts: 60 },
      { id: "b", accounts: 60 },
    ],
    pairs: [{ left: "a", right: "b", relation: "unmeasured" }],
  });
  expect(summary.pairs).toEqual([
    { left: "a", right: "b", relation: "unmeasured", min: 20, max: 60 },
  ]);
  expect(summaryFor(summary.input).semanticDigest).toBe(summary.semanticDigest);
  expect(
    summaryFor({ ...summary.input, rp: "other-rp" }).semanticDigest,
  ).not.toBe(summary.semanticDigest);
});

test("preserves compatible disjoint claims without treating them as measured", () => {
  const summary = summaryFor({
    ...specimen,
    marginals: [
      { id: "a", accounts: 40 },
      { id: "b", accounts: 60 },
    ],
    pairs: [{ left: "a", right: "b", relation: "declared-disjoint" }],
  });
  expect(summary.pairs).toEqual([
    { left: "a", right: "b", relation: "declared-disjoint", min: 0, max: 40 },
  ]);
});

test("does not add an undeclared pair or assume missing relations", () => {
  const summary = summaryFor({
    ...specimen,
    marginals: [...specimen.marginals, { id: "c", accounts: 100 }],
  });
  expect(summary.pairs).toEqual([
    { left: "a", right: "b", relation: "unmeasured", min: 20, max: 60 },
  ]);
});

test.each([0, 2_000_000])("accepts a population of %i", (population) => {
  const summary = summaryFor({
    ...specimen,
    population,
    marginals: [
      { id: "a", accounts: population },
      { id: "b", accounts: population },
    ],
  });
  expect(summary.pairs[0]).toMatchObject({ min: population, max: population });
});

test.each([
  [{ population: 2_000_001 }, "/population"],
  [{ population: 59 }, "/marginals/0/accounts"],
  [
    {
      marginals: [
        { id: "a", accounts: 0 },
        { id: "a", accounts: 0 },
      ],
    },
    "/marginals/1/id",
  ],
  [
    { pairs: [{ left: "b", right: "a", relation: "declared-disjoint" }] },
    "/pairs/0/relation",
  ],
  [
    { pairs: [{ left: "b", right: "b", relation: "unmeasured" }] },
    "/pairs/0/right",
  ],
  [
    { pairs: [{ left: "b", right: "c", relation: "unmeasured" }] },
    "/pairs/0/right",
  ],
  [
    {
      pairs: [
        ...specimen.pairs,
        { left: "a", right: "b", relation: "unmeasured" },
      ],
    },
    "/pairs/1",
  ],
] as const)("rejects invalid marginal input (case %#)", (change, path) => {
  expect(() => document({ ...specimen, ...change })).toThrowError(
    expect.objectContaining({ code: "INVALID_DOCUMENT", path }),
  );
});

test("rejects an overfull mutually disjoint group, not a chain of disjoint pairs", () => {
  const marginals = ["a", "b", "c", "d"].map((id) => ({ id, accounts: 40 }));
  const pairs = [
    { left: "a", right: "b", relation: "declared-disjoint" },
    { left: "b", right: "c", relation: "declared-disjoint" },
    { left: "c", right: "d", relation: "declared-disjoint" },
  ] as const;
  expect(document({ ...specimen, marginals, pairs }).kind).toBe(
    "cohort-marginals",
  );
  expect(() =>
    document({
      ...specimen,
      marginals,
      pairs: [
        ...pairs,
        { left: "a", right: "c", relation: "declared-disjoint" },
      ],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "CONTRADICTORY_COHORT_CLAIMS",
      path: "/pairs",
    }),
  );
});

const ringPairs: CohortMarginalsDocument["pairs"] = (
  [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
    ["d", "e"],
    ["a", "e"],
  ] as const
).map(([left, right]) => ({ left, right, relation: "declared-disjoint" }));
const ringMarginals = ["a", "b", "c", "d", "e"].map((id) => ({
  id,
  accounts: 1,
}));

test("rejects a two-account odd ring and accepts the same claims in three", () => {
  const input = {
    ...specimen,
    population: 3,
    marginals: ringMarginals,
    pairs: ringPairs,
  };
  const reordered = {
    ...input,
    marginals: [...input.marginals].reverse(),
    pairs: input.pairs
      .map(({ left, right, relation }) => ({
        left: right,
        right: left,
        relation,
      }))
      .reverse(),
  };
  expect(summaryFor(reordered)).toEqual(summaryFor(input));
  for (const order of [input, reordered]) {
    expect(() => document({ ...order, population: 2 })).toThrowError(
      expect.objectContaining({
        code: "CONTRADICTORY_COHORT_CLAIMS",
        path: "/pairs",
      }),
    );
  }
});

test("accepts a weighted odd ring that needs more than first fit in alias order", () => {
  const summary = summaryFor({
    ...specimen,
    population: 5,
    marginals: [
      { id: "a", accounts: 1 },
      { id: "b", accounts: 2 },
      { id: "c", accounts: 2 },
      { id: "d", accounts: 2 },
      { id: "e", accounts: 3 },
    ],
    pairs: ringPairs,
  });
  expect(summary.pairs).toContainEqual({
    left: "d",
    right: "e",
    relation: "declared-disjoint",
    min: 0,
    max: 2,
  });
});

test("accepts a bipartite ring that fails first fit in alias order", () => {
  const ring = [
    ["a", "c"],
    ["c", "d"],
    ["d", "b"],
    ["b", "e"],
    ["e", "f"],
    ["f", "a"],
  ] as const;
  const summary = summaryFor({
    ...specimen,
    population: 2,
    marginals: [...ringMarginals, { id: "f", accounts: 1 }],
    pairs: [
      ...ring.map(([left, right]) => ({
        left,
        right,
        relation: "declared-disjoint" as const,
      })),
      { left: "a", right: "d", relation: "unmeasured" },
    ],
  });
  expect(summary.pairs).toContainEqual({
    left: "a",
    right: "d",
    relation: "unmeasured",
    min: 0,
    max: 1,
  });
});

test("requires a witness for non-ring claims that pass the clique checks", () => {
  const input: CohortMarginalsDocument = {
    ...specimen,
    population: 3,
    marginals: [...ringMarginals, { id: "hub", accounts: 1 }],
    pairs: [
      ...ringPairs,
      ...ringMarginals.map(({ id }) => ({
        left: id,
        right: "hub",
        relation: "declared-disjoint" as const,
      })),
    ],
  };
  expect(() => document(input)).toThrowError(
    expect.objectContaining({
      code: "COHORT_DISJOINTNESS_UNVERIFIED",
      path: "/pairs",
    }),
  );
  const summary = summaryFor({ ...input, population: 4 });
  const report = {
    ...savedReport(),
    ...validationFacts(summary, []),
    summary: { ...summary, input: { ...summary.input, population: 3 } },
  };
  expect(() => document(report)).toThrowError(
    expect.objectContaining({
      code: "COHORT_DISJOINTNESS_UNVERIFIED",
      path: "/summary/input/pairs",
    }),
  );
});

test.each([
  {
    neighbors: [
      ["a", "c"],
      ["b", "c"],
    ],
    feasible: 1,
  },
  {
    neighbors: [
      ["a", "c"],
      ["c", "d"],
      ["b", "d"],
    ],
    feasible: 0,
  },
] as const)(
  "checks the proposed split against other declared disjoint sets ($feasible fits)",
  ({ neighbors, feasible }) => {
    const ids = new Set(neighbors.flat());
    const report = summaryFor({
      ...specimen,
      population: 2,
      marginals: Array.from(ids, (id) => ({ id, accounts: 1 })),
      pairs: [
        { left: "a", right: "b", relation: "unmeasured" },
        ...neighbors.map(([left, right]) => ({
          left,
          right,
          relation: "declared-disjoint" as const,
        })),
      ],
    });
    expect(
      report.pairs.find(({ left, right }) => left === "a" && right === "b"),
    ).toMatchObject({ min: 0, max: 1 });
    const profile = {
      activity: "unknown",
      lastActivity: null,
      device: null,
      environment: null,
      assurance: "standard",
      coverage: {
        credentials: "unknown",
        alternatives: "unknown",
        recovery: "unknown",
      },
      credentials: [],
      methods: [],
    } as const;
    const options = {
      aliasNamespace: "conditional",
      left: "a",
      right: "b",
      profiles: {
        both: profile,
        "left-only": profile,
        "right-only": profile,
        neither: profile,
      },
    };
    const variant = assumedCohortPopulation(report.input, {
      ...options,
      overlap: feasible,
    });
    expect(variant.strata.map(({ id, count }) => [id, count])).toEqual(
      feasible === 1
        ? [
            ["both", 1],
            ["neither", 1],
          ]
        : [
            ["left-only", 1],
            ["right-only", 1],
          ],
    );
    expect(() =>
      assumedCohortPopulation(report.input, {
        ...options,
        overlap: 1 - feasible,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INVALID_COHORT_ALLOCATION",
        path: "/allocation/overlap",
      }),
    );
  },
);

test.each([
  ['"population":100', '"population":100.0000000000000001', "/population"],
  ['"accounts":60', '"accounts":60.0000000000000001', "/marginals/0/accounts"],
])("rejects inexact integers in input (case %#)", (integer, fraction, path) => {
  const input = JSON.stringify(specimen).replace(integer, fraction);
  expect(() => decodeDocument(Buffer.from(input))).toThrowError(
    expect.objectContaining({ code: "INVALID_NUMBER", path }),
  );
});

test.each([
  [
    '"population":100',
    '"population":100.0000000000000001',
    "/summary/input/population",
  ],
  [
    '"accounts":60',
    '"accounts":60.0000000000000001',
    "/summary/input/marginals/0/accounts",
  ],
  ['"min":20', '"min":20.0000000000000001', "/summary/pairs/0/min"],
  ['"max":60', '"max":60.0000000000000001', "/summary/pairs/0/max"],
])(
  "rejects inexact integers in saved reports (case %#)",
  (integer, fraction, path) => {
    const input = JSON.stringify(savedReport()).replace(integer, fraction);
    expect(() => decodeDocument(Buffer.from(input))).toThrowError(
      expect.objectContaining({ code: "INVALID_NUMBER", path }),
    );
  },
);

test("saved reports check bounds, digest, and normalized input", () => {
  const report = savedReport();
  expect(document(report)).toMatchObject({
    disposition: { evidence: "not-applicable", decision: "unevaluated" },
    summary: { basis: "marginal-bounds" },
  });
  const summary = report.summary;
  for (const [change, path] of [
    [{ pairs: [{ ...summary.pairs[0], min: 0 }] }, "/summary/pairs/0/min"],
    [{ semanticDigest: "0".repeat(64) }, "/summary/semanticDigest"],
    [
      {
        input: {
          ...summary.input,
          marginals: [...summary.input.marginals].reverse(),
        },
      },
      "/summary/input/marginals/1",
    ],
    [
      { input: { ...summary.input, asOf: specimen.asOf } },
      "/summary/input/asOf",
    ],
  ] as const) {
    expect(() =>
      document({ ...report, summary: { ...summary, ...change } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_DOCUMENT", path }));
  }
});
