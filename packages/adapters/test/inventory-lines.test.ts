import assert from "node:assert/strict";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import sample from "../../../fixtures/domain/scoped-accounts.json" with { type: "json" };
import {
  decodeAccountInventory,
  inventoryLineDecoder,
  InventoryLimitError,
} from "../src/account-model.ts";
import { decodeDocument } from "../src/contracts/read.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const bytes = (data: unknown) => Buffer.from(JSON.stringify(data));
const {
  kind,
  schemaVersion,
  snapshot,
  accounts,
  credentials,
  evidence,
  methods,
  sessions,
} = sample;
const header = { kind, schemaVersion, snapshot };
const account = accounts[0];
const credential = credentials[0];
const record = evidence[0];
const session = sessions[0];
assert(account && credential && record && session);

const empty = {
  ...header,
  snapshot: { ...snapshot, accountUniverse: 0 },
  accounts: [],
  credentials: [],
  methods: [],
  evidence: [],
};

function open(limits?: Parameters<typeof inventoryLineDecoder>[0]) {
  const reader = inventoryLineDecoder(limits);
  reader.push(bytes(header), 1);
  return reader;
}

function fails(action: () => unknown, code: string, path: string) {
  expect(action).toThrowError(expect.objectContaining({ code, path }));
}

test("the line schema and reader use the inventory row shapes", () => {
  const ajv = new Ajv2020({ strict: true, ownProperties: true });
  const validHeader = ajv.compile(exportSchema("inventory-line-header"));
  const validRecord = ajv.compile(exportSchema("inventory-line-record"));
  expect(validHeader(header)).toBe(true);
  expect(validHeader({ ...header, accounts: [] })).toBe(false);
  expect(validRecord({ table: "accounts", row: account })).toBe(true);
  expect(validRecord({ table: "accounts", row: credential })).toBe(false);

  const rows = [
    ...methods.map((row) => ({ table: "methods", row })),
    ...sessions.map((row) => ({ table: "sessions", row })),
    ...evidence.map((row) => ({ table: "evidence", row })),
    ...credentials.map((row) => ({ table: "credentials", row })),
    ...accounts.map((row) => ({ table: "accounts", row })),
  ];
  const reader = open();
  for (const [i, row] of rows.entries()) reader.push(bytes(row), i + 2);
  const result = reader.finish();
  expect(result).toEqual(decodeAccountInventory(bytes(sample)));
  expect(result.credentials.map((row) => row.alg)).toContain(-257);
  expect(result.accounts).toHaveLength(4);
});

test.each([
  ["complete", 0],
  ["partial", 2],
  ["unknown", null],
] as const)(
  "a header alone preserves %s account coverage",
  (coverage, universe) => {
    const metadata = {
      ...snapshot,
      accountUniverse: universe,
      coverage: { ...snapshot.coverage, accounts: coverage },
    };
    const reader = inventoryLineDecoder({ maxRows: 0, maxAccounts: 0 });
    reader.push(bytes({ ...header, snapshot: metadata }), 1);
    expect(reader.finish()).toMatchObject({
      accounts: [],
      snapshot: { accountUniverse: universe, coverage: { accounts: coverage } },
    });
  },
);

test("checks the header version before any records and rejects an empty stream", () => {
  fails(() => inventoryLineDecoder().finish(), "INVALID_DOCUMENT", "/lines/1");
  const reader = inventoryLineDecoder();
  fails(
    () => reader.push(bytes({ ...header, schemaVersion: "2.0" }), 1),
    "UNSUPPORTED_VERSION",
    "/lines/1/schemaVersion",
  );
  fails(() => reader.finish(), "UNSUPPORTED_VERSION", "/lines/1/schemaVersion");
});

test.each([
  [
    '{"table":"credentials","row":{"alg":-7,"alg":-257}}',
    "DUPLICATE_KEY",
    "/row/alg",
  ],
  [
    '{"row":{"alg":-7.0000000000000001},"table":"credentials"}',
    "INVALID_NUMBER",
    "/row/alg",
  ],
  [
    '{"table":"sessions","row":{"count":1e400}}',
    "INVALID_NUMBER",
    "/row/count",
  ],
  [
    String.raw`{"table":"evidence","row":{"rationale":"\ud800"}}`,
    "INVALID_UNICODE",
    "/row/rationale",
  ],
  [
    String.raw`{"table":"evidence","row":{"private-name":"\u12zz"}}`,
    "INVALID_UNICODE",
    "/row",
  ],
  ['{"table":"credentials","row":', "INVALID_JSON", "/row"],
] as const)(
  "rejects malformed line records (case %#)",
  (text, code, pointer) => {
    const reader = open();
    fails(() => reader.push(Buffer.from(text), 2), code, `/lines/2${pointer}`);
    fails(() => reader.finish(), code, `/lines/2${pointer}`);
  },
);

test("rejects invalid UTF-8 before any line reaches the inventory", () => {
  const reader = open();
  fails(
    () => reader.push(Uint8Array.of(0x22, 0xc0, 0xaf, 0x22), 2),
    "INVALID_UNICODE",
    "/lines/2",
  );
});

test.each([-2147483648, 2147483647])(
  "preserves the signed algorithm identifier %i",
  (alg) => {
    const reader = open();
    reader.push(bytes({ table: "accounts", row: account }), 2);
    reader.push(
      bytes({
        table: "credentials",
        row: {
          rp: account.rp,
          account: account.account,
          credential: "key-01",
          alg,
          state: "active",
          persisted: null,
          usable: "unknown",
          lastAssertion: null,
          evidence: [],
        },
      }),
      3,
    );
    expect(reader.finish().credentials[0]?.alg).toBe(alg);
  },
);

