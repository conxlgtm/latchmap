import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import sample from "../../../fixtures/domain/scoped-accounts.json" with { type: "json" };
import { inventoryLineRecord } from "../src/contracts/inventory-rows.ts";
import { openInventoryIndex } from "../src/inventory-index.ts";

function record(table: string, row: object) {
  return inventoryLineRecord.parse({ table, row });
}

function scratch() {
  return mkdtempDisposableSync(join(tmpdir(), "latchmap-inventory-index-"));
}

const owner = { rp: "Demo", account: "01" };
const other = { ...owner, account: "1" };
const evidence = sample.evidence[0];
assert(evidence);

test("keeps duplicate scopes exact across committed batches", () => {
  using dir = scratch();
  using index = openInventoryIndex(
    join(dir.path, "index.sqlite"),
    4 << 20,
    () => {},
  );
  const account = record("accounts", { ...sample.accounts[0], ...owner });
  const credential = { ...sample.credentials[0], ...owner, credential: "Key" };
  const method = { ...sample.methods[0], method: "Help" };
  const ownedEvidence = {
    ...evidence,
    account: owner.account,
    scope: { ...evidence.scope, rp: owner.rp },
    rationale: "Évidence",
  };
  expect(index.insert(account, "/first")).toBe("inserted");
  index.insert(record("credentials", credential), "/credential");
  for (let i = 0; i < 300; i++) {
    index.insert(
      record("accounts", {
        ...sample.accounts[0],
        rp: owner.rp,
        account: `f${i}`,
      }),
      "/filler",
    );
  }
  expect(index.insert(account, "/late")).toBe("duplicate");
  const cases = [
    ["accounts", { ...sample.accounts[0], ...other }, "inserted"],
    ["credentials", { ...credential, ...other }, "duplicate"],
    ["credentials", { ...credential, rp: "demo" }, "inserted"],
    ["credentials", { ...credential, ...other, credential: "key" }, "inserted"],
    ["methods", { ...method, ...owner }, "inserted"],
    ["methods", { ...method, ...other }, "inserted"],
    ["methods", { ...method, ...owner }, "duplicate"],
    ["evidence", ownedEvidence, "inserted"],
    [
      "evidence",
      { ...evidence, scope: { ...evidence.scope, rp: "demo" } },
      "duplicate",
    ],
  ] as const;
  for (const [i, [table, row, result]] of cases.entries()) {
    expect(index.insert(record(table, row), `/case/${i}`)).toBe(result);
  }
  index.finishIngest();

  expect(index.counts()).toEqual({
    accounts: 302,
    credentials: 3,
    methods: 2,
    evidence: 1,
    sessions: 0,
  });
  expect(index.hasAccount("Demo", "01")).toBe(true);
  expect(index.hasAccount("demo", "01")).toBe(false);
  expect(index.credential("Demo", "Key")?.account).toBe("01");
  expect(index.evidence(evidence.id)?.scope.rp).toBe("Demo");
  expect(index.ambiguousMethod("Demo", "Help")).toBe(true);
  expect(index.ambiguousMethod("Demo", "help")).toBe(false);
  const owned = Array.from(index.forOwner("Demo", "01"));
  expect(owned.map(({ path }) => path)).toEqual([
    "/first",
    "/credential",
    "/case/4",
    "/case/7",
  ]);
  const storedEvidence = owned.find(({ item }) => item.table === "evidence");
  expect(storedEvidence?.bytes).toBe(
    Buffer.byteLength(JSON.stringify(record("evidence", ownedEvidence).row)),
  );
});

test("emits canonical RP, table, and full session tuple order", () => {
  using dir = scratch();
  using index = openInventoryIndex(
    join(dir.path, "index.sqlite"),
    4 << 20,
    () => {},
  );
  const session = { ...sample.sessions[0], ...owner, authority: "A", count: 2 };
  const insertSession = (fields: object, path: string) =>
    index.insert(record("sessions", { ...session, ...fields }), path);
  insertSession({ evidence: ["A0"] }, "/array-byte");
  insertSession({ evidence: ["B", "A"] }, "/array-extension");
  insertSession({ evidence: ["A"] }, "/array-prefix");
  insertSession({ evidence: [], count: 10 }, "/larger-count");
  insertSession({ evidence: [], count: 0, authority: null }, "/null-authority");
  expect(insertSession({ evidence: ["A", "B"] }, "/duplicate")).toBe(
    "duplicate",
  );
  index.insert(
    record("accounts", { ...sample.accounts[0], ...owner, rp: "demo" }),
    "/next-rp",
  );
  index.insert(
    record("accounts", { ...sample.accounts[0], ...other }),
    "/other-account",
  );
  index.insert(
    record("accounts", { ...sample.accounts[0], ...owner }),
    "/first-account",
  );
  index.insert(
    record("evidence", {
      ...evidence,
      account: undefined,
      scope: { ...evidence.scope, rp: null },
    }),
    "/global",
  );
  index.finishIngest();

  expect(Array.from(index.records(), ({ path }) => path)).toEqual([
    "/global",
    "/first-account",
    "/other-account",
    "/null-authority",
    "/array-prefix",
    "/array-extension",
    "/array-byte",
    "/larger-count",
    "/next-rp",
  ]);
  expect(Array.from(index.accounts(), ({ path }) => path)).toEqual([
    "/first-account",
    "/other-account",
    "/next-rp",
  ]);
});

test("maps a SQLite page allocation failure to the scratch limit", () => {
  using dir = scratch();
  using index = openInventoryIndex(
    join(dir.path, "index.sqlite"),
    128 << 10,
    () => {},
  );
  expect(() => {
    for (let i = 0; i < 300; i++) {
      index.insert(
        record("accounts", {
          ...sample.accounts[0],
          rp: owner.rp,
          account: `fill${i}`,
        }),
        "/filler",
      );
    }
    index.finishIngest();
  }).toThrow(
    expect.objectContaining({ code: "INVENTORY_SCRATCH_LIMIT", path: "" }),
  );
});
