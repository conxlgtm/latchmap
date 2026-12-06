import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const env = { PATH: process.env.PATH, PG17_BINDIR: process.env.PG17_BINDIR };

function invoke(args: readonly string[], extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [entry, ...args], {
    env: { ...env, ...extra },
    encoding: "utf8",
    timeout: 45000,
  });
}

function done(...args: string[]): string {
  const result = invoke(args);
  assert.equal(result.status, 0, result.stderr || "Lab command did not finish");
  assert.equal(result.stderr, "");
  return result.stdout;
}

function denied(
  code: string,
  args: readonly string[],
  extra?: NodeJS.ProcessEnv,
) {
  const result = invoke(args, extra);
  assert.equal(
    result.status,
    2,
    "The lab must reject unsafe input before starting",
  );
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(result.stderr), { kind: "lab-diagnostic", code });
}

function get(
  port: number,
  headers: OutgoingHttpHeaders = {},
  path = "/",
  method = "GET",
) {
  return new Promise<{
    status: number | undefined;
    body: string;
    csp: string | undefined;
  }>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        headers: { host: `localhost:${port}`, ...headers },
        timeout: 2000,
      },
      (res) => {
        res.setEncoding("utf8");
        let body = "";
        res.on("data", (text: string) => (body += text));
        res.on("error", reject);
        res.on("end", () => {
          const policy = res.headers["content-security-policy"];
          resolve({
            status: res.statusCode,
            body,
            csp: typeof policy === "string" ? policy : undefined,
          });
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("Lab HTTP request timed out")),
    );
    req.on("error", reject);
    req.end();
  });
}

async function checkHttp(directory: string) {
  const child = spawn(
    process.execPath,
    [entry, "serve", directory, "--port", "0"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stderr.resume();
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  let port: number | undefined;
  try {
    const ready: readonly unknown[] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10000) }),
      exited.then(() => {
        throw new Error("Lab stopped before it gave a local address");
      }),
    ]);
    const [line] = ready;
    assert(typeof line === "string");
    const url = new URL(line);
    assert.equal(url.origin, line);
    assert.equal(url.protocol, "http:");
    assert.equal(url.hostname, "localhost");
    port = Number(url.port);
    assert(port > 0);
    const page = await get(port);
    assert.equal(page.status, 200);
    assert.match(page.body, /synthetic/iu);
    assert.match(page.csp ?? "", /frame-ancestors 'none'/u);
    assert.match(page.csp ?? "", /(?:^|;\s*)connect-src 'self';/u);
    assert.equal((await get(port, {}, "/healthz")).status, 200);
    const head = await get(port, { origin: line }, "/healthz", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
    for (const [headers, status] of [
      [{ host: "unexpected.invalid" }, 400],
      [{ origin: "http://unexpected.invalid" }, 403],
      [{ forwarded: "by=localhost" }, 400],
      [{ "sec-fetch-site": "cross-site" }, 403],
    ] as const) {
      const response = await get(port, headers);
      assert.equal(response.status, status);
      for (const value of Object.values(headers))
        assert(!response.body.includes(value));
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    lines.close();
    const ended: readonly unknown[] = await exited;
    const [status, signal] = ended;
    assert.equal(status, 0, `Lab shutdown failed (${String(signal)})`);
  }
  assert(port !== undefined);
  await assert.rejects(get(port), { code: "ECONNREFUSED" });
}

function runtimeMetadata(text: string) {
  const value: unknown = JSON.parse(text);
  if (
    value === null ||
    typeof value !== "object" ||
    !("runtimePassword" in value) ||
    typeof value.runtimePassword !== "string" ||
    !("runId" in value) ||
    typeof value.runId !== "string"
  )
    throw new Error("Invalid disposable test metadata");
  return {
    content: value,
    runtimePassword: value.runtimePassword,
    runId: value.runId,
  };
}

