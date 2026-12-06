import {
  decodeAccountInventory,
  inventoryLineDecoder,
} from "@latchmap/adapters/account-model";
import { decodeDocument } from "@latchmap/adapters/contracts";
import type { StreamImportLimits } from "@latchmap/adapters/indexed-inventory";
import {
  forEachLocalLine,
  LocalFileFault,
  readLocalFile,
  readLocalJsonWithPrivacy,
} from "@latchmap/adapters/local-files";
import { readDocument } from "./document-input.ts";

export type InventoryLimits = StreamImportLimits;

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

/** Read one bounded file, including the simulator's single-file override. */
export async function readInventory(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
  options?: { readonly onBytes?: (bytes: Uint8Array) => void },
) {
  const onBytes = options?.onBytes;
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
) {
  if (/\.ya?ml$/iu.test(name)) return readDocument(name, limits, signal, true);
  const { bytes, ownerOnly } = await readLocalJsonWithPrivacy(
    name,
    {
      documentBytes: limits.maxInputBytes,
      inventoryBytes: limits.maxInventoryBytes,
      resultBytes: limits.maxOutputBytes,
    },
    signal,
  );
  signal.throwIfAborted();
  const document = decodeDocument(bytes, {
    maxBytes: limits.maxInputBytes,
    maxDepth: limits.maxDepth,
    maxInventoryBytes: limits.maxInventoryBytes,
    maxResultBytes: limits.maxOutputBytes,
    maxRows: limits.maxRows,
    maxAccounts: limits.maxAccounts,
    beforeInventory() {
      if (!ownerOnly) throw new LocalFileFault(2, "non-private-input");
    },
    beforeResult() {
      if (!ownerOnly) throw new LocalFileFault(2, "non-private-input");
    },
  });
  if (document.kind === "provider-totals" && !ownerOnly)
    throw new LocalFileFault(2, "non-private-input");
  return document;
}
