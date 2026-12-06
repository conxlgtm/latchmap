import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { credentialFacts } from "@latchmap/core/inventory-model";
import { Ajv2020, type Schema } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import sample from "../../../fixtures/domain/scoped-accounts.json" with { type: "json" };
import {
  decodeAccountInventory,
  loadAccountModel,
} from "../src/account-model.ts";

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const labeled = bytes(sample);

test("a scope, not a person or a credential, determines account identity", () => {
  const model = loadAccountModel(labeled);
  expect([
    model.observedAccounts,
    model.declaredUniverse,
    model.unobservedAccounts,
  ]).toEqual([4, 5, 1]);
  expect(
    model.accounts.map((b) => [
      b.account.rp,
      b.account.account,
      b.credentials.map((c) => c.credential),
      b.methods.map((m) => m.method),
      b.sessions.map((s) => s.count),
    ]),
  ).toEqual([
    ["demo", "00", [], [], []],
    ["demo", "01", ["s1", "t1"], [], [2]],
    ["demo", "1", [], ["support"], []],
    ["other", "01", ["s1"], [], []],
  ]);
  const company = model.accounts[1];
  const peer = model.accounts[3];
  assert(company && peer);
  expect(company.coverage).toEqual({
    credentials: "complete",
    alternatives: "partial",
    recovery: "partial",
  });
  const old = company.credentials[0];
  const pending = company.credentials[1];
  const unknown = peer.credentials[0];
  assert(old && pending && unknown);
  const measure = (c: typeof old) =>
    credentialFacts(c, model.snapshot.asOf, 7 * 86400000);
  expect(measure(old)).toEqual(["UNKNOWN_CURVE", "STALE_ASSERTION"]);
  expect(measure(pending)).toEqual([
    "PENDING_PROOF",
    "MISSING_ASSERTION",
    "UNKNOWN_REACHABILITY",
  ]);
  expect(measure(unknown)).toEqual([
    "MISSING_ALGORITHM",
    "UNKNOWN_KEY_TYPE",
    "UNKNOWN_CURVE",
    "MISSING_ASSERTION",
    "UNKNOWN_REACHABILITY",
  ]);
  expect(pending.authority).toMatchObject({
    kind: "credential",
    rp: "demo",
    account: "01",
    credential: "s1",
  });
});

test("the public inventory schema accepts the independently authored model fixture", () => {
  const schema: unknown = JSON.parse(
    readFileSync(
      new URL("../../../schemas/v1/inventory.schema.json", import.meta.url),
      "utf8",
    ),
  );
  const ajv = new Ajv2020({ strict: true, ownProperties: true });
  const meta = ajv.getSchema<Schema>(
    "https://json-schema.org/draft/2020-12/schema",
  );
  assert(meta && !("$async" in meta) && meta(schema));
  const validate = ajv.compile(schema);
  expect(validate(sample)).toBe(true);
  expect(
    validate({
      ...sample,
      credentials: [
        {
          rp: "demo",
          account: "01",
          credential: "raw-data",
          publicKey: "not-a-field",
        },
      ],
    }),
  ).toBe(false);
});

test("rejects rounded algorithm IDs, session counts, and future revisions before the model is built", () => {
  const altered = {
    ...sample,
    credentials: sample.credentials.map((c, i) =>
      i === 0 ? { ...c, alg: "numeric-marker" } : c,
    ),
  };
  const raw = JSON.stringify(altered).replace(
    '"numeric-marker"',
    "-257.0000000000000001",
  );
  expect(() => loadAccountModel(Buffer.from(raw))).toThrowError(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/credentials/0/alg",
    }),
  );
  const session = {
    ...sample,
    sessions: sample.sessions.map((s) => ({ ...s, count: "numeric-marker" })),
  };
  expect(() =>
    decodeAccountInventory(
      Buffer.from(
        JSON.stringify(session).replace(
          '"numeric-marker"',
          "2.0000000000000001",
        ),
      ),
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/sessions/0/count",
    }),
  );
  expect(() =>
    decodeAccountInventory(
      Buffer.from(
        raw.replace('"schemaVersion":"1.0"', '"schemaVersion":"2.0"'),
      ),
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "UNSUPPORTED_VERSION",
      path: "/schemaVersion",
    }),
  );
});

test("a malformed date or cross-owner credential cannot enter the model", () => {
  const first = sample.credentials[0];
  assert(first);
  const invalid = {
    ...sample,
    credentials: [
      { ...first, createdAt: "2027-02-30T00:00:00Z" },
      ...sample.credentials.slice(1),
    ],
  };
  expect(() => loadAccountModel(bytes(invalid))).toThrowError(
    expect.objectContaining({
      code: "INVALID_UTC",
      path: "/credentials/0/createdAt",
    }),
  );
  const duplicate = { ...first, account: "1" };
  expect(() =>
    loadAccountModel(
      bytes({ ...sample, credentials: [...sample.credentials, duplicate] }),
    ),
  ).toThrowError(expect.objectContaining({ code: "DUPLICATE_CREDENTIAL" }));
  expect(() =>
    loadAccountModel(
      bytes({
        ...sample,
        snapshot: { ...sample.snapshot, accountUniverse: 3 },
      }),
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "ACCOUNT_UNIVERSE_TOO_SMALL",
      path: "/snapshot/accountUniverse",
    }),
  );
});

test("an omitted later success cannot make a fresh credential look stale", () => {
  const old = sample.evidence.find((record) => record.id === "demo-assert");
  assert(old);
  const later = { ...old, id: "demo-fresh-assert", at: "2027-01-31T12:00:00Z" };
  function withProof(reportLatest: boolean) {
    return {
      ...sample,
      evidence: [...sample.evidence, later],
      credentials: sample.credentials.map((row) =>
        row.rp === "demo" && row.credential === "s1"
          ? {
              ...row,
              lastAssertion: reportLatest ? later.at : row.lastAssertion,
              evidence: [...row.evidence, later.id],
            }
          : row,
      ),
    };
  }
  expect(() => loadAccountModel(bytes(withProof(false)))).toThrowError(
    expect.objectContaining({
      code: "INVALID_PROOF_STATE",
      path: "/credentials/2/lastAssertion",
    }),
  );
  const model = loadAccountModel(bytes(withProof(true)));
  const source = model.accounts[1]?.credentials[0];
  assert(source);
  expect(credentialFacts(source, model.snapshot.asOf, 7 * 86400000)).toEqual([
    "UNKNOWN_CURVE",
  ]);
});

test("approval does not establish an independent recovery route", () => {
  const withoutWitness = {
    ...sample,
    methods: sample.methods.map((m) => ({
      ...m,
      evidence: m.evidence.filter((id) => id !== "demo-independent"),
    })),
  };
  expect(() => loadAccountModel(bytes(withoutWitness))).toThrowError(
    expect.objectContaining({
      code: "MISSING_PATH_EVIDENCE",
      path: "/methods/0/evidence",
    }),
  );
});
