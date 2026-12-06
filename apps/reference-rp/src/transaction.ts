import type { Client } from "pg";

type ControlStatement = "BEGIN" | "COMMIT" | "ROLLBACK";

export type TransactionControl = (
  statement: ControlStatement,
) => Promise<{ readonly command: string }>;

export type StorageAccess = <T>(
  action: (client: Client, control: TransactionControl) => Promise<T>,
) => Promise<T>;

export type TransactionOutcome<T> =
  | { readonly kind: "committed"; readonly value: T }
  | {
      readonly kind: "rolled-back";
      readonly failure: unknown;
      readonly retryable: boolean;
    }
  | { readonly kind: "commit-unknown" };

function sqlState(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "severity" in error &&
    error.severity === "ERROR" &&
    "code" in error &&
    typeof error.code === "string"
  )
    return error.code;
  return undefined;
}

function rolledBack(failure: unknown): TransactionOutcome<never> {
  const state = sqlState(failure);
  return {
    kind: "rolled-back",
    failure,
    retryable: state === "40001" || state === "40P01",
  };
}

export function postgresControl(client: Client): TransactionControl {
  return (statement) => client.query(statement);
}

// The caller owns a dedicated connection and closes it before any retry or reconciliation.
export async function inTransaction<T>(
  control: TransactionControl,
  write: () => Promise<T>,
): Promise<TransactionOutcome<T>> {
  let value: T;
  try {
    await control("BEGIN");
    value = await write();
  } catch (failure) {
    // No COMMIT was sent, even if the connection died before rollback.
    await control("ROLLBACK").catch(() => undefined);
    return rolledBack(failure);
  }
  try {
    const { command } = await control("COMMIT");
    if (command === "COMMIT") return { kind: "committed", value };
    if (command === "ROLLBACK") return rolledBack(undefined);
  } catch (failure) {
    // Only an explicit integrity or serialization rejection proves an abort here.
    const state = sqlState(failure);
    if (
      /^23[0-9A-Z]{3}$/u.test(state ?? "") ||
      state === "40001" ||
      state === "40P01"
    )
      return rolledBack(failure);
  }
  return { kind: "commit-unknown" };
}
