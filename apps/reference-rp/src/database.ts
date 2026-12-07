import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Client } from "pg";
import {
  activateRotationPolicy,
  activateRoutinePolicy,
  installInitialPolicy,
} from "./initial-policy.ts";
import {
  activateIncident,
  checkIncidentAnchor,
  initializeIncidentAnchor,
  reconcileIncident,
} from "./incident-control.ts";
import {
  LabFault,
  requireLabEnvironment,
  type LabDatabase,
} from "./lab-boundary.ts";
import {
  checkOwnedTree,
  checkSocket,
  hasCode,
  loadMetadata,
  newDirectory,
  pathExists,
  privateDirectory,
  privateText,
  removeOwnedTree,
  safely,
  unsafe,
  withDirectory,
  type LabMetadata,
} from "./lab-directory.ts";
import {
  applyLabMigrations,
  labMigrations,
  verifyLabSchema,
} from "./migrations.ts";
import {
  inTransaction,
  postgresControl,
  type StorageAccess,
} from "./transaction.ts";

const database = "latchmap_lab";
const admin = "latchmap_admin";
const runtime = "latchmap_runtime";
const port = 5432;
const startupMillis = 15_000;
const queryMillis = 3_000;
const markerTable = "latchmap_lab_meta.run_marker";
const adminFile = "controller.secret";
const runFile = promisify(execFile);
const hba = `local postgres ${admin} scram-sha-256\nlocal ${database} ${admin},${runtime} scram-sha-256\n`;

function dataPath(directory: string): string {
  return join(directory, "data");
}

function socketPath(directory: string): string {
  return join(directory, "socket");
}

function socketFile(directory: string): string {
  return join(socketPath(directory), `.s.PGSQL.${port}`);
}

function pidFile(directory: string): string {
  return join(dataPath(directory), "postmaster.pid");
}

function pgConfig(directory: string): string {
  return `listen_addresses = ''
unix_socket_directories = '${socketPath(directory)}'
unix_socket_permissions = 0700
port = ${port}
ssl = off
password_encryption = 'scram-sha-256'
`;
}

function pgEnv(directory: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: directory, LC_ALL: "C", TZ: "UTC" };
}

function pgTool(
  name: "initdb" | "postgres" | "pg_dump" | "pg_restore",
): string {
  const bindir = process.env.PG17_BINDIR;
  if (bindir === undefined) return name;
  if (!isAbsolute(bindir)) throw new LabFault("LAB_POSTGRES_TOOLCHAIN");
  return join(bindir, name);
}

async function requirePg17(directory: string): Promise<void> {
  try {
    const { stdout } = await runFile(pgTool("postgres"), ["--version"], {
      env: pgEnv(directory),
      timeout: queryMillis,
      maxBuffer: 4096,
    });
    if (/^postgres \(PostgreSQL\) 17\.\d+(?:\s|$)/u.test(stdout)) return;
  } catch {
    // Do not expose command output or executable paths.
  }
  throw new LabFault("LAB_POSTGRES_TOOLCHAIN");
}

async function controllerPassword(lab: LabMetadata): Promise<string> {
  const secret = await privateText(join(lab.directory, adminFile));
  if (
    secret.length !== 65 ||
    !/^[a-f0-9]{64}\n$/u.test(secret) ||
    secret.slice(0, 64) === lab.runtimePassword
  )
    throw new LabFault("LAB_INVALID_METADATA");
  return secret.slice(0, 64);
}

async function checkConfig(directory: string): Promise<void> {
  const data = dataPath(directory);
  if (
    (await privateText(join(data, "PG_VERSION"))) !== "17\n" ||
    (await privateText(join(data, "postgresql.conf"))) !==
      pgConfig(directory) ||
    (await privateText(join(data, "postgresql.auto.conf"))) !== "" ||
    (await privateText(join(data, "pg_hba.conf"))) !== hba ||
    (await privateText(join(data, "pg_ident.conf"))) !== "" ||
    (await pathExists(join(data, "standby.signal"))) ||
    (await pathExists(join(data, "recovery.signal")))
  )
    unsafe();
}

async function stopped(directory: string): Promise<boolean> {
  if (await pathExists(pidFile(directory))) return false;
  if (
    (await pathExists(socketFile(directory))) ||
    (await pathExists(`${socketFile(directory)}.lock`))
  )
    unsafe();
  return true;
}

