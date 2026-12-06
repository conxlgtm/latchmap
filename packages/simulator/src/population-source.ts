import { isDeepStrictEqual } from "node:util";
import type { InventoryData } from "@latchmap/adapters/account-model";
import {
  payloadDigest,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
import { compareSessions } from "@latchmap/core/inventory-model";
import {
  populationSize,
  type PopulationDefinition,
} from "@latchmap/core/population";
import {
  generatePopulation,
  populationSnapshot,
  type PopulationBundle,
} from "./generate.ts";

const maxMaterializedRows = 100_000;

export interface MaterializedPopulation {
  readonly kind: "materialized-synthetic";
  readonly populationDigest: string;
  readonly accounts: number;
}

const materializedBundles = new WeakMap<
  MaterializedPopulation,
  Iterable<PopulationBundle>
>();

function freezeOwned<T>(value: T): void {
  if (value === null || typeof value !== "object") return;
  for (const key in value) freezeOwned(value[key]);
  Object.freeze(value);
}

function matching<T>(actual: unknown, expected: T): actual is T {
  return isDeepStrictEqual(actual, expected);
}

function requireMatch<T>(actual: unknown, expected: T, table: string): T {
  if (!matching(actual, expected))
    throw new TypeError(`EXPANDED_POPULATION_MISMATCH: ${table}`);
  return actual;
}

function indexRows<Row>(rows: readonly Row[], key: (row: Row) => string) {
  const index = new Map<string, Row>();
  for (const row of rows) index.set(key(row), row);
  return index;
}

/** Match and take ownership of rows from a validated synthetic inventory. */
export function materializePopulation(
  definition: PopulationDefinition,
  digest: string,
  inventory: InventoryData,
): MaterializedPopulation {
  const normalized = validatePopulationDefinition(definition);
  const size = populationSize(normalized);
  const { accounts, rows } = size;
  if (rows > maxMaterializedRows)
    throw new RangeError("POPULATION_MATERIALIZATION_LIMIT");
  if (digest !== payloadDigest("population", normalized))
    throw new TypeError("POPULATION_DIGEST_MISMATCH");

  requireMatch(inventory.snapshot, populationSnapshot(normalized), "snapshot");
  const tables = [
    "accounts",
    "credentials",
    "methods",
    "evidence",
    "sessions",
  ] as const;
  for (const table of tables)
    requireMatch(inventory[table].length, size[table], table);
  const accountRows = indexRows(inventory.accounts, ({ account }) => account);
  const credentialRows = indexRows(
    inventory.credentials,
    ({ credential }) => credential,
  );
  const methodKey = ({ account, method }: InventoryData["methods"][number]) =>
    `${account}:${method}`;
  const methodRows = indexRows(inventory.methods, methodKey);
  const evidenceRows = indexRows(inventory.evidence, ({ id }) => id);
  const sessionRows = new Map<string, InventoryData["sessions"]>();
  for (const row of inventory.sessions) {
    const items = sessionRows.get(row.account);
    if (items === undefined) sessionRows.set(row.account, [row]);
    else items.push(row);
  }
  const emptySessions: InventoryData["sessions"] = [];

  const bundles: PopulationBundle[] = [];
  for (const expected of generatePopulation(normalized, digest)) {
    const alias = expected.account.account;
    const sessions =
      sessionRows.get(alias)?.sort(compareSessions) ?? emptySessions;
    const bundle = {
      account: requireMatch(
        accountRows.get(alias),
        expected.account,
        "accounts",
      ),
      credentials: expected.credentials.map((row) =>
        requireMatch(credentialRows.get(row.credential), row, "credentials"),
      ),
      methods: expected.methods.map((row) =>
        requireMatch(methodRows.get(methodKey(row)), row, "methods"),
      ),
      evidence: expected.evidence.map((row) =>
        requireMatch(evidenceRows.get(row.id), row, "evidence"),
      ),
      sessions: requireMatch(
        sessions,
        expected.sessions.sort(compareSessions),
        "sessions",
      ),
    };
    freezeOwned(bundle);
    bundles.push(bundle);
  }

  const handle: MaterializedPopulation = Object.freeze({
    kind: "materialized-synthetic",
    populationDigest: digest,
    accounts,
  });
  const rowsByAccount: readonly PopulationBundle[] = Object.freeze(bundles);
  materializedBundles.set(
    handle,
    Object.freeze({ [Symbol.iterator]: () => rowsByAccount.values() }),
  );
  return handle;
}

export function replayMaterializedPopulation(
  materialized: MaterializedPopulation,
  digest: string,
): Iterable<PopulationBundle> {
  const bundles = materializedBundles.get(materialized);
  if (!bundles || materialized.populationDigest !== digest)
    throw new TypeError("MATERIALIZED_POPULATION_MISMATCH");
  return bundles;
}
