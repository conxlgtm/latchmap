import { expect, test } from "vitest";
import { decodeDocument } from "../src/contracts/read.ts";

const first = "2026-12-01T00:00:00.000Z";
const second = "2026-12-02T00:00:00.000Z";
const before = "2026-11-30T00:00:00.000Z";
const after = "2027-01-02T00:00:00.000Z";
const root = {
  id: "root",
  alg: -7,
  keyType: 2,
  curve: 1,
  state: "active",
  persisted: null,
  persistedAt: null,
  usable: "unknown",
  createdAt: first,
  lastAssertion: null,
  userVerified: null,
  phishingResistant: null,
  assurance: null,
  authority: { kind: "independent", at: first },
};
const leaf = {
  ...root,
  id: "leaf",
  createdAt: second,
  authority: { kind: "credential", credential: root.id, at: second },
};
const bound = {
  id: "bound",
  authority: root.id,
  count: 1,
  since: second,
  until: null,
};
const group = {
  id: "group",
  count: 1,
  activity: "unknown",
  lastActivity: null,
  device: null,
  environment: "synthetic",
  assurance: "standard",
  coverage: {
    credentials: "complete",
    alternatives: "complete",
    recovery: "complete",
  },
  credentials: [root, leaf],
  methods: [],
};

function source(...strata: (Record<string, unknown> & { count: number })[]) {
  return {
    kind: "population",
    schemaVersion: "1.0",
    sourceClass: "synthetic",
    rp: "demo",
    aliasNamespace: "synthetic-population",
    asOf: "2027-01-01T00:00:00.000Z",
    accountTotal: strata.reduce((sum, { count }) => sum + count, 0),
    strata,
  };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

function rejects(value: unknown, code: string, path: string) {
  expect(() => decodeDocument(encode(value))).toThrowError(
    expect.objectContaining({ code, path }),
  );
}

test.each([
  [
    { ...leaf, authority: { ...leaf.authority, credential: "absent" } },
    "INVALID_AUTHORITY",
    "/credential",
  ],
  [
    { ...leaf, authority: { ...leaf.authority, credential: leaf.id } },
    "INVALID_AUTHORITY",
    "/credential",
  ],
  [
    { ...leaf, authority: { ...leaf.authority, at: before } },
    "INVALID_CHRONOLOGY",
    "/at",
  ],
  [
    { ...leaf, authority: { ...leaf.authority, at: after } },
    "INVALID_CHRONOLOGY",
    "/at",
  ],
  [{ ...leaf, createdAt: null }, "INVALID_CHRONOLOGY", "/at"],
  [
    {
      ...leaf,
      independentAuthority: true,
      lastAssertion: "2026-12-03T00:00:00Z",
    },
    "INVALID_AUTHORITY",
    "",
  ],
] as const)(
  "rejects an invalid enrollment link (case %#)",
  (row, code, field) => {
    rejects(
      source({ ...group, credentials: [root, row] }),
      code,
      `/strata/0/credentials/1/authority${field}`,
    );
  },
);

test("rejects an equal-time cycle and a conflicting independent root", () => {
  const origin = { kind: "credential", at: first };
  rejects(
    source({
      ...group,
      credentials: [
        { ...root, authority: { ...origin, credential: leaf.id } },
        {
          ...leaf,
          createdAt: first,
          authority: { ...origin, credential: root.id },
        },
      ],
    }),
    "AUTHORITY_CYCLE",
    "/strata/0/credentials/1/authority/credential",
  );
  const inconsistent = {
    ...root,
    independentAuthority: false,
    lastAssertion: second,
  };
  rejects(
    source({ ...group, credentials: [inconsistent] }),
    "INVALID_AUTHORITY",
    "/strata/0/credentials/0/authority",
  );
});

test("credential and session references cannot cross strata", () => {
  const other = { ...group, id: "other", credentials: [root] };
  rejects(
    source({ ...group, credentials: [leaf] }, other),
    "INVALID_AUTHORITY",
    "/strata/0/credentials/0/authority/credential",
  );
  rejects(
    source({ ...group, credentials: [], sessions: [bound] }, other),
    "INVALID_AUTHORITY",
    "/strata/0/sessions/0/authority",
  );
});

test.each([
  [[bound, { ...bound, count: 2 }], "DUPLICATE_REFERENCE", "/1/id"],
  [[{ ...bound, since: after }], "INVALID_CHRONOLOGY", "/0/since"],
  [[{ ...bound, since: before }], "INVALID_CHRONOLOGY", "/0/since"],
  [[{ ...bound, until: second }], "INVALID_CHRONOLOGY", "/0/until"],
  [[{ ...bound, since: null, until: first }], "INVALID_CHRONOLOGY", "/0/until"],
  [[{ ...bound, token: "not-a-wire-field" }], "INVALID_DOCUMENT", "/0"],
  [null, "INVALID_DOCUMENT", ""],
] as const)(
  "rejects invalid grouped session facts (case %#)",
  (sessions, code, path) => {
    rejects(source({ ...group, sessions }), code, `/strata/0/sessions${path}`);
  },
);

test.each([0, -1, 1_000_001])("rejects session count %s", (count) => {
  rejects(
    source({ ...group, sessions: [{ ...bound, count }] }),
    "INVALID_DOCUMENT",
    "/strata/0/sessions/0/count",
  );
});

test("accepts an exact integer token but rejects one rounded to an integer", () => {
  const raw = JSON.stringify(
    source({ ...group, sessions: [{ ...bound, count: 91827 }] }),
  );
  const token = '"count":91827';
  const exact = raw.replace(token, '"count":1e6');
  expect(decodeDocument(Buffer.from(exact))).toMatchObject({
    strata: [{ sessions: [{ count: 1_000_000 }] }],
  });
  for (const literal of ["0.5", "1.0000000000000001"]) {
    const fractional = raw.replace(token, `"count":${literal}`);
    expect(() => decodeDocument(Buffer.from(fractional))).toThrowError(
      expect.objectContaining({ code: "INVALID_NUMBER" }),
    );
  }
});

test("preflights grouped session rows and enrollment witnesses without dropping them", () => {
  const sessions = Array.from({ length: 4095 }, (_, i) => ({
    ...bound,
    id: `s${i}`,
  }));
  const counted = { ...group, credentials: [root], sessions };
  const accepted = decodeDocument(
    encode(source({ ...counted, sessions: sessions.slice(1) })),
  );
  if (accepted.kind !== "population") throw new Error("Expected population");
  expect(accepted.strata[0]?.sessions).toHaveLength(4094);
  expect(accepted.strata[0]?.sessions).toContainEqual(sessions.at(-1));
  rejects(source(counted), "POPULATION_RESOURCE_LIMIT", "/strata/0");

  const heavy = {
    ...group,
    count: 2_000_000,
    credentials: [],
    sessions: sessions
      .slice(0, 5)
      .map((session) => ({ ...session, authority: null })),
  };
  rejects(source(heavy), "POPULATION_RESOURCE_LIMIT", "/strata/0/count");
});
