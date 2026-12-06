import { relative } from "node:path";
import { parseStrictJson } from "@latchmap/adapters/contracts";
import { LocalFileFault, readLocalFile } from "@latchmap/adapters/local-files";

export class ExportFault extends Error {
  readonly stage: string;
  readonly code: string;
  readonly exitCode: 2 | 3;

  constructor(stage: string, code: string, exitCode: 2 | 3 = 2) {
    super(code);
    this.stage = stage;
    this.code = code;
    this.exitCode = exitCode;
  }
}

export interface ExpectedCounts {
  expectedAccounts: number | undefined;
  expectedCredentials: number | undefined;
}

export function options(args: readonly string[]) {
  const allowed = new Set([
    "--profile",
    "--alias-key",
    "--rp",
    "--out",
    "--expected-accounts",
    "--expected-credentials",
  ]);
  const values = new Map<string, string>();
  let confirmed = false;
  const invalid = () => new ExportFault("arguments", "invalid-arguments");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--confirm-single-rp" && !confirmed) {
      confirmed = true;
    } else {
      if (arg === undefined || !allowed.has(arg) || values.has(arg))
        throw invalid();
      const value = args[++i];
      if (!value || value.startsWith("--")) throw invalid();
      values.set(arg, value);
    }
  }
  const profilePath = values.get("--profile");
  const keyPath = values.get("--alias-key");
  const outputPath = values.get("--out");
  const rp = values.get("--rp");
  if (
    !confirmed ||
    !profilePath ||
    !keyPath ||
    !outputPath ||
    !rp ||
    !/^[A-Za-z0-9_-]{1,96}(?![\s\S])/u.test(rp)
  )
    throw invalid();
  if (
    relative(profilePath, outputPath) === "" ||
    relative(keyPath, outputPath) === ""
  )
    throw new ExportFault("arguments", "output-exists");

  function expected(flag: string): number | undefined {
    const value = values.get(flag);
    if (value === undefined) return undefined;
    const n = Number(value);
    if (
      !/^(?:0|[1-9][0-9]*)(?![\s\S])/u.test(value) ||
      !Number.isSafeInteger(n)
    )
      throw invalid();
    return n;
  }
  const expectedAccounts = expected("--expected-accounts");
  const expectedCredentials = expected("--expected-credentials");
  return {
    profilePath,
    keyPath,
    outputPath,
    rp,
    expectedAccounts,
    expectedCredentials,
  };
}

export interface Profile {
  socket: string;
  port: number;
  user: string;
  database: string;
  password?: string;
}

export async function privateBytes(
  stage: string,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
) {
  try {
    return await readLocalFile(path, maxBytes, signal, { ownerOnly: true });
  } catch (error) {
    if (error instanceof LocalFileFault)
      throw new ExportFault(
        stage,
        "private-file-rejected",
        error.exitCode === 3 ? 3 : 2,
      );
    throw error;
  }
}

export async function readProfile(
  path: string,
  signal: AbortSignal,
): Promise<Profile> {
  const bytes = await privateBytes("profile", path, 4096, signal);
  const invalid = () => new ExportFault("profile", "invalid-profile");
  let value: unknown;
  try {
    value = parseStrictJson(bytes, {
      maxBytes: 4096,
      maxDepth: 2,
      onUnsafeInteger(fields) {
        if (fields.length === 1 && fields[0] === "port") throw invalid();
      },
    });
  } catch {
    throw invalid();
  } finally {
    bytes.fill(0);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  for (const key of Object.keys(value)) {
    if (
      key !== "socket" &&
      key !== "port" &&
      key !== "user" &&
      key !== "database" &&
      key !== "password"
    )
      throw invalid();
  }
  const validString = (s: unknown): s is string =>
    typeof s === "string" &&
    s.length > 0 &&
    s.isWellFormed() &&
    !s.includes("\0");
  if (
    !("socket" in value) ||
    !validString(value.socket) ||
    !value.socket.startsWith("/") ||
    !("port" in value) ||
    typeof value.port !== "number" ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65535 ||
    Buffer.byteLength(`${value.socket}/.s.PGSQL.${value.port}`) > 107 ||
    !("user" in value) ||
    !validString(value.user) ||
    !("database" in value) ||
    !validString(value.database)
  )
    throw invalid();
  const { socket, port, user, database } = value;
  if (!("password" in value)) return { socket, port, user, database };
  if (!validString(value.password)) throw invalid();
  return { socket, port, user, database, password: value.password };
}

export function rejectAmbientOverrides(env: NodeJS.ProcessEnv) {
  if (
    Object.keys(env).some((key) =>
      /^(?:PG[A-Z_]|NODE_PG_|DATABASE_URL$|SUPABASE_DB_)/u.test(key),
    )
  )
    throw new ExportFault("profile", "ambient-connection-override");
}
