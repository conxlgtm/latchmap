import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";
import { createLab, labStorage } from "../src/database.ts";
import { LabFault, requireLabEnvironment } from "../src/lab-boundary.ts";
import { applyLabMigrations, labMigrations } from "../src/migrations.ts";
import { checkStorageConstraints } from "./storage-constraints.ts";
import { at, checkOperationStorage, rp, uuid } from "./storage-operations.ts";

const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const handle = Buffer.from([0, 0x81, 0x22, 0xff]);
const longKey = Buffer.alloc(4096, 0x80);
longKey[0] = 0;
longKey[4095] = 0xff;
const credential = Buffer.from([0, 0xff, 0x80, 0, 0x41]);
const initialDigest = Buffer.alloc(32, 0x73);

function command(...args: string[]) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    env: { PATH: process.env.PATH, PG17_BINDIR: process.env.PG17_BINDIR },
    encoding: "utf8",
    timeout: 20_000,
  });
  if (result.error !== undefined) throw result.error;
  return result;
}

function accepted(...args: string[]) {
  const { status, stderr } = command(...args);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, "");
}

function denied(code: string, ...args: string[]) {
  const { status, stderr, stdout } = command(...args);
  assert.equal(status, 2);
  assert.equal(stdout, "");
  assert.deepEqual(JSON.parse(stderr), { kind: "lab-diagnostic", code });
}

async function controller(directory: string) {
  const { Client } = await import("pg");
  const client = new Client({
    host: join(directory, "socket"),
    port: 5432,
    database: "latchmap_lab",
    user: "latchmap_admin",
    password: readFileSync(join(directory, "controller.secret"), "utf8").trim(),
    ssl: false,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  });
  await client.connect();
  return client;
}

async function populatePrior(owner: Client) {
  await owner.query("BEGIN");
  await owner.query(
    `INSERT INTO latchmap_rp.policy_state
    (rp_id, epoch, head_revision, head_digest, restore_state)
    VALUES ($1, 1, 'storage-test', $2, 'verified')`,
    [rp, initialDigest],
  );
  await owner.query(
    `INSERT INTO latchmap_rp.policy_history
    (rp_id, epoch, revision, digest, effective_at, kind, document)
    VALUES ($1, 1, 'storage-test', $2, $3, 'ordinary', '{}'::jsonb)`,
    [rp, initialDigest, at],
  );
  await owner.query(
    `INSERT INTO latchmap_rp.accounts
    (rp_id, account_id, user_handle, assurance, lifecycle, created_at)
    VALUES ($1, $2, $3, 'uv', 'active', $4)`,
    [rp, uuid(1), handle, at],
  );
  await owner.query(
    `INSERT INTO latchmap_rp.credentials
    (rp_id, account_id, credential_ref, credential_id, public_key, cose_algorithm,
     key_parameters, signature_counter, backup_eligible, backup_state, lifecycle, created_at, proved_at)
    VALUES ($1,$2,$3,$4,$5,-7,'{}',4294967295,true,false,'active',$6,$6)`,
    [rp, uuid(1), uuid(21), credential, longKey, at],
  );
  await owner.query("COMMIT");
}

async function confirmBinary(owner: Client) {
  const { rows } = await owner.query<{
    user_handle: Buffer;
    credential_id: Buffer;
    public_key: Buffer;
    signature_counter: string;
  }>(
    `SELECT user_handle, credential_id, public_key, signature_counter
      FROM latchmap_rp.accounts a JOIN latchmap_rp.credentials c USING (rp_id, account_id)
      WHERE a.rp_id = $1 AND a.account_id = $2`,
    [rp, uuid(1)],
  );
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert(row);
  assert(row.user_handle.equals(handle), "Stored user handle bytes changed");
  assert(
    row.credential_id.equals(credential),
    "Stored credential bytes changed",
  );
  assert(row.public_key.equals(longKey), "Stored public key bytes changed");
  assert.equal(row.signature_counter, "4294967295");
}

async function migrationVersions(owner: Client) {
  const { rows } = await owner.query<{ version: number }>(
    "SELECT version FROM latchmap_lab_meta.schema_migrations ORDER BY version",
  );
  return rows.map((row) => row.version);
}

