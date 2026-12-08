import { setImmediate } from "node:timers/promises";
import { decodeInventoryLine } from "./account-model.ts";
import { defaultLimits, maxAccountChildren } from "./contracts/budgets.ts";
import { canonicalJson, inventoryRecordHash } from "./contracts/canonical.ts";
import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import {
  checkInventoryAccount,
  checkInventoryEvidence,
  checkInventoryOwner,
  checkInventoryPaths,
  checkInventorySessionTotal,
  checkInventoryUniverse,
  type InventoryIssue,
  type InventoryRelations,
} from "./contracts/inventory.ts";
import {
  type InventoryData,
  type InventoryHeader,
  inventoryPointer,
} from "./contracts/inventory-rows.ts";
import { scanCsvInventoryDirectory } from "./csv-inventory.ts";
import { type InventoryIndex, openInventoryIndex } from "./inventory-index.ts";
import {
  type InventoryInputSink,
  inventoryErrorAt,
  inventoryInputErrors,
} from "./inventory-ingest.ts";
import { forEachLocalLine, withLocalInventoryScratch } from "./local-files.ts";

export { InventoryInputError } from "./inventory-ingest.ts";

export type StreamImportLimits = Readonly<
  Record<keyof typeof defaultLimits, number>
>;

type Account = InventoryData["accounts"][number];
type Evidence = InventoryData["evidence"][number];
type Paths = Pick<InventoryData, "credentials" | "methods" | "sessions">;
type PathTable = keyof Paths;
type PathLocations = Record<PathTable, string[]>;
type Position = (index: number) => Promise<void> | undefined;
type Load = (sink: InventoryInputSink) => Promise<void>;
type LoadIndexed<T> = (load: Load) => Promise<{ value: T }>;

interface LineInventoryOptions {
  /** Consume the raw bytes before the reader reuses its buffer. */
  readonly onBytes?: (bytes: Uint8Array) => void;
  readonly onHeader?: (header: InventoryHeader) => void;
}

const maxAccountBytes = 32 * 1024 * 1024;
const duplicates = {
  accounts: ["DUPLICATE_ACCOUNT", "/account"],
  credentials: ["DUPLICATE_CREDENTIAL", "/credential"],
  methods: ["DUPLICATE_METHOD", "/method"],
  evidence: ["DUPLICATE_EVIDENCE", "/id"],
  sessions: ["DUPLICATE_SESSION", ""],
} as const;

function ownedPaths(
  index: InventoryIndex,
  account: Account,
  locations?: PathLocations,
  onEvidence?: (row: Evidence) => void,
) {
  const paths: Paths = { credentials: [], methods: [], sessions: [] };
  let children = 0;
  let bytes = 0;
  for (const entry of index.forOwner(account.rp, account.account)) {
    const { item, path } = entry;
    if (item.table === "accounts") continue;
    if (++children > maxAccountChildren)
      throw new InventoryLimitError("MAX_ACCOUNT_CHILDREN", path);
    bytes += entry.bytes;
    if (bytes > maxAccountBytes)
      throw new InventoryLimitError("INVENTORY_MEMORY_LIMIT", path);
    switch (item.table) {
      case "credentials":
        paths.credentials.push(item.row);
        break;
      case "methods":
        paths.methods.push(item.row);
        break;
      case "sessions":
        paths.sessions.push(item.row);
        break;
      case "evidence":
        onEvidence?.(item.row);
        continue;
    }
    locations?.[item.table].push(path);
  }
  return { paths, children };
}