async function checkRole(directory: string, password: string) {
  const { Client } = await import("pg");
  const client = new Client({
    host: join(directory, "socket"),
    port: 5432,
    database: "latchmap_lab",
    user: "latchmap_runtime",
    password,
    ssl: false,
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
  });
  try {
    await client.connect();
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT has_table_privilege('latchmap_lab_meta.run_marker', 'SELECT') AS readable,
              has_table_privilege('latchmap_lab_meta.run_marker', 'UPDATE') AS writable,
              has_schema_privilege('latchmap_lab_meta', 'CREATE') AS create_in_marker_schema,
              pg_has_role(current_user, 'pg_read_all_settings', 'MEMBER') AS settings_role,
              (SELECT rolsuper OR rolcreatedb OR rolcreaterole FROM pg_roles WHERE rolname = current_user) AS elevated`,
    );
    assert.deepEqual(rows, [
      {
        readable: true,
        writable: false,
        create_in_marker_schema: false,
        settings_role: false,
        elevated: false,
      },
    ]);
  } finally {
    await client.end();
  }
}

using other = mkdtempDisposableSync(join(tmpdir(), "latchmap-outside-test-"));
const sentinel = join(other.path, "keep.txt");
writeFileSync(sentinel, "outside this run\n", { mode: 0o600 });
const reset = (directory: string) => ["reset", directory, "--confirm"];
assert.notEqual(invoke(reset(other.path)).status, 0);
assert.equal(readFileSync(sentinel, "utf8"), "outside this run\n");

const directory = done("init").trim();
let removed = false;
try {
  assert.match(directory, /^\/tmp\/latchmap-lab-[A-Za-z0-9]+$/u);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  const metadata = join(directory, "lab.json");
  assert.equal(statSync(metadata).mode & 0o777, 0o600);
  assert.equal(
    statSync(join(directory, "controller.secret")).mode & 0o777,
    0o600,
  );
  const original = readFileSync(metadata, "utf8");
  const saved = runtimeMetadata(original);
  const launch = ["serve", directory, "--port", "0"];
  const running = { postgres: "running", marker: "verified" };
  assert.deepEqual(JSON.parse(done("inspect", directory)), running);
  denied("LAB_INVALID_ARGUMENTS", ["serve", directory, "--bind", "0.0.0.0"]);
  denied("LAB_AMBIENT_CONFIG", launch, { HOST: "0.0.0.0" });
  denied("LAB_AMBIENT_CONFIG", launch, {
    DATABASE_URL: "not-a-local-lab-setting",
  });
  denied("LAB_AMBIENT_CONFIG", launch, { NODE_ENV: "production" });
  denied("LAB_ENVIRONMENT_OVERRIDE", launch, { LATCHMAP_LAB_FAULT: "stop" });
  denied("LAB_ENVIRONMENT_OVERRIDE", launch, { LATCHMAP_LAB_CLOCK: "fixed" });
  denied("LAB_CONFIRM_RESET", ["reset", directory]);
  await checkRole(directory, saved.runtimePassword);
  await checkHttp(directory);

  const different =
    saved.runId === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32);
  writeFileSync(
    metadata,
    `${JSON.stringify({ ...saved.content, runId: different })}\n`,
  );
  try {
    denied("LAB_MARKER_MISMATCH", launch);
    denied("LAB_MARKER_MISMATCH", reset(directory));
    assert(existsSync(metadata));
  } finally {
    writeFileSync(metadata, original);
  }
  assert.deepEqual(JSON.parse(done("inspect", directory)), running);
  done("stop-db", directory);
  assert.deepEqual(JSON.parse(done("inspect", directory)), {
    postgres: "stopped",
    marker: "not-checked",
  });
  done("start-db", directory);
  assert.deepEqual(JSON.parse(done("inspect", directory)), running);
  done("stop-db", directory);
  done(...reset(directory));
  removed = true;
  assert(!existsSync(directory));
  assert.equal(readFileSync(sentinel, "utf8"), "outside this run\n");
  console.log(
    JSON.stringify({
      probe: "local-lab-isolation",
      postgres: "private Unix socket",
      host: "localhost",
      startedStoppedAndReset: true,
      unauthorizedInputsDenied: true,
    }),
  );
} finally {
  if (!removed && existsSync(directory)) done(...reset(directory));
}
