import { createHash } from "node:crypto";
import { populationSize } from "@latchmap/core/population";
import { expect, test } from "vitest";
import example from "../../../examples/population-small.json" with { type: "json" };
import oracle from "../../../examples/population-small-oracle.json" with { type: "json" };
import {
  canonicalInventoryLines,
  payloadDigest,
} from "../../adapters/src/contracts/canonical.ts";
import { inventory } from "../../adapters/src/contracts/inventory.ts";
import { population } from "../../adapters/src/contracts/population.ts";
import {
  generatePopulation,
  populationRecords,
  populationSnapshot,
} from "../src/generate.ts";

const definition = population.parse(example);
const digest = payloadDigest("population", definition);

function lines(source: typeof definition, sourceDigest: string) {
  return canonicalInventoryLines(
    {
      kind: "inventory",
      schemaVersion: "1.0",
      snapshot: populationSnapshot(source),
    },
    populationRecords(source, sourceDigest),
  );
}

function decodeLines(lines: Iterable<string>) {
  const [header, ...records] = lines;
  if (!header) throw new Error("Missing inventory header");
  const metadata: unknown = JSON.parse(header);
  if (metadata === null || typeof metadata !== "object") {
    throw new Error("Invalid inventory header");
  }
  const tables: Record<string, unknown[]> = {
    accounts: [],
    credentials: [],
    methods: [],
    evidence: [],
    sessions: [],
  };
  for (const line of records) {
    const record: unknown = JSON.parse(line);
    if (
      record === null ||
      typeof record !== "object" ||
      !("table" in record) ||
      typeof record.table !== "string" ||
      !Object.hasOwn(tables, record.table) ||
      !("row" in record)
    ) {
      throw new Error("Invalid inventory record");
    }
    const rows = tables[record.table];
    if (!rows) throw new Error("Invalid inventory table");
    rows.push(record.row);
  }
  return inventory.parse({ ...metadata, ...tables });
}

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

test("omitted metadata preserves the accepted population digest and line bytes", () => {
  expect(digest).toBe(
    "52c6b770a6e14e4a759679090a881712af7d43618446f6d5f55f9baabef5e08c",
  );
  const hash = createHash("sha256");
  for (const line of lines(definition, digest)) hash.update(line);
  expect(hash.digest("hex")).toBe(
    "11b8bc2082934562efabd4511ae47131167baefd25176f7e121062d418d7bf87",
  );
});