async function readyPid(directory: string): Promise<number | undefined> {
  let contents: string;
  try {
    contents = await privateText(pidFile(directory));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const [pid, data, time, pgPort, socket, listen, , status] =
    contents.split("\n");
  if (status?.trim() !== "ready") return undefined;
  if (
    pid === undefined ||
    !/^[1-9]\d{0,9}$/u.test(pid) ||
    Number(pid) < 2 ||
    Number(pid) > 2_147_483_647 ||
    data !== dataPath(directory) ||
    time === undefined ||
    !/^\d+$/u.test(time) ||
    pgPort !== String(port) ||
    socket !== socketPath(directory) ||
    listen !== ""
  )
    unsafe();
  await checkSocket(socketFile(directory));
  const socketLock = (await privateText(`${socketFile(directory)}.lock`)).split(
    "\n",
  );
  if (socketLock[0] !== pid || socketLock[1] !== data || socketLock[2] !== time)
    unsafe();
  return Number(pid);
}

async function runningPid(directory: string): Promise<number> {
  const pid = await readyPid(directory);
  if (pid === undefined) throw new LabFault("LAB_DATABASE_NOT_READY");
  return pid;
}

interface SpawnedServer {
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  readonly done: () => boolean;
}

function spawnServer(directory: string): SpawnedServer {
  const child = spawn(pgTool("postgres"), ["-D", dataPath(directory)], {
    env: pgEnv(directory),
    stdio: "ignore",
    detached: true,
  });
  let done = false;
  const { promise: exited, resolve } = Promise.withResolvers<void>();
  const finish = () => {
    done = true;
    resolve();
  };
  child.once("error", finish);
  child.once("exit", finish);
  return { child, exited, done: () => done };
}

async function stopChild(server: SpawnedServer): Promise<void> {
  if (server.done()) return;
  // Signal only the child that this operation spawned.
  server.child.kill("SIGINT");
  const abort = new AbortController();
  try {
    await Promise.race([
      server.exited,
      delay(startupMillis, undefined, { signal: abort.signal }).then(() => {
        throw new LabFault("LAB_POSTGRES_TIMEOUT");
      }),
    ]);
  } finally {
    abort.abort();
    server.child.unref();
  }
}

async function startServer(
  directory: string,
  validate: () => Promise<void>,
): Promise<void> {
  await checkOwnedTree(directory);
  await checkConfig(directory);
  if (!(await stopped(directory))) throw new LabFault("LAB_DATABASE_NOT_READY");
  const end = performance.now() + startupMillis;
  const server = spawnServer(directory);
  try {
    while (performance.now() < end) {
      if (server.done()) throw new LabFault("LAB_POSTGRES_START_FAILED");
      const pid = await readyPid(directory);
      if (pid !== undefined) {
        if (pid !== server.child.pid) unsafe();
        await validate();
        server.child.unref();
        return;
      }
      await delay(50);
    }
    throw new LabFault("LAB_POSTGRES_TIMEOUT");
  } catch (error) {
    await stopChild(server);
    throw error;
  }
}

async function connect(
  lab: LabMetadata,
  role: typeof admin | typeof runtime,
  password: string,
  db = database,
): Promise<Client> {
  requireLabEnvironment(process.env);
  await runningPid(lab.directory);
  // Loading pg earlier would let NODE_PG_FORCE_NATIVE select a driver before the check.
  const { Client } = await import("pg");
  const client = new Client({
    host: socketPath(lab.directory),
    port,
    user: role,
    password,
    database: db,
    ssl: false,
    application_name: "latchmap-lab",
    options: "-c search_path=pg_catalog",
    connectionTimeoutMillis: queryMillis,
    query_timeout: queryMillis,
    statement_timeout: queryMillis,
    lock_timeout: queryMillis,
  });
  client.on("error", () => {
    client.end().catch(() => undefined);
  });
  try {
    await client.connect();
    return client;
  } catch {
    await client.end().catch(() => undefined);
    throw new LabFault("LAB_DATABASE_CONNECT_FAILED");
  }
}

async function checkSession(
  client: Client,
  role: typeof admin | typeof runtime,
): Promise<void> {
  // The private pid and socket checks enforce the listener settings at connect time.
  const session = await client.query<{ local: boolean }>(
    `
    SELECT current_database() = $1 AND session_user = $2 AND current_user = $2
      AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
      AND current_setting('port') = $3
      AND current_setting('server_version_num')::integer BETWEEN 170000 AND 179999 AS local
  `,
    [database, role, String(port)],
  );
  if (session.rows[0]?.local !== true) throw new LabFault("LAB_DATABASE_SCOPE");
}

async function checkMarker(client: Client, lab: LabMetadata): Promise<void> {
  try {
    const marker = await client.query<{ run_id: string }>(
      `SELECT run_id FROM ${markerTable} LIMIT 2`,
    );
    if (marker.rows.length === 1 && marker.rows[0]?.run_id === lab.runId)
      return;
  } catch (error) {
    if (
      !hasCode(error, "42P01") &&
      !hasCode(error, "3F000") &&
      !hasCode(error, "42703")
    )
      throw error;
  }
  throw new LabFault("LAB_MARKER_MISMATCH");
}

async function checkRuntime(client: Client, lab: LabMetadata): Promise<void> {
  await checkSession(client, runtime);
  await checkMarker(client, lab);
  const privileges = await client.query<{ restricted: boolean }>(`
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = pg_roles.oid)
      AND NOT has_database_privilege(current_database(), 'CREATE,TEMP')
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE'))
      AND NOT has_table_privilege('${markerTable}', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      AND NOT has_any_column_privilege('${markerTable}', 'INSERT,UPDATE,REFERENCES') AS restricted
    FROM pg_roles WHERE rolname = current_user
  `);
  if (privileges.rows[0]?.restricted !== true)
    throw new LabFault("LAB_DATABASE_PRIVILEGES");
}

async function verifyRuntime(lab: LabMetadata): Promise<void> {
  const client = await connect(lab, runtime, lab.runtimePassword);
  try {
    await checkRuntime(client, lab);
  } finally {
    await client.end();
  }
}

async function bootstrap(
  lab: LabMetadata,
  password: string,
  prepare: (owner: Client) => Promise<void>,
): Promise<void> {
  const setup = await connect(lab, admin, password, "postgres");
  try {
    // The password is generated hex and is never passed to a process as an argument.
    await setup.query(
      `CREATE ROLE ${runtime} LOGIN NOINHERIT PASSWORD '${lab.runtimePassword}'`,
    );
    await setup.query(`CREATE DATABASE ${database}`);
    await setup.query(
      `REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC`,
    );
  } finally {
    await setup.end();
  }
  const owner = await connect(lab, admin, password);
  try {
    await owner.query(`
      BEGIN;
      REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
      GRANT CONNECT ON DATABASE ${database} TO ${runtime};
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      CREATE SCHEMA latchmap_lab_meta;
      CREATE TABLE ${markerTable} (run_id text PRIMARY KEY);
      GRANT USAGE ON SCHEMA latchmap_lab_meta TO ${runtime};
      GRANT SELECT ON ${markerTable} TO ${runtime};
    `);
    await owner.query(`INSERT INTO ${markerTable} (run_id) VALUES ($1)`, [
      lab.runId,
    ]);
    await owner.query("COMMIT");
    await prepare(owner);
  } finally {
    await owner.end();
  }
}

function postmasterExited(pid: number): boolean {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return /^State:\s+[ZX]\s/mu.test(status);
  } catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ESRCH")) return true;
    throw error;
  }
}