async function verifyIndex(
  index: InventoryIndex,
  header: InventoryHeader,
  headerPath: string,
  errors: ReturnType<typeof inventoryInputErrors>,
  step: Position,
) {
  const { snapshot } = header;
  const currentEvidence = new Map<string, Evidence>();
  const remember = (row: Evidence) => currentEvidence.set(row.id, row);
  const relations: InventoryRelations = {
    snapshot,
    scopes: new Set(snapshot.scope),
    hasAccount: index.hasAccount,
    credential: index.credential,
    evidence(id) {
      return currentEvidence.get(id) ?? index.evidence(id);
    },
    adverseEvidence: index.adverseEvidence,
    ambiguousMethod: index.ambiguousMethod,
  };
  const counts = index.counts();
  checkInventoryUniverse(snapshot, counts.accounts, (code, ...field) => {
    errors.reject(
      new ContractError(code, `${headerPath}${inventoryPointer(field)}`),
    );
  });
  let position = 0;
  let accountPathCoverage: InventoryData["snapshot"]["coverage"]["accounts"] =
    "complete";
  let rowPath = "";
  const reportRow: InventoryIssue = (code, ...[, , ...parts]) => {
    errors.reject(
      new ContractError(code, `${rowPath}${inventoryPointer(parts)}`),
    );
  };
  const totalSessions = checkInventorySessionTotal(reportRow);
  for (const { item, path } of index.records()) {
    const pause = step(++position);
    if (pause !== undefined) await pause;
    rowPath = path;
    switch (item.table) {
      case "accounts": {
        checkInventoryAccount(item.row, relations, 0, reportRow);
        const { coverage } = item.row;
        if (coverage !== "inherit" && accountPathCoverage !== "partial") {
          if (
            coverage.credentials === "partial" ||
            coverage.alternatives === "partial" ||
            coverage.recovery === "partial"
          )
            accountPathCoverage = "partial";
          else if (
            coverage.credentials === "unknown" ||
            coverage.alternatives === "unknown" ||
            coverage.recovery === "unknown"
          )
            accountPathCoverage = "unknown";
        }
        break;
      }
      case "evidence":
        checkInventoryEvidence(item.row, relations, 0, reportRow);
        break;
      case "sessions":
        checkInventoryOwner(item.row, relations, item.table, 0, reportRow);
        totalSessions(item.row, 0);
        break;
      case "credentials":
      case "methods":
        checkInventoryOwner(item.row, relations, item.table, 0, reportRow);
        break;
    }
  }
  // An orphan group cannot supply authority. Finish checking independently
  // resolvable accounts, but any error still prevents publication.
  for (const { row, path: accountPath } of index.accounts()) {
    const pause = step(++position);
    if (pause !== undefined) await pause;
    const locations: PathLocations = {
      credentials: [],
      methods: [],
      sessions: [],
    };
    currentEvidence.clear();
    const owned = ownedPaths(index, row, locations, remember);
    let { children } = owned;
    const pathFor = (table: PathTable, index: number) =>
      locations[table][index] ?? accountPath;
    checkInventoryPaths(
      owned.paths,
      relations,
      (code, table, index, ...field) => {
        const path =
          (table === "credentials" ||
            table === "methods" ||
            table === "sessions") &&
          typeof index === "number"
            ? pathFor(table, index)
            : accountPath;
        errors.reject(
          new ContractError(code, `${path}${inventoryPointer(field)}`),
        );
      },
      (_rp, _account, table, index) => {
        if (++children > maxAccountChildren)
          throw new InventoryLimitError(
            "MAX_ACCOUNT_CHILDREN",
            pathFor(table, index),
          );
      },
    );
  }
  errors.finish();
  return { counts, accountPathCoverage };
}

function indexedView(
  index: InventoryIndex,
  header: InventoryHeader,
  integrity: Awaited<ReturnType<typeof verifyIndex>>,
  step: Position,
) {
  const { snapshot } = header;
  const { counts, accountPathCoverage } = integrity;
  const inherited = {
    credentials: snapshot.coverage.credentials,
    alternatives: snapshot.coverage.methods,
    recovery: snapshot.coverage.methods,
  };
  const declaredUniverse = snapshot.accountUniverse;
  const facts = {
    snapshot,
    observedAccounts: counts.accounts,
    declaredUniverse,
    unobservedAccounts:
      declaredUniverse === null ? null : declaredUniverse - counts.accounts,
  };
  function bundle(account: Account, paths: Paths) {
    return {
      account,
      ...paths,
      coverage: account.coverage === "inherit" ? inherited : account.coverage,
    };
  }
  async function* lines() {
    yield `${canonicalJson(header)}\n`;
    let position = 0;
    for (const { item } of index.records()) {
      const pause = step(++position);
      if (pause !== undefined) await pause;
      yield `${canonicalJson(item)}\n`;
    }
  }
  return {
    facts,
    counts,
    accountPathCoverage,
    lines,
    async digest() {
      const hash = inventoryRecordHash();
      for await (const line of lines()) hash.update(line);
      return hash.digest("hex");
    },
    async *accounts() {
      let position = 0;
      for (const { row } of index.accounts()) {
        const pause = step(++position);
        if (pause !== undefined) await pause;
        yield bundle(row, ownedPaths(index, row).paths);
      }
    },
    async *populationBundles() {
      let position = 0;
      for (const { row: account } of index.accounts()) {
        const pause = step(++position);
        if (pause !== undefined) await pause;
        const evidence: Evidence[] = [];
        const { paths } = ownedPaths(index, account, undefined, (row) =>
          evidence.push(row),
        );
        yield { account, ...paths, evidence };
      }
      await setImmediate();
    },
    async account(rp: string, alias: string) {
      let row: Account | undefined;
      let position = 0;
      for (const { item } of index.forOwner(rp, alias)) {
        const pause = step(++position);
        if (pause !== undefined) await pause;
        if (item.table === "accounts") {
          row = item.row;
          break;
        }
      }
      return row === undefined
        ? undefined
        : bundle(row, ownedPaths(index, row).paths);
    },
    evidenceFor(rp: string) {
      return {
        get(id: string) {
          const record = index.evidence(id);
          return record?.scope.rp === rp ? record : undefined;
        },
      };
    },
  };
}

