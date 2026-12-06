import { createHmac, type KeyObject } from "node:crypto";
import { Socket } from "node:net";
import type { InventoryData } from "@latchmap/adapters/account-model";
import type { Client, QueryResultRow } from "pg";
import { CoseContradiction, mapCose, maxKeyBytes } from "./cose.ts";
import { ExportFault, type ExpectedCounts, type Profile } from "./input.ts";
import * as sql from "./sql.ts";

const maxRowsPerTable = 16_000;
const maxTotalKeyBytes = 8 * 1024 * 1024;
export const mappingRevision = "supabase-auth-2_198_0-v1";

interface SchemaRow {
  relation: string;
  attribute: string;
  type: string;
  base_table: boolean;
  rls: boolean;
  privileged: boolean;
  as_of: string;
}

interface CredentialRow {
  id: string | null;
  within_budget: boolean | null;
  user_id: string | null;
  public_key: Buffer | null;
  backup_eligible: boolean | null;
  backed_up: boolean | null;
  created: string | null;
  used: string | null;
  chronology: boolean | null;
}

function alias(
  key: KeyObject,
  rp: string,
  kind: "a" | "c" | "e" | "s",
  id: string,
) {
  const mac = createHmac("sha256", key)
    .update(`latchmap-supabase-export-v1\0${kind}\0${rp}\0${id}`)
    .digest("base64url");
  return `${kind}_${mac}`;
}

function floorMs(value: string) {
  // SQL checks unrounded chronology before this conversion.
  return `${value.slice(0, 23)}Z`;
}

async function query<Row extends QueryResultRow>(
  client: Client,
  stage: string,
  text: string,
  values: unknown[] = [],
) {
  try {
    return (await client.query<Row>(text, values)).rows;
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "57014" || code === "55P03")
      throw new ExportFault(stage, "database-timeout", 3);
    if (code === "42501") throw new ExportFault(stage, "database-permission");
    throw new ExportFault(stage, "database-query-failed", 3);
  }
}

