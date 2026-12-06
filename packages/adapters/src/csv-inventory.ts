import { tmpdir } from "node:os";
import { isAbsolute, relative } from "node:path";
import { csvRowPath, decodeCsvRow } from "./contracts/inventory-csv.ts";
import { validated } from "./contracts/checked.ts";
import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import {
  inventoryLineRecord,
  type InventoryTable,
  inventoryTables,
} from "./contracts/inventory-rows.ts";
import { decodeDocument } from "./contracts/read.ts";
import { readCsvRecords } from "./csv-records.ts";
import {
  type InventoryInputSink,
  inventoryErrorAt,
} from "./inventory-ingest.ts";
import { LocalFileFault, withLocalInputDirectory } from "./local-files.ts";

type CsvLimits = Readonly<
  Record<
    "maxInputBytes" | "maxStreamBytes" | "maxRecordBytes" | "maxDepth",
    number
  >
>;

function within(directory: string, path: string): boolean {
  const name = relative(directory, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith("../");
}

function manifestError(error: unknown): never {
  if (error instanceof LocalFileFault)
    throw new LocalFileFault(
      error.exitCode,
      error.code,
      `/manifest${error.path}`,
    );
  throw inventoryErrorAt(error, "/manifest");
}

export function scanCsvInventoryDirectory<T>(
  directory: string,
  limits: CsvLimits,
  signal: AbortSignal,
  consume: (load: (sink: InventoryInputSink) => Promise<void>) => Promise<T>,
  output?: string,
) {
  return withLocalInputDirectory(directory, signal, async (openEntry) => {
    if (output !== undefined && within(directory, output))
      throw new LocalFileFault(2, "output-in-input-directory");
    if (within(directory, tmpdir()))
      throw new LocalFileFault(2, "scratch-in-input-directory");
    const index = await openEntry("manifest.json", "/manifest");
    let bytes = 0n;
    function reserve(size: bigint, path: string) {
      bytes += size;
      if (bytes > BigInt(limits.maxStreamBytes))
        throw new InventoryLimitError("INPUT_TOO_LARGE", path);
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
      manifestError(error);
    }
    if (manifest.kind !== "inventory-manifest")
      throw new ContractError("INVALID_DOCUMENT", "/manifest/kind");
    const tables: {
      table: InventoryTable;
      file: Awaited<ReturnType<typeof openEntry>>;
    }[] = [];
    for (const table of inventoryTables) {
      const name = manifest.files[table];
      if (name === undefined) continue;
      const file = await openEntry(name, `/files/${table}`);
      reserve(file.size, `/files/${table}`);
      tables.push({ table, file });
    }
    return consume(async (sink) => {
      sink.header(
        {
          kind: "inventory",
          schemaVersion: manifest.schemaVersion,
          snapshot: manifest.snapshot,
        },
        "/manifest",
      );
      for (const { table, file } of tables) {
        try {
          await readCsvRecords(
            file.chunks(),
            table,
            limits.maxRecordBytes,
            signal,
            (cells, record) => {
              const path = csvRowPath(table, record);
              sink.reserveRow(path);
              let item;
              try {
                // The cell decoder already reports its specific column path.
                const row = decodeCsvRow(table, cells, record, limits.maxDepth);
                try {
                  item = validated(inventoryLineRecord, { table, row });
                } catch (error) {
                  throw inventoryErrorAt(error, path, true);
                }
              } catch (error) {
                sink.reject(inventoryErrorAt(error, ""));
                return;
              }
              sink.row(item, path);
            },
          );
        } catch (error) {
          sink.reject(inventoryErrorAt(error, ""), true);
        }
      }
    });
  });
}
