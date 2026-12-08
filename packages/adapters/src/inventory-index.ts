import { constants, DatabaseSync } from "node:sqlite";
import type { SQLOutputValue, StatementSync } from "node:sqlite";
import { InventoryLimitError } from "./contracts/error.ts";
import { inventoryTables } from "./contracts/inventory-rows.ts";
import type {
  InventoryData,
  InventoryRecord,
  InventoryTable,
} from "./contracts/inventory-rows.ts";
import { adverseSubject, pathSubject } from "./contracts/path-evidence.ts";

const kind = {
  accounts: 0,
  credentials: 1,
  methods: 2,
  evidence: 3,
  sessions: 4,
} as const;

const pageSize = 4096;
const batchRows = 256;
const batchBytes = 1024 * 1024;

function scratchLimit(): never {
  throw new InventoryLimitError("INVENTORY_SCRATCH_LIMIT", "");
}

function rethrowSqlite(error: unknown): never {
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_SQLITE_ERROR" &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    (error.errcode & 0xff) === 13 // SQLITE_FULL
  )
    scratchLimit();
  throw error;
}

function sqlite<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    rethrowSqlite(error);
  }
}

function sessionKey(row: InventoryData["sessions"][number]): string {
  // The separator sorts before every alias byte. Empty fields sort as null.
  // Fixed-width counts sort numerically. Reference lists sort by their first difference.
  return `${row.account}!${row.authority ?? ""}!${row.since ?? ""}!${row.until ?? ""}!${row.incidentExposure}!${String(row.count).padStart(16, "0")}!${row.evidence.join("!")}`;
}

type LocatedRecord = {
  item: InventoryRecord;
  path: string;
  /** UTF-8 bytes of the stored row JSON, without its table wrapper. */
  bytes: number;
};

type LocatedAccount = { row: InventoryData["accounts"][number]; path: string };
type Credential = InventoryData["credentials"][number];
type Evidence = InventoryData["evidence"][number];

export interface InventoryIndex extends Disposable {
  insert(item: InventoryRecord, path: string): "inserted" | "duplicate";
  finishIngest(): void;
  counts(): Record<InventoryTable, number>;
  records(): Iterable<LocatedRecord>;
  accounts(): Iterable<LocatedAccount>;
  forOwner(rp: string, account: string): Iterable<LocatedRecord>;
  hasAccount(this: void, rp: string, account: string): boolean;
  credential(
    this: void,
    rp: string,
    credential: string,
  ): Credential | undefined;
  evidence(this: void, id: string): Evidence | undefined;
  adverseEvidence(
    this: void,
    table: "credentials" | "methods",
    rp: string,
    account: string,
    subject: string,
  ): Iterable<Evidence>;
  ambiguousMethod(this: void, rp: string, method: string): boolean;
}

function decode(row: Record<string, SQLOutputValue>): LocatedRecord {
  // This private database only stores JSON from validated records and sanitized paths.
  return {
    item: {
      table: inventoryTables[row.kind as number],
      row: JSON.parse(row.payload as string) as unknown,
    } as InventoryRecord,
    path: row.path as string,
    bytes: row.bytes as number,
  };
}

