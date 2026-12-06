import {
  decodeAccountInventory,
  inventoryLineDecoder,
} from "@latchmap/adapters/account-model";
import { decodeDocument } from "@latchmap/adapters/contracts";
import { readCsvInventoryDirectory } from "@latchmap/adapters/csv-inventory";
import {
  forEachLocalLine,
  LocalFileFault,
  readLocalFile,
  readLocalJsonWithPrivacy,
} from "@latchmap/adapters/local-files";
import { readDocument } from "./document-input.ts";

export interface InventoryLimits {
  readonly maxInputBytes: number;
  readonly maxInventoryBytes: number;
  readonly maxDepth: number;
  readonly maxRecordBytes: number;
  readonly maxStreamBytes: number;
  readonly maxRows: number;
  readonly maxAccounts: number;
}

function isLineInventory(name: string): boolean {
  return /\.(?:ndjson|jsonl)$/iu.test(name);
}

async function readInventoryLines(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
  onBytes?: (bytes: Uint8Array) => void,
) {
  const decoder = inventoryLineDecoder(limits);
  await forEachLocalLine(
    name,
    limits,
    signal,
    (bytes, line, rawLine) => {
      onBytes?.(rawLine);
      decoder.push(bytes, line);
    },
    { ownerOnly: true },
  );
  signal.throwIfAborted();
  return decoder.finish();
}

export async function readInventory(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
  options?: {
    readonly output?: string | undefined;
    readonly onBytes?: (bytes: Uint8Array) => void;
  },
) {
  const onBytes = options?.onBytes;
  // The simulator's raw-file receipt takes exactly one input stream. Normalize
  // an equivalent synthetic CSV bundle before supplying it as an override.
  if (onBytes === undefined) {
    const csv = await readCsvInventoryDirectory(
      name,
      limits,
      signal,
      options?.output,
    );
    if (csv !== undefined) return csv;
  }
  if (isLineInventory(name))
    return readInventoryLines(name, limits, signal, onBytes);
  const bytes = await readLocalFile(name, limits.maxInventoryBytes, signal, {
    ownerOnly: true,
  });
  signal.throwIfAborted();
  onBytes?.(bytes);
  return decodeAccountInventory(bytes, {
    maxBytes: limits.maxInventoryBytes,
    maxDepth: limits.maxDepth,
    maxRows: limits.maxRows,
    maxAccounts: limits.maxAccounts,
  });
}

export async function readValidationInput(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
  output?: string,
) {
  const csv = await readCsvInventoryDirectory(name, limits, signal, output);
  if (csv !== undefined) return csv;
  if (isLineInventory(name)) return readInventoryLines(name, limits, signal);
  if (/\.ya?ml$/iu.test(name)) return readDocument(name, limits, signal, true);
  const { bytes, ownerOnly } = await readLocalJsonWithPrivacy(
    name,
    {
      documentBytes: limits.maxInputBytes,
      inventoryBytes: limits.maxInventoryBytes,
    },
    signal,
  );
  signal.throwIfAborted();
  return decodeDocument(bytes, {
    maxBytes: limits.maxInputBytes,
    maxDepth: limits.maxDepth,
    maxInventoryBytes: limits.maxInventoryBytes,
    maxRows: limits.maxRows,
    maxAccounts: limits.maxAccounts,
    beforeInventory() {
      if (!ownerOnly) throw new LocalFileFault(2, "non-private-input");
    },
  });
}
