import { takeAccountBundles } from "@latchmap/core/inventory-model";
import {
  defaultLimits,
  type InventoryCountLimits,
  inventoryLineMemoryLimits,
} from "./contracts/budgets.ts";
import { documentKind, validated } from "./contracts/checked.ts";
import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import {
  addInventoryChild,
  checkedInventoryCounts,
  checkInventory,
  decodeInventoryText,
  parseInventoryText,
  rejectInventoryIssue,
} from "./contracts/inventory.ts";
import {
  type InventoryData,
  type InventoryTable,
  inventoryLineHeader,
  inventoryLineRecord,
  inventoryPointer,
  isInventoryTable,
} from "./contracts/inventory-rows.ts";
import { jsonLimit, peekJsonHeader, readJsonText } from "./contracts/json.ts";

export { inventoryLineMemoryLimits } from "./contracts/budgets.ts";
export { InventoryLimitError } from "./contracts/error.ts";
export type { InventoryData } from "./contracts/inventory-rows.ts";

type InventoryReadLimits = InventoryCountLimits & {
  maxBytes?: number;
  maxDepth?: number;
};

export function decodeAccountInventory(
  bytes: Uint8Array,
  limits?: InventoryReadLimits,
): InventoryData {
  const cap = jsonLimit(limits?.maxBytes, defaultLimits.maxInventoryBytes);
  if (bytes.byteLength > cap)
    throw new InventoryLimitError("INPUT_TOO_LARGE", "");
  const text = readJsonText(bytes, cap);
  return decodeInventoryText(text, peekJsonHeader(text).schemaVersion, limits);
}

type InventoryLineLimits = InventoryCountLimits & {
  maxDepth?: number;
  maxRecordBytes?: number;
};

export function inventoryLineDecoder(limits?: InventoryLineLimits) {
  const maxRecordBytes = jsonLimit(
    limits?.maxRecordBytes,
    defaultLimits.maxRecordBytes,
  );
  const maxDepth = jsonLimit(limits?.maxDepth, defaultLimits.maxDepth);
  const { maxRows, maxAccounts } = checkedInventoryCounts(limits);
  const lines: Record<InventoryTable, number[]> = {
    accounts: [],
    credentials: [],
    methods: [],
    evidence: [],
    sessions: [],
  };
  const children = new Map<string, number>();
  let next = 1;
  let payloadBytes = 0;
  let inventory: InventoryData | undefined;
  let failure: { error: unknown } | undefined;
  let finished = false;

  return {
    push(bytes: Uint8Array, line: number): void {
      if (failure !== undefined) throw failure.error;
      if (finished)
        throw new ContractError("INVALID_DOCUMENT", `/lines/${next}`);
      try {
        if (line !== next) throw new ContractError("INVALID_DOCUMENT", "");
        if (bytes.byteLength > maxRecordBytes)
          throw new InventoryLimitError("INPUT_TOO_LARGE", "");
        const rows = next - 2;
        if (rows >= maxRows) throw new InventoryLimitError("MAX_ROWS", "");
        if (
          rows >= inventoryLineMemoryLimits.maxRows ||
          bytes.byteLength >
            inventoryLineMemoryLimits.maxPayloadBytes - payloadBytes
        )
          throw new InventoryLimitError("INVENTORY_MEMORY_LIMIT", "");
        if (bytes.includes(10) || bytes.includes(13))
          throw new ContractError("INVALID_JSON", "");
        let badNumber: string | undefined;
        const raw = parseInventoryText(readJsonText(bytes, maxRecordBytes), {
          maxDepth,
          pointer: inventoryPointer,
          onUnsafeInteger(path) {
            badNumber ??= inventoryPointer(path);
          },
        });
        if (inventory === undefined) {
          if (documentKind(raw) !== "inventory")
            throw new ContractError("INVALID_DOCUMENT", "/kind");
        }
        if (badNumber !== undefined)
          throw new ContractError("INVALID_NUMBER", badNumber);
        if (inventory === undefined) {
          inventory = {
            ...validated(inventoryLineHeader, raw),
            accounts: [],
            credentials: [],
            methods: [],
            evidence: [],
            sessions: [],
          };
        } else {
          const item = validated(inventoryLineRecord, raw);
          if (item.table === "evidence") {
            const { account, scope } = item.row;
            if (
              account !== undefined &&
              typeof scope.rp === "string" &&
              !addInventoryChild(children, scope.rp, account)
            )
              throw new InventoryLimitError("MAX_ACCOUNT_CHILDREN", "/row");
          } else if (
            item.table !== "accounts" &&
            !addInventoryChild(children, item.row.rp, item.row.account)
          )
            throw new InventoryLimitError("MAX_ACCOUNT_CHILDREN", "/row");
          switch (item.table) {
            case "accounts":
              if (inventory.accounts.length >= maxAccounts)
                throw new InventoryLimitError("MAX_ACCOUNTS", "/row");
              inventory.accounts.push(item.row);
              break;
            case "credentials":
              inventory.credentials.push(item.row);
              break;
            case "methods":
              inventory.methods.push(item.row);
              break;
            case "evidence":
              inventory.evidence.push(item.row);
              break;
            case "sessions":
              inventory.sessions.push(item.row);
              break;
          }
          lines[item.table].push(line);
        }
        payloadBytes += bytes.byteLength;
        next++;
      } catch (error) {
        if (error instanceof ContractError) {
          const path = `/lines/${next}${error.path}`;
          failure = {
            error:
              error instanceof InventoryLimitError
                ? new InventoryLimitError(error.code, path)
                : new ContractError(error.code, path),
          };
        } else failure = { error };
        throw failure.error;
      }
    },

    finish(): InventoryData {
      if (failure !== undefined) throw failure.error;
      if (inventory === undefined)
        throw new ContractError("INVALID_DOCUMENT", "/lines/1");
      if (!finished) {
        try {
          checkInventory(
            inventory,
            (code, ...path) => {
              const [table, index, ...field] = path;
              const line =
                isInventoryTable(table) && typeof index === "number"
                  ? lines[table][index]
                  : undefined;
              rejectInventoryIssue(
                code,
                line === undefined
                  ? `/lines/1${inventoryPointer(path)}`
                  : `/lines/${line}/row${inventoryPointer(field)}`,
              );
            },
            children,
          );
        } catch (error) {
          failure = { error };
          throw error;
        }
        finished = true;
      }
      return inventory;
    },
  };
}

export function loadAccountModel(
  bytes: Uint8Array,
  limits?: InventoryReadLimits,
) {
  return takeAccountBundles(decodeAccountInventory(bytes, limits));
}