async function confirmOperationCounts(owner: Client) {
  const { rows } = await owner.query<{
    operations: number;
    live: number;
    events: number;
  }>(
    `
    SELECT count(*)::integer AS operations,
           count(*) FILTER (WHERE state = 'open')::integer AS live,
           (SELECT count(*)::integer FROM latchmap_rp.events WHERE rp_id = $1) AS events
    FROM latchmap_rp.operations WHERE rp_id = $1`,
    [rp],
  );
  assert.deepEqual(rows, [{ operations: 4, live: 3, events: 5 }]);
}

requireLabEnvironment(process.env);
const catalog = await labMigrations();
const [prior, current] = catalog;
assert(prior && current);
const directory = await createLab(async (owner) => {
  await applyLabMigrations(owner, [prior]);
  await populatePrior(owner);
});
try {
  denied("LAB_SCHEMA_UPGRADE_REQUIRED", "serve", directory, "--port", "0");
  const owner = await controller(directory);
  try {
    await confirmBinary(owner);
    const scope = [rp, uuid(1), uuid(61)];
    for (const field of ["authority_session", "enrollment_operation"]) {
      await assert.rejects(
        owner.query(
          `UPDATE latchmap_rp.credentials SET ${field} = $3 WHERE rp_id = $1 AND account_id = $2`,
          scope,
        ),
        { code: "42703" },
      );
    }
    const sql = `CREATE TABLE latchmap_rp.migration_probe (value integer);
      ALTER TABLE latchmap_rp.accounts ADD COLUMN invalid_value integer NOT NULL DEFAULT 0 CHECK (invalid_value > 0);`;
    await assert.rejects(
      applyLabMigrations(owner, [
        prior,
        {
          version: 2,
          sql,
          digest: createHash("sha256").update(sql).digest(),
        },
      ]),
      { code: "LAB_SCHEMA_UPGRADE_FAILED" },
    );
    assert.deepEqual(await migrationVersions(owner), [1]);
    const absent = await owner.query<{ absent: boolean }>(
      "SELECT to_regclass('latchmap_rp.migration_probe') IS NULL AS absent",
    );
    assert.deepEqual(absent.rows, [{ absent: true }]);
    await confirmBinary(owner);

    accepted("migrate", directory);
    accepted("migrate", directory);
    assert.deepEqual(await migrationVersions(owner), [1, 2, 3]);
    await confirmBinary(owner);
    const links = await owner.query<{ unlinked: boolean }>(
      `SELECT authority_session IS NULL AND enrollment_operation IS NULL AS unlinked
       FROM latchmap_rp.credentials WHERE rp_id = $1 AND account_id = $2`,
      [rp, uuid(1)],
    );
    assert.deepEqual(links.rows, [{ unlinked: true }]);
    const setDigest =
      "UPDATE latchmap_lab_meta.schema_migrations SET digest = $1 WHERE version = 2";
    await owner.query(setDigest, [Buffer.alloc(32)]);
    try {
      denied("LAB_SCHEMA_HISTORY", "migrate", directory);
      denied("LAB_SCHEMA_HISTORY", "serve", directory, "--port", "0");
    } finally {
      await owner.query(setDigest, [current.digest]);
    }
    const access = await labStorage(directory);
    await access((runtime) => checkStorageConstraints(owner, runtime));
    await checkOperationStorage(owner, access);
    await confirmOperationCounts(owner);
  } finally {
    await owner.end();
  }
  accepted("stop-db", directory);
  accepted("start-db", directory);
  const restarted = await controller(directory);
  try {
    await confirmBinary(restarted);
    await confirmOperationCounts(restarted);
  } finally {
    await restarted.end();
  }
  accepted("reset", directory, "--confirm");
  assert(!existsSync(directory));
  console.log(
    JSON.stringify({
      probe: "local-lab-storage",
      migrations: [1, 2, 3],
      failedUpgrade: "preserved version 1 and binary rows; no partial table",
      constraints:
        "scoped policy, identity, operation, session and binary checks",
      contention: "same key overlapped on two backends; one committed effect",
      commit: "explicit rollback; unknown reconciled to present or absent",
      persisted: { operations: 4, live: 3, events: 5 },
      reset: "removed named disposable run",
    }),
  );
} catch (error) {
  if (error instanceof LabFault) console.error(error.code);
  else if (error instanceof assert.AssertionError) console.error(error.message);
  else console.error("Unexpected lab storage failure");
  process.exitCode = 1;
} finally {
  if (existsSync(directory)) accepted("reset", directory, "--confirm");
}
