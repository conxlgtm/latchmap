import { compareSessions } from "@latchmap/core/inventory-model";
import {
  canonicalInventoryLines,
  compareAliases,
  recordStreamDigest,
} from "./contracts/canonical.ts";
import type {
  InventoryData,
  InventoryTable,
} from "./contracts/inventory-rows.ts";

export { inventoryTables } from "./contracts/inventory-rows.ts";

type InventoryRecord = {
  [Table in InventoryTable]: {
    table: Table;
    row: InventoryData[Table][number];
  };
}[InventoryTable];
type Scoped = { rp: string };
type Owner = Scoped & { account: string };

function owner(a: Owner, b: Owner) {
  return compareAliases(a.rp, b.rp) || compareAliases(a.account, b.account);
}

function evidenceScope(row: InventoryData["evidence"][number]) {
  return typeof row.scope.rp === "string" ? row.scope.rp : "";
}

function cursor<T>(rows: readonly T[], scope: (row: T) => string) {
  let index = 0;
  return function* forScope(rp: string) {
    for (
      let row = rows[index];
      row !== undefined && scope(row) === rp;
      row = rows[++index]
    )
      yield row;
  };
}

/** Takes ownership of the row arrays from a completed inventory read. */
export function normalizeInventory(data: InventoryData) {
  const {
    kind,
    schemaVersion,
    snapshot,
    accounts,
    credentials,
    methods,
    evidence,
    sessions,
  } = data;
  const header = { kind, schemaVersion, snapshot };
  const scope = ({ rp }: Scoped) => rp;
  accounts.sort(owner);
  credentials.sort(
    (a, b) =>
      compareAliases(a.rp, b.rp) || compareAliases(a.credential, b.credential),
  );
  methods.sort((a, b) => owner(a, b) || compareAliases(a.method, b.method));
  evidence.sort(
    (a, b) =>
      compareAliases(evidenceScope(a), evidenceScope(b)) ||
      compareAliases(a.id, b.id),
  );
  sessions.sort((a, b) => owner(a, b) || compareSessions(a, b));

  function* records(): IterableIterator<InventoryRecord> {
    const nextAccount = cursor(accounts, scope);
    const nextCredential = cursor(credentials, scope);
    const nextMethod = cursor(methods, scope);
    const nextEvidence = cursor(evidence, evidenceScope);
    const nextSession = cursor(sessions, scope);
    for (const row of nextEvidence("")) yield { table: "evidence", row };
    for (const rp of snapshot.scope) {
      for (const row of nextAccount(rp)) yield { table: "accounts", row };
      for (const row of nextCredential(rp)) yield { table: "credentials", row };
      for (const row of nextMethod(rp)) yield { table: "methods", row };
      for (const row of nextEvidence(rp)) yield { table: "evidence", row };
      for (const row of nextSession(rp)) yield { table: "sessions", row };
    }
  }

  return {
    lines: () => canonicalInventoryLines(header, records()),
    digest: () => recordStreamDigest("inventory", header, records()),
  };
}