export type IndexedInventory = ReturnType<typeof indexedView>;

function loadLineInventory(
  name: string,
  limits: StreamImportLimits,
  signal: AbortSignal,
  sink: InventoryInputSink,
  options: LineInventoryOptions,
) {
  return forEachLocalLine(
    name,
    limits,
    signal,
    (bytes, line, rawLine) => {
      options.onBytes?.(rawLine);
      const path = `/lines/${line}`;
      if (line !== 1) sink.reserveRow(path);
      let decoded: ReturnType<typeof decodeInventoryLine>;
      try {
        decoded = decodeInventoryLine(
          bytes,
          line === 1,
          limits.maxRecordBytes,
          limits.maxDepth,
        );
      } catch (error) {
        const failure = inventoryErrorAt(error, path);
        if (line === 1) throw failure;
        sink.reject(failure);
        return;
      }
      if (decoded.header !== undefined) {
        options.onHeader?.(decoded.header);
        sink.header(decoded.header, path);
      } else sink.row(decoded.item, `${path}/row`);
    },
    { ownerOnly: true },
  );
}

/** Read one normalized line inventory. The view is valid only during consume. */
export function withIndexedLocalLineInventory<T>(
  name: string,
  limits: StreamImportLimits,
  signal: AbortSignal,
  consume: (input: IndexedInventory) => Promise<T>,
  options: LineInventoryOptions = {},
): Promise<{ value: T }> {
  return withInventoryIndex(limits, signal, consume, (loadIndexed, budget) =>
    loadIndexed((sink) =>
      loadLineInventory(name, limits, budget, sink, options),
    ),
  );
}

/** The view and its cursors are valid only during consume. */
export function withIndexedLocalInventory<T>(
  name: string,
  limits: StreamImportLimits,
  signal: AbortSignal,
  consume: (input: IndexedInventory) => Promise<T>,
  output?: string,
): Promise<{ value: T } | undefined> {
  return withInventoryIndex(
    limits,
    signal,
    consume,
    async (loadIndexed, budget) => {
      const csv = await scanCsvInventoryDirectory(
        name,
        limits,
        budget,
        loadIndexed,
        output,
      );
      if (csv !== undefined) return csv;
      if (!/\.(?:ndjson|jsonl)$/iu.test(name)) return undefined;
      return loadIndexed((sink) =>
        loadLineInventory(name, limits, budget, sink, {}),
      );
    },
  );
}

async function withInventoryIndex<T, Result>(
  limits: StreamImportLimits,
  signal: AbortSignal,
  consume: (input: IndexedInventory) => Promise<T>,
  load: (loadIndexed: LoadIndexed<T>, budget: AbortSignal) => Promise<Result>,
): Promise<Result> {
  const deadline = AbortSignal.timeout(limits.maxImportMs);
  const budgetSignal = AbortSignal.any([signal, deadline]);
  const endsAt = performance.now() + limits.maxImportMs;
  function checkpoint() {
    signal.throwIfAborted();
    if (deadline.aborted || performance.now() >= endsAt)
      throw new InventoryLimitError("INVENTORY_TIME_LIMIT", "");
  }
  function step(position: number) {
    if (position % 256 !== 0) return undefined;
    checkpoint();
    return setImmediate().then(checkpoint);
  }
  const loadIndexed: LoadIndexed<T> = (loadRows) =>
    withLocalInventoryScratch(budgetSignal, async (path) => {
      checkpoint();
      using index = openInventoryIndex(
        path,
        limits.maxScratchBytes,
        checkpoint,
      );
      const errors = inventoryInputErrors(limits.maxImportErrors);
      let header: InventoryHeader | undefined;
      let headerPath = "/lines/1";
      let rows = 0;
      let accounts = 0;
      await loadRows({
        header(value, path) {
          header = value;
          headerPath = path;
        },
        reserveRow(path) {
          if (rows >= limits.maxRows)
            throw new InventoryLimitError("MAX_ROWS", path);
          if ((++rows & 255) === 0) checkpoint();
        },
        row(item, path) {
          if (item.table === "accounts" && accounts >= limits.maxAccounts)
            throw new InventoryLimitError("MAX_ACCOUNTS", path);
          if (index.insert(item, path) === "duplicate") {
            const [code, field] = duplicates[item.table];
            errors.reject(new ContractError(code, path + field));
          } else if (item.table === "accounts") accounts++;
        },
        reject: errors.reject,
      });
      if (header === undefined)
        throw new ContractError("INVALID_DOCUMENT", headerPath);
      errors.finish("invalid-rows");
      index.finishIngest();
      const integrity = await verifyIndex(
        index,
        header,
        headerPath,
        errors,
        step,
      );
      checkpoint();
      const value = await consume(indexedView(index, header, integrity, step));
      checkpoint();
      return { value };
    });
  try {
    return await load(loadIndexed, budgetSignal);
  } catch (error) {
    checkpoint();
    throw error;
  }
}