test("streams in C2 table and key order, with scoped proof strictly after storage", () => {
  const records = [...populationRecords(definition, digest)];
  const data = decodeLines(lines(definition, digest));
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
      case "sessions":
        return `4:${row.account}`;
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

test("round-trips grouped sessions and separate enrollment and assertion evidence", () => {
  const overlap = sampleStratum("target-overlap");
  const [root, leaf] = overlap.credentials;
  if (!root?.createdAt || !leaf?.createdAt) {
    throw new Error("Missing dated example credentials");
  }
  const populated = {
    ...overlap,
    criticality: "critical",
    operationalGroup: "blue",
    credentials: [
      {
        ...root,
        authority: { kind: "independent", at: root.createdAt },
        independentAuthority: true,
      },
      {
        ...leaf,
        authority: {
          kind: "credential",
          credential: root.id,
          at: leaf.createdAt,
        },
      },
      { ...root, id: "z-assertion-only", independentAuthority: true },
      {
        ...root,
        id: "zz-enrollment-only",
        authority: { kind: "independent", at: root.createdAt },
        persisted: null,
        persistedAt: null,
        usable: "unknown",
        lastAssertion: null,
        userVerified: null,
        phishingResistant: null,
      },
    ],
    sessions: [
      {
        id: "a-leaf",
        authority: leaf.id,
        count: 5,
        since: leaf.createdAt,
        until: "2027-01-02T00:00:00Z",
      },
      {
        id: "b-unbound",
        authority: null,
        count: 2,
        since: null,
        until: null,
      },
      {
        id: "z-root",
        authority: root.id,
        count: 1_000_000,
        since: "2026-12-01T00:00:00Z",
        until: null,
      },
    ],
  };
  const knownEmpty = {
    ...sampleStratum("empty"),
    criticality: null,
    operationalGroup: null,
    sessions: [],
  };
  const unknown = sampleStratum("dormant");
  const source = population.parse({
    ...example,
    accountTotal: 4,
    strata: [populated, knownEmpty, unknown],
  });
  const sourceDigest = payloadDigest("population", source);
  const stream = [...lines(source, sourceDigest)];
  const permuted = population.parse({
    ...source,
    strata: [
      unknown,
      knownEmpty,
      {
        ...populated,
        credentials: populated.credentials.toReversed(),
        sessions: populated.sessions.toReversed(),
      },
    ],
  });
  expect(payloadDigest("population", permuted)).toBe(sourceDigest);
  expect([...lines(permuted, sourceDigest)]).toEqual(stream);

  const data = decodeLines(stream);
  expect(data.snapshot.coverage.sessions).toBe("partial");
  const bundles = [...generatePopulation(source, sourceDigest)];
  const dormant = bundles.find(({ account }) => account.cohort === "dormant");
  expect(dormant?.sessions).toEqual([]);
  expect(dormant?.account).not.toHaveProperty("sessionCoverage");
  expect(dormant?.account).not.toHaveProperty("operationalGroup");
  const empty = bundles.find(({ account }) => account.cohort === "empty");
  expect(empty).toMatchObject({
    account: {
      criticality: null,
      sessionCoverage: "complete",
      operationalGroup: null,
    },
    sessions: [],
  });
  const modeled = bundles.filter(
    ({ account }) => account.cohort === populated.id,
  );
  expect(bundles.map(({ account }) => account)).toEqual(data.accounts);
  for (const { account } of modeled) {
    expect(account).toMatchObject({
      sessionCoverage: "complete",
      operationalGroup: "blue",
    });
  }
  const owners = ["a14-target-overlap-0000000", "a14-target-overlap-0000001"];
  expect(
    data.accounts
      .filter(({ criticality }) => criticality === "critical")
      .map(({ account }) => account),
  ).toEqual(owners);
  expect(
    data.accounts.find(({ cohort }) => cohort === "dormant"),
  ).not.toHaveProperty("criticality");
  expect(data.sessions).toEqual(
    owners.flatMap((account) =>
      [
        { authority: null, count: 2, since: null, until: null },
        {
          authority: `${account}-c0000`,
          count: 1_000_000,
          since: "2026-12-01T00:00:00.000Z",
          until: null,
        },
        {
          authority: `${account}-c0001`,
          count: 5,
          since: "2026-12-31T23:57:00.000Z",
          until: "2027-01-02T00:00:00.000Z",
        },
      ].map((session) => ({
        ...session,
        rp: "demo",
        account,
        incidentExposure: "unknown",
        evidence: [],
      })),
    ),
  );
  expect(modeled.flatMap(({ sessions }) => sessions)).toEqual(data.sessions);
  expect(populationSize(source)).toEqual({
    accounts: data.accounts.length,
    credentials: data.credentials.length,
    methods: data.methods.length,
    evidence: data.evidence.length,
    sessions: data.sessions.length,
    rows: stream.length - 1,
  });
  for (const account of owners) {
    const origin = `${account}-c0000`;
    const enrollment = `e-${origin}-6`;
    expect(
      data.credentials.find(({ credential }) => credential === origin),
    ).toMatchObject({
      authority: {
        kind: "independent",
        evidence: enrollment,
        at: "2026-11-01T00:00:00.000Z",
      },
    });
    expect(
      data.evidence.filter(
        ({ subject, claim }) =>
          subject === origin && claim === "independent-authority",
      ),
    ).toMatchObject([
      {
        id: `e-${origin}-5`,
        at: "2026-12-31T23:58:00.000Z",
        outcome: "positive",
      },
      {
        id: enrollment,
        account,
        at: "2026-11-01T00:00:00.000Z",
        outcome: "positive",
        source: "synthetic",
        scope: { rp: "demo", alg: -7, environment: "synthetic-a" },
        artifactDigest: sourceDigest,
      },
    ]);
    expect(
      data.credentials.find(
        ({ credential }) => credential === `${account}-c0001`,
      ),
    ).toMatchObject({
      authority: {
        kind: "credential",
        rp: "demo",
        account,
        credential: origin,
        at: "2026-12-31T23:57:00.000Z",
      },
    });
    expect(
      data.credentials.find(
        ({ credential }) => credential === `${account}-c0002`,
      ),
    ).not.toHaveProperty("authority");
    const onlyEnrollment = `${account}-c0003`;
    expect(
      data.credentials.find(({ credential }) => credential === onlyEnrollment),
    ).toMatchObject({
      lastAssertion: null,
      evidence: [`e-${onlyEnrollment}-0`],
      authority: {
        kind: "independent",
        evidence: `e-${onlyEnrollment}-0`,
        at: "2026-11-01T00:00:00.000Z",
      },
    });
  }
  const complete = population.parse({
    ...example,
    accountTotal: 3,
    strata: [populated, knownEmpty],
  });
  expect(populationSnapshot(complete).coverage.sessions).toBe("complete");
  expect(
    decodeLines(lines(complete, payloadDigest("population", complete)))
      .sessions,
  ).toEqual(data.sessions);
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
