import { takeAccountBundles } from "@latchmap/core/inventory-model";
import { defaultLimits } from "./contracts/budgets.ts";
import { documentKind, validated } from "./contracts/checked.ts";
import { ContractError } from "./contracts/error.ts";
import { inventory } from "./contracts/inventory.ts";
import { parseStrictJson } from "./contracts/json.ts";

export type { InventoryData } from "./contracts/inventory.ts";

// Only known field names and row positions may reach an error message.
function integerPointer(path: readonly (string | number)[]): string {
  const [table, index, field, nested] = path;
  if (table === "snapshot" && index === "accountUniverse" && path.length === 2)
    return "/snapshot/accountUniverse";
  if (typeof index !== "number") return "";
  if (path.length === 3) {
    if (
      table === "credentials" &&
      (field === "alg" || field === "keyType" || field === "curve")
    )
      return `/credentials/${index}/${field}`;
    if (table === "sessions" && field === "count")
      return `/sessions/${index}/count`;
  }
  if (path.length === 4) {
    if (table === "evidence" && field === "scope" && nested === "alg")
      return `/evidence/${index}/scope/alg`;
    if (
      table === "methods" &&
      field === "algorithms" &&
      typeof nested === "number"
    )
      return `/methods/${index}/algorithms/${nested}`;
  }
  return "";
}

// The single-document format has a larger budget than configuration documents.
type InventoryReadLimits = { maxBytes?: number; maxDepth?: number };

export function decodeAccountInventory(
  bytes: Uint8Array,
  limits?: InventoryReadLimits,
) {
  let badCount: string | undefined;
  const value = parseStrictJson(
    bytes,
    {
      ...limits,
      onUnsafeInteger(path) {
        badCount ??= integerPointer(path);
      },
    },
    defaultLimits.maxInventoryBytes,
  );
  if (documentKind(value) !== "inventory")
    throw new ContractError("INVALID_DOCUMENT", "/kind");
  if (badCount !== undefined)
    throw new ContractError("INVALID_NUMBER", badCount);
  return validated(inventory, value);
}

export function loadAccountModel(
  bytes: Uint8Array,
  limits?: InventoryReadLimits,
) {
  return takeAccountBundles(decodeAccountInventory(bytes, limits));
}