export function openInventoryIndex(
  path: string,
  maxScratchBytes: number,
  checkpoint: () => void,
): InventoryIndex {
  // Only the database uses scratch space. Its in-memory rollback journal is
  // per batch. A killed run discards the private database instead of opening it.
  const maxPages = Math.min(0xfffffffe, Math.floor(maxScratchBytes / pageSize));
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) scratchLimit();
  checkpoint();

  return sqlite(() => {
    using setup = new DisposableStack();
    const db = setup.use(
      new DatabaseSync(path, { allowExtension: false, defensive: true }),
    );
    db.setAuthorizer((action) =>
      action === constants.SQLITE_ATTACH
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
    db.exec(`
      PRAGMA trusted_schema = OFF;
      PRAGMA page_size = ${pageSize};
      PRAGMA journal_mode = MEMORY;
      PRAGMA synchronous = OFF;
      PRAGMA cache_size = -4096;
      PRAGMA mmap_size = 0;
      PRAGMA temp_store = MEMORY;
    `);
    if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "memory")
      throw new Error("INVENTORY_SCRATCH_JOURNAL_UNAVAILABLE");
    // PRAGMA does not support parameters. Only the checked integer enters SQL.
    const cap = db.prepare(`PRAGMA max_page_count = ${maxPages}`).get();
    if (cap?.max_page_count !== maxPages) scratchLimit();

    db.exec(`
      CREATE TABLE records (
        rp TEXT COLLATE BINARY NOT NULL,
        kind INTEGER NOT NULL,
        key TEXT COLLATE BINARY NOT NULL,
        owner TEXT COLLATE BINARY NOT NULL,
        method TEXT COLLATE BINARY NOT NULL,
        adverse TEXT COLLATE BINARY NOT NULL,
        payload TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (rp, kind, key)
      ) STRICT, WITHOUT ROWID;
      CREATE UNIQUE INDEX evidence_id ON records (key) WHERE kind = 3;
      CREATE INDEX account_order ON records (rp, key) WHERE kind = 0;
      CREATE INDEX owner_order ON records (rp, owner, kind, key) WHERE owner <> '';
      CREATE INDEX method_owners ON records (rp, method) WHERE kind = 2;
      CREATE INDEX adverse_paths ON records (rp, adverse, owner) WHERE adverse <> '';
    `);
    const insert = db.prepare(`
      INSERT INTO records (rp, kind, key, owner, method, adverse, payload, bytes, path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `);
    const records = db.prepare(
      "SELECT kind, payload, bytes, path FROM records ORDER BY rp, kind, key",
    );
    const accounts = db.prepare(
      "SELECT kind, payload, bytes, path FROM records WHERE kind = 0 ORDER BY rp, key",
    );
    // The primary key can satisfy this sort with an RP-wide scan. Use the
    // owner index so each account visits only its own rows.
    const owned = db.prepare(`
      SELECT kind, payload, bytes, path FROM records INDEXED BY owner_order
      WHERE rp = ? AND owner = ? AND owner <> ''
      ORDER BY kind, key
    `);
    const account = db.prepare(
      "SELECT 1 FROM records WHERE rp = ? AND kind = 0 AND key = ?",
    );
    const credential = db.prepare(
      "SELECT payload FROM records WHERE rp = ? AND kind = 1 AND key = ?",
    );
    const evidence = db.prepare(
      "SELECT payload FROM records WHERE kind = 3 AND key = ?",
    );
    const adverse = db.prepare(`
      SELECT kind, payload, bytes, path FROM records INDEXED BY adverse_paths
      WHERE rp = ? AND adverse = ? AND adverse <> '' AND owner IN (?, ?)
    `);
    const ambiguousMethod = db.prepare(
      "SELECT 1 FROM records WHERE kind = 2 AND rp = ? AND method = ? LIMIT 1 OFFSET 1",
    );

    const counts: Record<InventoryTable, number> = {
      accounts: 0,
      credentials: 0,
      methods: 0,
      evidence: 0,
      sessions: 0,
    };
    let rows = 0;
    let bytes = 0;
    let hasAdverse = false;

    function commit() {
      if (rows !== 0) {
        db.exec("COMMIT");
        rows = 0;
        bytes = 0;
      }
    }

    function* iterate(statement: StatementSync, ...args: string[]) {
      checkpoint();
      try {
        let visited = 0;
        for (const row of statement.iterate(...args)) {
          if (visited === batchRows) {
            checkpoint();
            visited = 0;
          }
          visited++;
          yield decode(row);
        }
      } catch (error) {
        rethrowSqlite(error);
      }
    }

    const resources = setup.move();
    return {
      insert(item: InventoryRecord, path: string): "inserted" | "duplicate" {
        let rp: string;
        let owner: string;
        let key: string;
        let method = "";
        let adverseKey = "";
        if (item.table === "evidence") {
          rp = typeof item.row.scope.rp === "string" ? item.row.scope.rp : "";
          owner = rp === "" ? "" : (item.row.account ?? "");
          key = item.row.id;
          adverseKey = adverseSubject(item.row) ?? "";
        } else {
          rp = item.row.rp;
          owner = item.row.account;
          switch (item.table) {
            case "accounts":
              key = owner;
              break;
            case "credentials":
              key = item.row.credential;
              break;
            case "methods":
              method = item.row.method;
              key = `${owner}!${method}`;
              break;
            case "sessions":
              key = sessionKey(item.row);
              break;
          }
        }
        const payload = JSON.stringify(item.row);
        const payloadBytes = Buffer.byteLength(payload);
        const size =
          payloadBytes + key.length + adverseKey.length + 3 * path.length;
        return sqlite(() => {
          if (rows === batchRows || bytes + size > batchBytes) commit();
          if (rows === 0) {
            checkpoint();
            db.exec("BEGIN");
          }
          const result = insert.run(
            rp,
            kind[item.table],
            key,
            owner,
            method,
            adverseKey,
            payload,
            payloadBytes,
            path,
          );
          rows++;
          bytes += size;
          if (result.changes === 0) return "duplicate";
          if (adverseKey !== "") hasAdverse = true;
          counts[item.table]++;
          return "inserted";
        });
      },
      finishIngest(): void {
        checkpoint();
        sqlite(() => {
          commit();
          db.exec("PRAGMA query_only = ON");
        });
      },
      counts(): Record<InventoryTable, number> {
        return { ...counts };
      },
      records(): Iterable<LocatedRecord> {
        return iterate(records);
      },
      *accounts(): IterableIterator<LocatedAccount> {
        for (const { item, path } of iterate(accounts)) {
          if (item.table === "accounts") yield { row: item.row, path };
        }
      },
      forOwner(rp: string, account: string): Iterable<LocatedRecord> {
        return iterate(owned, rp, account);
      },
      hasAccount(rp: string, id: string): boolean {
        return sqlite(() => account.get(rp, id) !== undefined);
      },
      credential(rp: string, id: string): Credential | undefined {
        const row = sqlite(() => credential.get(rp, id));
        return row && (JSON.parse(row.payload as string) as Credential);
      },
      evidence(id: string): Evidence | undefined {
        const row = sqlite(() => evidence.get(id));
        return row && (JSON.parse(row.payload as string) as Evidence);
      },
      *adverseEvidence(
        table: "credentials" | "methods",
        rp: string,
        account: string,
        subject: string,
      ): IterableIterator<Evidence> {
        if (!hasAdverse) return;
        for (const { item } of iterate(
          adverse,
          rp,
          pathSubject(table, subject),
          account,
          table === "credentials" ? "" : account,
        )) {
          if (item.table === "evidence") yield item.row;
        }
      },
      ambiguousMethod(rp: string, method: string): boolean {
        return sqlite(() => ambiguousMethod.get(rp, method) !== undefined);
      },
      [Symbol.dispose](): void {
        sqlite(() => resources.dispose());
      },
    };
  });
}
