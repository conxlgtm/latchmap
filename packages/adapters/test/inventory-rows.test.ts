import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { z } from "zod";
import manifest from "../../../fixtures/contracts/documents/valid-manifest.json" with { type: "json" };
import { inventoryRows } from "../src/contracts/inventory-rows.ts";
import { evidence } from "../src/contracts/wire.ts";

const portable = new Ajv2020({ strict: true }).compile(
  z.toJSONSchema(inventoryRows, { target: "draft-2020-12", io: "input" }),
);
const owner = { rp: "rp-001", account: "a" };
const account = { ...owner, assurance: "local", coverage: "inherit" };
const credential = {
  ...owner,
  credential: "c",
  alg: -7,
  state: "pendingProof",
  persisted: null,
  usable: "unknown",
  lastAssertion: null,
  evidence: [],
};
const method = {
  ...owner,
  method: "m",
  kind: "recovery",
  status: "unknown",
  assurance: null,
  independent: "unknown",
  evidence: [],
};
const inventory = {
  kind: "inventory",
  schemaVersion: "1.0",
  snapshot: manifest.snapshot,
  accounts: [account],
  credentials: [credential],
  methods: [method],
  evidence: [],
};
function reject(value: unknown) {
  expect(portable(value)).toBe(false);
  expect(inventoryRows.safeParse(value).success).toBe(false);
}

test("unknown key properties and unrecorded proof stay distinct from known values", () => {
  const credentials = [
    credential,
    {
      ...credential,
      credential: "d",
      alg: null,
      keyType: null,
      curve: null,
      backupState: null,
    },
    {
      ...credential,
      credential: "e",
      alg: -2147483648,
      keyType: 2147483647,
      curve: { state: "not-applicable" },
      backupState: false,
    },
    {
      ...credential,
      credential: "f",
      alg: 2147483647,
      keyType: -2147483648,
      curve: 0,
    },
  ];
  const value = { ...inventory, credentials };
  expect(portable(value)).toBe(true);
  const parsed = inventoryRows.parse(value);
  expect(parsed.credentials).toStrictEqual(credentials);
  expect(parsed.sessions).toStrictEqual([]);
  expect(parsed.snapshot.coverage.sessions).toBe("unknown");
});

test("numeric fields reject out-of-range and coerced input", () => {
  for (const key of ["alg", "curve", "keyType"]) {
    for (const value of [-2147483649, 2147483648, 0.5, "-7", true]) {
      reject({ ...inventory, credentials: [{ ...credential, [key]: value }] });
    }
  }
  for (const fields of [
    { persisted: "false" },
    { usable: true },
    { evidence: null },
    { evidence: [null] },
    { evidence: ["e", "e"] },
    { account: "rp:a" },
    { curve: { state: "unknown" } },
    { keyType: { state: "not-applicable", value: 0 } },
    {
      authority: {
        kind: "independent",
        evidence: null,
        at: manifest.snapshot.asOf,
      },
    },
    { authority: { kind: "unknown", credential: "c" } },
    { privateKey: "secret" },
  ])
    reject({ ...inventory, credentials: [{ ...credential, ...fields }] });
});

test("required fields cannot disappear from a sparse inventory", () => {
  for (const key of ["accounts", "credentials", "methods", "evidence"]) {
    reject(
      Object.fromEntries(
        Object.entries(inventory).filter(([name]) => name !== key),
      ),
    );
  }
  for (const key of Object.keys(credential)) {
    const sparse = Object.fromEntries(
      Object.entries(credential).filter(([name]) => name !== key),
    );
    reject({ ...inventory, credentials: [sparse] });
  }
  reject({ ...inventory, sessions: null });
  reject({ ...inventory, evidence: [null] });
  reject({ ...inventory, accounts: [{ ...account, coverage: {} }] });
});

test("unknown method dependencies stay distinct from empty and case-sensitive sets", () => {
  for (const fields of [
    { algorithms: null, factors: null, available: null },
    { algorithms: [], factors: [], available: "unknown" },
    {
      algorithms: [-257, 2147483647],
      factors: ["Pin", "pin"],
      available: "no",
    },
  ]) {
    const value = { ...inventory, methods: [{ ...method, ...fields }] };
    expect(portable(value)).toBe(true);
    expect(inventoryRows.parse(value).methods).toStrictEqual(value.methods);
  }
  for (const fields of [
    { algorithms: [-7, -7] },
    { factors: ["pin", "pin"] },
    { independent: true },
    { evidence: null },
  ]) {
    reject({ ...inventory, methods: [{ ...method, ...fields }] });
  }
});

test("session summaries preserve unknown lineage and reject identifiers", () => {
  const session = {
    ...owner,
    authority: null,
    count: 0,
    since: null,
    until: null,
    incidentExposure: "unknown",
    evidence: [],
  };
  const value = { ...inventory, sessions: [session] };
  expect(portable(value)).toBe(true);
  expect(inventoryRows.parse(value).sessions).toStrictEqual([session]);
  for (const fields of [
    { token: "token" },
    { count: null },
    { count: -1 },
    { count: 2 ** 53 },
    { evidence: null },
  ]) {
    reject({ ...inventory, sessions: [{ ...session, ...fields }] });
  }
});

test("only inventory claims can identify the owning account", () => {
  const claim = {
    id: "proof",
    claim: "assertion",
    subject: "c",
    source: "ledger",
    scope: {
      rp: owner.rp,
      environment: null,
      alg: { state: "not-applicable" },
    },
    at: manifest.snapshot.asOf,
    expiresAt: null,
    outcome: "inconclusive",
    confidence: "low",
    rationale: "Unknown environment.",
    artifactDigest: null,
    class: "observed",
    subtype: "server-only",
    account: owner.account,
  };
  const value = { ...inventory, evidence: [claim] };
  expect(portable(value)).toBe(true);
  expect(inventoryRows.parse(value).evidence).toStrictEqual([claim]);
  expect(evidence.safeParse(claim).success).toBe(false);
  reject({ ...inventory, evidence: [{ ...claim, account: null }] });
  expect(
    inventoryRows.safeParse({
      ...inventory,
      evidence: [{ ...claim, expiresAt: claim.at }],
    }).success,
  ).toBe(false);
});
