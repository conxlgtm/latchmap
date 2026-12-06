import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Client } from "pg";
import { LabFault } from "./lab-boundary.ts";
import { hasCode } from "./lab-directory.ts";
import { inTransaction, postgresControl } from "./transaction.ts";

const files = [
  "0001-identities.sql",
  "0002-operations.sql",
  "0003-authority.sql",
  "0004-webauthn.sql",
  "0005-routine-replacement.sql",
  "0006-proof-receipts.sql",
] as const;
const journal = "latchmap_lab_meta.schema_migrations";

export interface LabMigration {
  readonly version: number;
  readonly sql: string;
  readonly digest: Buffer;
}

type Receipt = Pick<LabMigration, "version" | "digest">;
let catalog: Promise<readonly LabMigration[]> | undefined;

export function labMigrations(): Promise<readonly LabMigration[]> {
  catalog ??= Promise.all(
    files.map(async (name, index) => {
      const bytes = await readFile(
        new URL(`../migrations/${name}`, import.meta.url),
      );
      return {
        version: index + 1,
        sql: bytes.toString("utf8"),
        digest: createHash("sha256").update(bytes).digest(),
      };
    }),
  );
  return catalog;
}

async function applied(
  client: Client,
  wanted: readonly LabMigration[],
): Promise<number> {
  const { rows } = await client.query<Receipt>(
    `SELECT version, digest FROM ${journal} ORDER BY version LIMIT $1`,
    [wanted.length + 1],
  );
  for (const [index, row] of rows.entries()) {
    const expected = wanted[index];
    if (
      row.version !== expected?.version ||
      !row.digest.equals(expected.digest)
    )
      throw new LabFault("LAB_SCHEMA_HISTORY");
  }
  return rows.length;
}

export async function verifyLabSchema(client: Client): Promise<void> {
  const wanted = await labMigrations();
  try {
    if ((await applied(client, wanted)) === wanted.length) return;
  } catch (error) {
    if (!hasCode(error, "42P01")) throw error;
  }
  throw new LabFault("LAB_SCHEMA_UPGRADE_REQUIRED");
}

// Only the local controller or the disposable storage test supplies the catalog.
export async function applyLabMigrations(
  client: Client,
  wanted: readonly LabMigration[],
): Promise<void> {
  const outcome = await inTransaction(postgresControl(client), async () => {
    await client.query(
      "LOCK TABLE latchmap_lab_meta.run_marker IN SHARE ROW EXCLUSIVE MODE",
    );
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${journal} (
        version integer PRIMARY KEY CHECK (version > 0),
        digest bytea NOT NULL CHECK (octet_length(digest) = 32)
      );
      GRANT SELECT ON ${journal} TO latchmap_runtime;
    `);
    const firstPending = await applied(client, wanted);
    for (const migration of wanted.slice(firstPending)) {
      await client.query(migration.sql);
      await client.query(
        `INSERT INTO ${journal} (version, digest) VALUES ($1, $2)`,
        [migration.version, migration.digest],
      );
    }
  });
  switch (outcome.kind) {
    case "committed":
      return;
    case "rolled-back":
      if (outcome.failure instanceof LabFault) throw outcome.failure;
      throw new LabFault("LAB_SCHEMA_UPGRADE_FAILED", 3);
    case "commit-unknown":
      throw new LabFault("LAB_SCHEMA_UPGRADE_UNCONFIRMED", 3);
  }
}
