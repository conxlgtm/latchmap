import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import type {
  InventoryHeader,
  InventoryRecord,
} from "./contracts/inventory-rows.ts";

export interface InventoryInputSink {
  header(header: InventoryHeader, path: string): void;
  reserveRow(path: string): void;
  row(record: InventoryRecord, path: string): void;
  reject(error: ContractError, unread?: boolean): void;
}

export class InventoryInputError extends ContractError {
  readonly issues: readonly ContractError[];
  readonly stopped: "error-limit" | "invalid-stream" | "invalid-rows" | null;

  constructor(
    first: ContractError,
    issues: readonly ContractError[],
    stopped: InventoryInputError["stopped"],
  ) {
    super(first.code, first.path);
    this.issues = issues;
    this.stopped = stopped;
  }
}

export function inventoryErrorAt(
  error: unknown,
  prefix: string,
  dropRow = false,
): ContractError {
  if (!(error instanceof ContractError) || error instanceof InventoryInputError)
    throw error;
  if (prefix === "" && !dropRow) return error;
  const field = dropRow
    ? error.path.replace(/^\/row(?=\/|$)/u, "")
    : error.path;
  if (error instanceof InventoryLimitError)
    return new InventoryLimitError(error.code, `${prefix}${field}`);
  return new ContractError(error.code, `${prefix}${field}`);
}

export function inventoryInputErrors(maxErrors: number) {
  const seen: ContractError[] = [];
  let invalidStream = false;

  function finish(stopped: InventoryInputError["stopped"] = null): void {
    const first = seen[0];
    if (first !== undefined)
      throw new InventoryInputError(
        first,
        seen,
        stopped === "error-limit"
          ? stopped
          : invalidStream
            ? "invalid-stream"
            : stopped,
      );
  }

  return {
    reject(this: void, error: ContractError, unread = false) {
      if (
        error instanceof InventoryLimitError ||
        error instanceof InventoryInputError
      )
        throw error;
      seen.push(error);
      invalidStream ||= unread;
      if (seen.length >= maxErrors) finish("error-limit");
    },
    finish,
  };
}