async function readSnapshot(
  client: Client,
  rp: string,
  key: KeyObject,
  expected: ExpectedCounts,
  signal: AbortSignal,
): Promise<InventoryData> {
  await query(
    client,
    "snapshot",
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  const schema = await query<SchemaRow>(client, "schema", sql.inspectSchema, [
    [...sql.columns.keys()],
  ]);
  if (schema.some((row) => row.privileged))
    throw new ExportFault("schema", "privileged-role");
  const rawAsOf = schema[0]?.as_of;
  if (
    rawAsOf === undefined ||
    schema.length !== sql.columns.size ||
    schema.some(
      (row) =>
        !row.base_table ||
        sql.columns.get(`${row.relation}.${row.attribute}`) !== row.type,
    )
  )
    throw new ExportFault("schema", "unsupported-schema");
  const asOf = floorMs(rawAsOf);

  const [owners] = await query<{ rows: number; instances: number }>(
    client,
    "scope",
    sql.ownerStats,
    [maxRowsPerTable + 1],
  );
  const [keys] = await query<{ rows: number; largest: number; total: string }>(
    client,
    "scope",
    sql.credentialStats,
    [maxRowsPerTable + 1],
  );
  if (owners === undefined || keys === undefined)
    throw new ExportFault("scope", "visible-count-mismatch");
  if (
    owners.rows > maxRowsPerTable ||
    keys.rows > maxRowsPerTable ||
    keys.largest > maxKeyBytes ||
    Number(keys.total) > maxTotalKeyBytes
  )
    throw new ExportFault("scope", "source-limit", 3);
  if (owners.instances > 1)
    throw new ExportFault("scope", "ambiguous-instance");
  const { expectedAccounts, expectedCredentials } = expected;
  if (
    (expectedAccounts !== undefined && expectedAccounts !== owners.rows) ||
    (expectedCredentials !== undefined && expectedCredentials !== keys.rows)
  )
    throw new ExportFault("scope", "declared-count-mismatch");
  const coverage =
    expectedAccounts !== undefined &&
    expectedCredentials !== undefined &&
    !schema.some((row) => row.rls)
      ? "complete"
      : "partial";
  const output: InventoryData = {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: {
      asOf,
      scope: [rp],
      sourceClass: "authorized-export",
      accountUniverse: expectedAccounts ?? null,
      coverage: {
        accounts: coverage,
        credentials: coverage,
        methods: "unknown",
        evidence: "partial",
        sessions: "unknown",
      },
      mappingRevision,
      aliasNamespace: alias(key, rp, "s", ""),
    },
    accounts: [],
    credentials: [],
    methods: [],
    evidence: [],
    sessions: [],
  };

  const sourceOwners = await query<{ id: string | null; instances: number }>(
    client,
    "accounts",
    sql.readOwners,
    [owners.rows + 1],
  );
  if (sourceOwners.length !== owners.rows)
    throw new ExportFault("accounts", "visible-count-mismatch");
  if (sourceOwners.some((row) => row.instances > 1))
    throw new ExportFault("scope", "ambiguous-instance");
  const accounts = new Map<string, string>();
  for (const { id } of sourceOwners) {
    if (id === null) throw new ExportFault("accounts", "invalid-account");
    if (accounts.has(id))
      throw new ExportFault("accounts", "duplicate-account");
    const account = alias(key, rp, "a", id);
    accounts.set(id, account);
    output.accounts.push({
      rp,
      account,
      assurance: "unknown",
      coverage: "inherit",
      lastActivity: null,
    });
  }

  const rows = await query<CredentialRow>(
    client,
    "credentials",
    sql.readCredentials,
    [rawAsOf, keys.rows + 1, maxKeyBytes, maxTotalKeyBytes],
  );
  try {
    if (rows.length !== keys.rows)
      throw new ExportFault("credentials", "visible-count-mismatch");
    const ids = new Set<string>();
    for (const row of rows) {
      signal.throwIfAborted();
      if (row.within_budget === false)
        throw new ExportFault("credentials", "source-limit", 3);
      const {
        id,
        user_id,
        public_key,
        backup_eligible,
        backed_up,
        created,
        used,
        chronology,
      } = row;
      if (
        id === null ||
        public_key === null ||
        backup_eligible === null ||
        backed_up === null
      )
        throw new ExportFault("credentials", "invalid-credential");
      if (ids.has(id))
        throw new ExportFault("credentials", "duplicate-credential");
      ids.add(id);
      const account = user_id === null ? undefined : accounts.get(user_id);
      if (account === undefined)
        throw new ExportFault("credentials", "orphan-credential");
      if (!chronology || created === null)
        throw new ExportFault("credentials", "invalid-chronology");
      if (backed_up && !backup_eligible)
        throw new ExportFault("credentials", "invalid-backup-flags");
      const { algorithm, alg, keyType, curve } = mapCose(public_key);
      public_key.fill(0);
      const credential = alias(key, rp, "c", id);
      const evidence = alias(key, rp, "e", id);
      output.credentials.push({
        rp,
        account,
        credential,
        alg,
        keyType,
        curve,
        state: "active",
        persisted: true,
        usable: "unknown",
        createdAt: floorMs(created),
        lastAssertion: null,
        storage: {
          lastUsedAt: used === null ? null : floorMs(used),
          algorithm,
        },
        backupEligible: backup_eligible,
        backupState: backed_up,
        evidence: [evidence],
      });
      output.evidence.push({
        id: evidence,
        claim: "persist-credential",
        subject: credential,
        account,
        source: "supabase-auth-storage",
        scope: { rp, environment: null, alg },
        at: asOf,
        expiresAt: null,
        outcome: "positive",
        confidence: "high",
        rationale: "The snapshot contains this credential row.",
        artifactDigest: null,
        class: "observed",
        subtype: "storage-only",
      });
    }
  } catch (error) {
    for (const row of rows) row.public_key?.fill(0);
    if (error instanceof CoseContradiction)
      throw new ExportFault("credentials", "contradictory-cose-key");
    throw error;
  }
  await query(client, "snapshot", "COMMIT");
  // Output order must not reveal the order of raw identifiers.
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  output.accounts.sort((a, b) => compare(a.account, b.account));
  output.credentials.sort((a, b) => compare(a.credential, b.credential));
  output.evidence.sort((a, b) => compare(a.id, b.id));
  return output;
}

export async function exportSnapshot(
  profile: Profile,
  rp: string,
  key: KeyObject,
  expected: ExpectedCounts,
  signal: AbortSignal,
) {
  // Import after rejecting ambient overrides. Some pg options are read at import time.
  const { default: pg } = await import("pg");
  signal.throwIfAborted();
  const socket = new Socket();
  const close = () => {
    socket.destroy();
  };
  const client = new pg.Client({
    host: profile.socket,
    port: profile.port,
    user: profile.user,
    database: profile.database,
    password:
      profile.password ??
      (() => {
        throw new ExportFault("connection", "password-required");
      }),
    ssl: false,
    stream: () => socket,
    connectionTimeoutMillis: 3000,
    query_timeout: 5500,
    options:
      "-c search_path=pg_catalog -c statement_timeout=5000 -c lock_timeout=2000 -c idle_in_transaction_session_timeout=6000 -c row_security=on -c default_transaction_read_only=on",
  });
  client.on("error", close);
  signal.addEventListener("abort", close, { once: true });
  try {
    try {
      await client.connect();
    } catch (error) {
      if (error instanceof ExportFault) throw error;
      throw new ExportFault("connection", "database-connection-failed", 3);
    }
    return await readSnapshot(client, rp, key, expected, signal);
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}
