import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const bindir = process.env.PG17_BINDIR;
const role = "bytea_probe";
const port = 5432;
let stage = "prerequisites";

async function roundTrip(socket: string) {
  // A static import would let NODE_PG_FORCE_NATIVE select a different driver.
  // Ignore ambient connection settings before loading the pinned JS driver.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("PG") || key === "NODE_PG_FORCE_NATIVE") {
      delete process.env[key];
    }
  }
  const { Client } = await import("pg");
  const client = new Client({
    host: socket,
    port,
    user: role,
    database: "postgres",
    ssl: false,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  let connectionFailed = false;
  client.on("error", () => {
    connectionFailed = true;
  });
  try {
    await client.connect();
    stage = "server-settings";
    const settings = await client.query<Record<string, unknown>>(
      `SELECT current_setting('server_version_num')::integer AS version,
              current_setting('listen_addresses') = '' AND inet_server_addr() IS NULL
                AND current_setting('unix_socket_directories') = $1 AS isolated`,
      [socket],
    );
    const version = settings.rows[0]?.version;
    assert(settings.rows[0]?.isolated === true);
    assert(typeof version === "number" && Math.floor(version / 10000) === 17);

    stage = "bytea-round-trip";
    const varied = Buffer.alloc(513);
    for (let i = 0; i < varied.length; i++) varied[i] = i % 256;
    const samples = [Buffer.alloc(0), Buffer.from([0, 128, 255, 0]), varied];
    await client.query("CREATE TEMP TABLE samples (id integer, payload bytea)");
    await client.query(
      "INSERT INTO samples VALUES (1, $1), (2, $2), (3, $3)",
      samples,
    );
    const { rows } = await client.query<Record<string, unknown>>(
      "SELECT payload, octet_length(payload) AS size FROM samples ORDER BY id",
    );
    assert(rows.length === samples.length);
    const octetLengths = samples.map((sample, i) => {
      const row = rows[i];
      assert(row && Buffer.isBuffer(row.payload) && row.payload.equals(sample));
      assert(row.size === sample.length);
      return row.size;
    });
    return { serverVersion: `17.${version % 10000}`, octetLengths };
  } finally {
    await client.end();
    assert(!connectionFailed);
  }
}

async function probe() {
  assert(process.platform === "linux" && process.getuid?.() !== 0);
  assert(bindir === undefined || isAbsolute(bindir));
  assert(process.argv.length === 2);
  // A short generated path fits Linux Unix sockets and contains no shell syntax.
  const socket = mkdtempSync("/tmp/latchmap-pg-");
  const data = join(socket, "data");
  const env = { PATH: process.env.PATH, HOME: socket, LC_ALL: "C", TZ: "UTC" };
  function run(name: "initdb" | "pg_ctl", args: string[]) {
    return spawnSync(
      bindir ? join(bindir, name) : name,
      ["-D", data, ...args],
      {
        env,
        stdio: "ignore",
        timeout: 30000,
      },
    ).status;
  }

  let attemptedStart = false;
  try {
    assert((statSync(socket).mode & 0o777) === 0o700);
    stage = "initdb";
    assert(
      run("initdb", [
        "--no-sync",
        "--locale=C",
        "--encoding=UTF8",
        `--username=${role}`,
        "--auth-local=trust",
        "--auth-host=reject",
        "-c",
        "listen_addresses=",
        "-c",
        `unix_socket_directories=${socket}`,
        "-c",
        `port=${port}`,
      ]) === 0,
    );
    stage = "cluster-start";
    attemptedStart = true;
    assert(run("pg_ctl", ["-w", "-t", "15", "start"]) === 0);
    stage = "connect";
    return await roundTrip(socket);
  } finally {
    const previous = stage;
    stage = "cleanup";
    if (attemptedStart) {
      // pg_ctl can time out after it starts the server. Never remove live data.
      const status = run("pg_ctl", ["status"]);
      if (status === 0) {
        assert(run("pg_ctl", ["-w", "-t", "15", "-m", "fast", "stop"]) === 0);
      } else {
        assert(status === 3);
      }
    }
    rmSync(socket, { recursive: true });
    stage = previous;
  }
}

let interrupted = false;
function interrupt() {
  // Let bounded I/O finish so the private server stops before exit.
  interrupted = true;
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
  const result = await probe();
  stage = "interrupted";
  assert(!interrupted);
  console.log(JSON.stringify({ probe: "postgres-bytea", ok: true, ...result }));
} catch {
  console.log(JSON.stringify({ probe: "postgres-bytea", ok: false, stage }));
  process.exitCode = 1;
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