async function verifiedStop(lab: LabMetadata, password: string): Promise<void> {
  await verifyRuntime(lab);
  const pid = await runningPid(lab.directory);
  const owner = await connect(lab, admin, password);
  try {
    await checkSession(owner, admin);
    await checkMarker(owner, lab);
    const result = await owner.query<{ pid: number; data: string }>(`
      SELECT pg_backend_pid() AS pid, current_setting('data_directory') AS data
    `);
    const backend = result.rows[0];
    if (
      backend === undefined ||
      !Number.isSafeInteger(backend.pid) ||
      backend.pid < 2 ||
      backend.data !== dataPath(lab.directory) ||
      (await runningPid(lab.directory)) !== pid
    )
      unsafe();
    // Match the authenticated backend to its parent before signaling the postmaster.
    const parent = /^PPid:\s+(\d+)$/mu.exec(
      readFileSync(`/proc/${backend.pid}/status`, "utf8"),
    );
    if (
      parent?.[1] !== String(pid) ||
      readlinkSync(`/proc/${pid}/cwd`) !== backend.data ||
      basename(readlinkSync(`/proc/${pid}/exe`)) !== "postgres"
    )
      unsafe();
    process.kill(pid, "SIGINT");
  } finally {
    await owner.end();
  }
  const end = performance.now() + startupMillis;
  while (performance.now() < end) {
    if (
      !(await pathExists(pidFile(lab.directory))) &&
      !(await pathExists(socketFile(lab.directory))) &&
      !(await pathExists(`${socketFile(lab.directory)}.lock`)) &&
      postmasterExited(pid)
    )
      return;
    await delay(50);
  }
  throw new LabFault("LAB_POSTGRES_TIMEOUT");
}

