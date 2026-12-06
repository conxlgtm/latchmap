import type { z } from "zod";
import { ContractError } from "./error.ts";
import { parseInventoryText } from "./inventory.ts";
import {
  type InventoryTable,
  inventoryPointer,
  inventoryRows,
} from "./inventory-rows.ts";

export type CsvEncoding =
  "text" | "integer" | "boolean" | "json" | "key-parameter";
export type CsvColumn = {
  readonly name: string;
  readonly encoding: CsvEncoding;
  readonly blank: "reject" | "null" | "omit";
  readonly omitMarker?: "\\N";
};

function columns<T extends Record<string, z.ZodType>>(
  shape: T,
  encodings: Record<keyof T, CsvEncoding>,
): readonly CsvColumn[] {
  // This list comes from the closed schema shape, not an imported header.
  return Object.entries<z.ZodType>(shape).map(([name, field]) => {
    const optional = field.isOptional();
    const nullable = field.isNullable();
    return {
      name,
      encoding: encodings[name as keyof T & string],
      blank: nullable ? "null" : optional ? "omit" : "reject",
      ...(nullable && optional ? { omitMarker: "\\N" as const } : {}),
    };
  });
}

const { accounts, credentials, methods, evidence, sessions } =
  inventoryRows.shape;
export const csvColumns = {
  accounts: columns(accounts.element.shape, {
    rp: "text",
    account: "text",
    assurance: "text",
    coverage: "json",
    cohort: "text",
    activity: "text",
    lastActivity: "text",
    criticality: "text",
    deviceProfile: "text",
    environment: "text",
    sessionCoverage: "text",
    operationalGroup: "text",
  }),
  credentials: columns(credentials.element.shape, {
    rp: "text",
    account: "text",
    credential: "text",
    alg: "integer",
    state: "text",
    persisted: "boolean",
    usable: "text",
    lastAssertion: "text",
    evidence: "json",
    keyType: "key-parameter",
    curve: "key-parameter",
    createdAt: "text",
    assurance: "text",
    environment: "text",
    backupEligible: "boolean",
    backupState: "boolean",
    discoverable: "boolean",
    storage: "json",
    authority: "json",
  }),
  methods: columns(methods.element.shape, {
    rp: "text",
    account: "text",
    method: "text",
    kind: "text",
    status: "text",
    assurance: "text",
    independent: "text",
    evidence: "json",
    lastVerified: "text",
    expiresAt: "text",
    available: "text",
    dependencyGroup: "text",
    algorithms: "json",
    factors: "json",
  }),
  // All classes have the same columns. Only the observed class requires a subtype.
  evidence: columns(evidence.element.options[1].shape, {
    id: "text",
    claim: "text",
    subject: "text",
    source: "text",
    scope: "json",
    at: "text",
    expiresAt: "text",
    outcome: "text",
    confidence: "text",
    rationale: "text",
    artifactDigest: "text",
    class: "text",
    subtype: "text",
    account: "text",
  }),
  sessions: columns(sessions.unwrap().element.shape, {
    rp: "text",
    account: "text",
    authority: "text",
    count: "integer",
    since: "text",
    until: "text",
    incidentExposure: "text",
    evidence: "json",
  }),
} satisfies Record<InventoryTable, readonly CsvColumn[]>;

export function csvRowPath(table: InventoryTable, record: number): string {
  return `/tables/${table}/records/${record}`;
}

function integer(text: string, path: string): number {
  if (!/^-?(?:0|[1-9][0-9]*)$/u.test(text))
    throw new ContractError("INVALID_NUMBER", path);
  const value = Number(text);
  if (!Number.isSafeInteger(value))
    throw new ContractError("INVALID_NUMBER", path);
  return value;
}

function jsonCell(text: string, path: string, maxDepth: number): unknown {
  return parseInventoryText(text, {
    maxDepth,
    pointer: (parts) => `${path}${inventoryPointer(parts)}`,
    onUnsafeInteger: (parts) => {
      throw new ContractError(
        "INVALID_NUMBER",
        `${path}${inventoryPointer(parts)}`,
      );
    },
  });
}

export function decodeCsvRow(
  table: InventoryTable,
  cells: readonly string[],
  record: number,
  maxDepth: number,
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const [index, column] of csvColumns[table].entries()) {
    const path = `${csvRowPath(table, record)}/${column.name}`;
    const text = cells[index];
    if (text === undefined) throw new ContractError("INVALID_CSV", path);
    if (column.omitMarker !== undefined && text === column.omitMarker) continue;
    if (text === "") {
      if (column.blank === "reject")
        throw new ContractError("INVALID_CSV", path);
      if (column.blank === "null") row[column.name] = null;
      continue;
    }
    switch (column.encoding) {
      case "text":
        row[column.name] = text;
        break;
      case "integer":
        row[column.name] = integer(text, path);
        break;
      case "boolean":
        if (text !== "true" && text !== "false")
          throw new ContractError("INVALID_CSV", path);
        row[column.name] = text === "true";
        break;
      case "json":
        row[column.name] = jsonCell(text, path, maxDepth);
        break;
      case "key-parameter":
        row[column.name] = /^[\t\r\n ]*\{/u.test(text)
          ? jsonCell(text, path, maxDepth)
          : integer(text, path);
        break;
    }
  }
  return row;
}
