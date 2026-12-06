import { isDeepStrictEqual } from "node:util";
import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import {
  payloadDigest,
  validatePopulationDefinition,
} from "@latchmap/adapters/contracts";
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

export function materializePopulation(
  definition: PopulationDefinition,
  digest: string,
  bytes: Uint8Array,
): MaterializedPopulation {
  const normalized = validatePopulationDefinition(definition);
  const size = populationSize(normalized);
  const { accounts, rows } = size;
  if (rows > maxMaterializedRows)
    throw new RangeError("POPULATION_MATERIALIZATION_LIMIT");
  if (digest !== payloadDigest("population", normalized))
    throw new TypeError("POPULATION_DIGEST_MISMATCH");

  const inventory = decodeAccountInventory(bytes);
  requireMatch(inventory.snapshot, populationSnapshot(normalized), "snapshot");
  const tables = [
    "accounts",
    "credentials",
    "methods",
    "evidence",
    "sessions",
  ] as const;
  const offsets = {
    accounts: 0,
    credentials: 0,
    methods: 0,
    evidence: 0,
    sessions: 0,
  };
  for (const table of tables)
    requireMatch(inventory[table].length, size[table], table);
  function take<T>(table: (typeof tables)[number], row: T): T {
    return requireMatch(inventory[table][offsets[table]++], row, table);
  }

  const bundles: PopulationBundle[] = [];
  for (const expected of generatePopulation(normalized, digest)) {
    const bundle = {
      account: take("accounts", expected.account),
      credentials: expected.credentials.map((row) => take("credentials", row)),
      methods: expected.methods.map((row) => take("methods", row)),
      evidence: expected.evidence.map((row) => take("evidence", row)),
      sessions: expected.sessions.map((row) => take("sessions", row)),
      sessionsKnown: expected.sessionsKnown,
      operationalGroup: expected.operationalGroup,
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