async function installCurrentSchema(owner: Client): Promise<void> {
  await applyLabMigrations(owner, await labMigrations());
  await installInitialPolicy(owner);
}

export async function createLab(
  prepare: (owner: Client) => Promise<void> = installCurrentSchema,
): Promise<string> {
  return safely(async () => {
    const directory = await newDirectory();
    try {
      await requirePg17(directory);
      await mkdir(socketPath(directory), { mode: 0o700 });
      const password = randomBytes(32).toString("hex");
      const pwfile = join(directory, adminFile);
      await writeFile(pwfile, `${password}\n`, { mode: 0o600, flag: "wx" });
      const data = dataPath(directory);
      await runFile(
        pgTool("initdb"),
        [
          "-D",
          data,
          "--locale=C",
          "--encoding=UTF8",
          `--username=${admin}`,
          `--pwfile=${pwfile}`,
          "--auth-local=scram-sha-256",
          "--auth-host=scram-sha-256",
        ],
        { env: pgEnv(directory), timeout: 30_000, maxBuffer: 65_536 },
      ).catch((error: unknown) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "killed" in error &&
          error.killed === true
        )
          throw new LabFault("LAB_POSTGRES_TIMEOUT");
        throw new LabFault("LAB_POSTGRES_INIT_FAILED");
      });
      const { dev, ino } = await privateDirectory(data);
      const lab: LabMetadata = {
        version: 2,
        directory,
        runId: randomBytes(16).toString("hex"),
        runtimePassword: randomBytes(32).toString("hex"),
        dataDevice: String(dev),
        dataInode: String(ino),
      };
      await writeFile(join(data, "postgresql.conf"), pgConfig(directory));
      await writeFile(join(data, "postgresql.auto.conf"), "");
      await writeFile(join(data, "pg_hba.conf"), hba);
      await writeFile(join(data, "pg_ident.conf"), "");
      await startServer(directory, async () => {
        await bootstrap(lab, password, prepare);
        await verifyRuntime(lab);
        await initializeIncidentAnchor(lab);
        await writeFile(
          join(directory, "lab.json"),
          `${JSON.stringify(lab)}\n`,
          { mode: 0o600, flag: "wx" },
        );
      });
      return directory;
    } catch (error) {
      if (!hasCode(error, "LAB_POSTGRES_TIMEOUT") && (await stopped(directory)))
        await removeOwnedTree(directory);
      throw error;
    }
  });
}

export async function startLab(directory: string): Promise<void> {
  await withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    if (!(await stopped(directory))) return verifyRuntime(lab);
    await requirePg17(directory);
    await startServer(directory, () => verifyRuntime(lab));
  });
}

export async function inspectLab(directory: string): Promise<{
  readonly postgres: "running" | "stopped";
  readonly marker: "verified" | "not-checked";
}> {
  return withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    if (await stopped(directory))
      return { postgres: "stopped", marker: "not-checked" };
    await verifyRuntime(lab);
    return { postgres: "running", marker: "verified" };
  });
}

export async function stopLab(directory: string): Promise<void> {
  await withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    if (await stopped(directory)) throw new LabFault("LAB_DATABASE_NOT_READY");
    await verifiedStop(lab, await controllerPassword(lab));
  });
}

export async function resetLab(directory: string): Promise<void> {
  await withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    const password = await controllerPassword(lab);
    if (await stopped(directory)) {
      await requirePg17(directory);
      await startServer(directory, () => verifiedStop(lab, password));
    } else {
      await verifiedStop(lab, password);
    }
    const current = await loadMetadata(directory);
    if (
      current.runId !== lab.runId ||
      current.dataDevice !== lab.dataDevice ||
      current.dataInode !== lab.dataInode
    )
      unsafe();
    if (!(await stopped(directory)))
      throw new LabFault("LAB_DATABASE_NOT_READY");
    await removeOwnedTree(directory);
  });
}

export async function migrateLab(directory: string): Promise<void> {
  await withLabOwner(directory, installCurrentSchema);
}

export function activateRoutineLab(
  directory: string,
  now: () => Date,
): Promise<void> {
  return withLabOwner(directory, (owner, lab) =>
    activateRoutinePolicy(owner, now, () => checkIncidentAnchor(owner, lab)),
  );
}

