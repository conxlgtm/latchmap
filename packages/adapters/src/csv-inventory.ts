import { isAbsolute, relative } from "node:path";
import {
  checkedInventoryCounts,
  checkInventory,
  appendInventoryRecord,
  rejectInventoryIssue,
} from "./contracts/inventory.ts";
import { csvRowPath, decodeCsvRow } from "./contracts/inventory-csv.ts";
import { inventoryLineMemoryLimits } from "./contracts/budgets.ts";
import { validated } from "./contracts/checked.ts";
import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import {
  emptyInventory,
  inventoryLineRecord,
  inventoryPointer,
  inventoryTables,
  isInventoryTable,
} from "./contracts/inventory-rows.ts";
import { decodeDocument } from "./contracts/read.ts";
import { readCsvRecords } from "./csv-records.ts";
import { LocalFileFault, withLocalInputDirectory } from "./local-files.ts";

type CsvLimits = Readonly<
  Record<
    | "maxInputBytes"
    | "maxStreamBytes"
    | "maxRecordBytes"
    | "maxDepth"
    | "maxAccounts"
    | "maxRows",
    number
  >
>;

function within(directory: string, path: string): boolean {
  const name = relative(directory, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith("../");
}

function atInput(error: unknown, prefix: string, stripRow = false): never {
  if (error instanceof LocalFileFault)
    throw new LocalFileFault(
      error.exitCode,
      error.code,
      `${prefix}${error.path}`,
    );
  if (error instanceof ContractError) {
    const path = `${prefix}${stripRow ? error.path.replace(/^\/row(?=\/|$)/u, "") : error.path}`;
    if (error instanceof InventoryLimitError)
      throw new InventoryLimitError(error.code, path);
    throw new ContractError(error.code, path);
  }
  throw error;
}

export function readCsvInventoryDirectory(
  directory: string,
  limits: CsvLimits,
  signal: AbortSignal,
  output?: string,
) {
  return withLocalInputDirectory(directory, signal, async (openEntry) => {
    if (output !== undefined && within(directory, output))
      throw new LocalFileFault(2, "output-in-input-directory");
    const index = await openEntry("manifest.json", "/manifest");
    let bytes = 0n;
    function reserve(size: bigint, path: string) {
      bytes += size;
      if (bytes > BigInt(limits.maxStreamBytes))
        throw new InventoryLimitError("INPUT_TOO_LARGE", path);
      if (bytes > BigInt(inventoryLineMemoryLimits.maxPayloadBytes))
        throw new InventoryLimitError("INVENTORY_MEMORY_LIMIT", path);
    }
    reserve(index.size, "/manifest");
    let manifest: ReturnType<typeof decodeDocument>;
    try {
      manifest = decodeDocument(await index.read(limits.maxInputBytes), {
        maxBytes: limits.maxInputBytes,
        maxInventoryBytes: limits.maxInputBytes,
        maxDepth: limits.maxDepth,
      });
    } catch (error) {
      atInput(error, "/manifest");
    }
    if (manifest.kind !== "inventory-manifest")
      throw new ContractError("INVALID_DOCUMENT", "/manifest/kind");
    const tables = [];
    for (const table of inventoryTables) {
      const name = manifest.files[table];
      if (name === undefined) continue;
      const file = await openEntry(name, `/files/${table}`);
      reserve(file.size, `/files/${table}`);
      tables.push({ table, file });
    }
    const inventory = emptyInventory({
      kind: "inventory",
      schemaVersion: manifest.schemaVersion,
      snapshot: manifest.snapshot,
    });
    const { maxRows, maxAccounts } = checkedInventoryCounts(limits);
    const children = new Map<string, number>();
    let rows = 0;
    for (const { table, file } of tables) {
      await readCsvRecords(
        file.chunks(),
        table,
        limits.maxRecordBytes,
        signal,
        (cells, record) => {
          const path = csvRowPath(table, record);
          if (rows >= maxRows) throw new InventoryLimitError("MAX_ROWS", path);
          if (rows >= inventoryLineMemoryLimits.maxRows)
            throw new InventoryLimitError("INVENTORY_MEMORY_LIMIT", path);
          const row = decodeCsvRow(table, cells, record, limits.maxDepth);
          try {
            const item = validated(inventoryLineRecord, { table, row });
            appendInventoryRecord(inventory, item, children, maxAccounts);
          } catch (error) {
            atInput(error, path, true);
          }
          rows++;
        },
      );
    }
    checkInventory(
      inventory,
      (code, ...path) => {
        const [table, index, ...field] = path;
        rejectInventoryIssue(
          code,
          isInventoryTable(table) && typeof index === "number"
            ? `${csvRowPath(table, index + 2)}${inventoryPointer(field)}`
            : `/manifest${inventoryPointer(path)}`,
        );
      },
      children,
    );
    return inventory;
  });
}
