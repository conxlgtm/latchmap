import { mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openScopedIdIndex(parentDirectory: string) {
  // Dispose the database before its directory, including on setup failure.
  using setup = new DisposableStack();
  const scratch = setup.use(
    mkdtempDisposableSync(join(parentDirectory, "latchmap-index-")),
  );
  const database = setup.use(
    new DatabaseSync(join(scratch.path, "index.sqlite"), {
      allowExtension: false,
    }),
  );
  // Only this connection reads the scratch index. Closing it rolls back all rows.
  database.exec("BEGIN");
  database.exec(`CREATE TABLE ids (
    scope TEXT NOT NULL,
    id TEXT NOT NULL CHECK (id <> ''),
    PRIMARY KEY (scope, id)
  ) STRICT, WITHOUT ROWID`);
  const insert = database.prepare(
    "INSERT INTO ids (scope, id) VALUES (?, ?) ON CONFLICT (scope, id) DO NOTHING",
  );
  const count = database.prepare(
    "SELECT COUNT(*) AS total FROM ids WHERE scope = ?",
  );

  const resources = setup.move();
  return {
    insert(scope: string, id: string): "inserted" | "duplicate" {
      return insert.run(scope, id).changes === 0 ? "duplicate" : "inserted";
    },
    count(scope: string): number {
      const total = count.get(scope)?.total;
      if (typeof total !== "number") throw new Error("Expected a SQLite count");
      return total;
    },
    close(): void {
      resources.dispose();
    },
  };
}