export function activateRotationLab(
  directory: string,
  now: () => Date,
): Promise<void> {
  return withLabOwner(directory, (owner, lab) =>
    activateRotationPolicy(owner, now, () => checkIncidentAnchor(owner, lab)),
  );
}

export function activateLabIncident(
  directory: string,
  now: () => Date,
): Promise<void> {
  return withLabOwner(directory, (owner, lab) =>
    activateIncident(owner, lab, now),
  );
}

export function reconcileLabIncident(
  directory: string,
  now: () => Date,
): Promise<void> {
  return withLabOwner(directory, (owner, lab) =>
    reconcileIncident(owner, lab, now),
  );
}

// Only the synthetic drill uses this fixed backup in its own run directory.
export function incidentCheckpoint(
  directory: string,
  action: "save" | "restore",
): Promise<void> {
  return withLabOwner(directory, async (_, lab) => {
    const file = join(lab.directory, "incident-checkpoint.dump");
    const connection = [
      "--host",
      socketPath(directory),
      "--port",
      String(port),
      "--username",
      admin,
      "--dbname",
      database,
      "--no-password",
    ];
    const env = {
      ...pgEnv(directory),
      PGPASSWORD: await controllerPassword(lab),
    };
    if (action === "save") {
      await writeFile(file, "", { mode: 0o600, flag: "wx" });
      await runFile(
        pgTool("pg_dump"),
        [
          ...connection,
          "--format=custom",
          "--schema=latchmap_rp",
          "--schema=latchmap_lab_meta",
          "--file",
          file,
        ],
        { env, timeout: 15_000, maxBuffer: 65_536 },
      );
    } else {
      const saved = await lstat(file);
      if (
        !saved.isFile() ||
        saved.nlink !== 1 ||
        saved.uid !== process.getuid?.() ||
        (saved.mode & 0o7777) !== 0o600
      )
        throw new LabFault("LAB_INVALID_CHECKPOINT");
      await runFile(
        pgTool("pg_restore"),
        [
          ...connection,
          "--clean",
          "--if-exists",
          "--single-transaction",
          "--exit-on-error",
          file,
        ],
        { env, timeout: 15_000, maxBuffer: 65_536 },
      );
    }
  });
}

async function withLabOwner(
  directory: string,
  action: (owner: Client, lab: LabMetadata) => Promise<void>,
): Promise<void> {
  await withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    await verifyRuntime(lab);
    const owner = await connect(lab, admin, await controllerPassword(lab));
    try {
      await checkSession(owner, admin);
      await checkMarker(owner, lab);
      await action(owner, lab);
    } finally {
      await owner.end();
    }
  });
}

async function openRuntime(lab: LabMetadata) {
  const client = await connect(lab, runtime, lab.runtimePassword);
  const verify = async () => {
    await checkRuntime(client, lab);
    await verifyLabSchema(client);
  };
  try {
    await verify();
    return { client, verify };
  } catch (error) {
    await client.end();
    throw error;
  }
}

function checkedDirectory(directory: string): Promise<LabMetadata> {
  return withDirectory(directory, async (lab) => {
    await checkConfig(directory);
    return lab;
  });
}

export async function labStorage(directory: string): Promise<StorageAccess> {
  const lab = await checkedDirectory(directory);
  return (action) =>
    safely(async () => {
      const { client } = await openRuntime(lab);
      try {
        const control = postgresControl(client);
        return await action(client, async (statement) => {
          const result = await control(statement);
          if (statement === "BEGIN") await checkIncidentAnchor(client, lab);
          return result;
        });
      } finally {
        await client.end();
      }
    });
}

export async function openLabDatabase(directory: string): Promise<LabDatabase> {
  const lab = await checkedDirectory(directory);
  const { client, verify: verifyRuntime } = await safely(() =>
    openRuntime(lab),
  );
  async function verifyAnchor(): Promise<void> {
    const checked = await inTransaction(postgresControl(client), () =>
      checkIncidentAnchor(client, lab),
    );
    if (checked.kind === "committed") return;
    if (checked.kind === "rolled-back" && checked.failure instanceof LabFault)
      throw checked.failure;
    throw new LabFault("LAB_DISTRUST_HISTORY_MISMATCH", 3);
  }
  let checking: Promise<void> | undefined;
  function verify(): Promise<void> {
    return (checking ??= safely(async () => {
      await verifyRuntime();
      await verifyAnchor();
    }).finally(() => {
      checking = undefined;
    }));
  }
  try {
    await verifyAnchor();
  } catch (error) {
    await client.end();
    throw error;
  }
  return {
    verify,
    close: () => safely(() => client.end()),
  };
}