test("maps deferred duplicate and reference errors to their source rows", () => {
  const duplicate = open();
  duplicate.push(bytes({ table: "accounts", row: account }), 2);
  duplicate.push(bytes({ table: "credentials", row: credential }), 3);
  duplicate.push(bytes({ table: "accounts", row: account }), 4);
  fails(() => duplicate.finish(), "DUPLICATE_ACCOUNT", "/lines/4/row/account");

  const badOwner = inventoryLineDecoder();
  badOwner.push(bytes({ ...header, snapshot: empty.snapshot }), 1);
  badOwner.push(bytes({ table: "credentials", row: credential }), 2);
  fails(() => badOwner.finish(), "UNKNOWN_ACCOUNT", "/lines/2/row/account");
});

test("the streaming decoder locates an unlinked adverse method fact at its reference list", () => {
  const method = methods[0];
  const available = evidence.find((row) => row.id === "demo-available");
  assert(method && available);
  const adverse = {
    ...available,
    id: "later-unavailable",
    at: snapshot.asOf,
    outcome: "negative",
  };
  const reader = open();
  const rows = [
    { table: "methods", row: method },
    ...accounts.map((row) => ({ table: "accounts", row })),
    ...evidence
      .filter((row) => method.evidence.includes(row.id))
      .map((row) => ({ table: "evidence", row })),
    { table: "evidence", row: adverse },
  ];
  for (const [i, row] of rows.entries()) reader.push(bytes(row), i + 2);
  fails(
    () => reader.finish(),
    "UNLINKED_ADVERSE_EVIDENCE",
    "/lines/2/row/evidence",
  );
});

test("a different timestamp spelling cannot duplicate a session summary", () => {
  const duplicate = bytes({
    ...sample,
    sessions: [
      session,
      { ...session, since: session.since.replace("Z", ".000Z") },
    ],
  });
  fails(
    () => decodeAccountInventory(duplicate),
    "DUPLICATE_SESSION",
    "/sessions/1",
  );
});

test("bounds line bytes, total rows and account rows independently", () => {
  const record = bytes({ table: "accounts", row: account });
  const headerBytes = bytes(header);
  const small = inventoryLineDecoder({
    maxRecordBytes: headerBytes.length - 1,
  });
  expect(() => small.push(headerBytes, 1)).toThrowError(InventoryLimitError);
  fails(() => small.finish(), "INPUT_TOO_LARGE", "/lines/1");

  const rows = open({ maxRows: 1 });
  rows.push(record, 2);
  fails(() => rows.push(Buffer.from("{"), 3), "MAX_ROWS", "/lines/3");

  const owners = open({ maxAccounts: 0 });
  expect(() => owners.push(record, 2)).toThrowError(InventoryLimitError);
  fails(() => owners.finish(), "MAX_ACCOUNTS", "/lines/2/row");
});

test("selects the JSON inventory budget even if the kind follows the rows", () => {
  const source = bytes({
    accounts,
    credentials,
    methods,
    evidence,
    sessions,
    ...header,
  });
  expect(
    decodeDocument(source, { maxBytes: 1, maxInventoryBytes: source.length }),
  ).toMatchObject({ kind: "inventory" });
  expect(() =>
    decodeDocument(source, { maxInventoryBytes: source.length - 1 }),
  ).toThrowError(InventoryLimitError);
  fails(
    () =>
      decodeDocument(bytes({ kind: "limits", schemaVersion }), { maxBytes: 1 }),
    "INPUT_TOO_LARGE",
    "",
  );
});

test("bounds JSON table rows before allocating the excess row", () => {
  const opening = String.raw`{"accounts":[{"not-yet-valid":`;
  fails(
    () => decodeAccountInventory(Buffer.from(opening), { maxRows: 0 }),
    "MAX_ROWS",
    "/accounts/0",
  );
  fails(
    () => decodeAccountInventory(Buffer.from(opening), { maxAccounts: 0 }),
    "MAX_ACCOUNTS",
    "/accounts/0",
  );
});

test("caps owned evidence and sessions together and checks the total session count", () => {
  const owned = {
    ...empty,
    snapshot: { ...empty.snapshot, accountUniverse: 1 },
    accounts: [account],
  };
  const scopedEvidence = {
    ...record,
    account: account.account,
    scope: { ...record.scope, rp: account.rp },
  };
  const unlinked = {
    ...session,
    rp: account.rp,
    account: account.account,
    count: 0,
    authority: null,
    evidence: [],
  };
  const tooMany = bytes({
    ...owned,
    evidence: Array.from({ length: 4096 }, (_, i) => ({
      ...scopedEvidence,
      id: `id-${i}`,
    })),
    sessions: [unlinked],
  });
  fails(
    () => decodeAccountInventory(tooMany),
    "MAX_ACCOUNT_CHILDREN",
    "/sessions/0",
  );

  const tooLarge = bytes({
    ...owned,
    sessions: [
      { ...unlinked, count: Number.MAX_SAFE_INTEGER },
      { ...unlinked, count: 1 },
    ],
  });
  fails(
    () => decodeAccountInventory(tooLarge),
    "INVALID_NUMBER",
    "/sessions/1/count",
  );
});
