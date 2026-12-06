import { accountActivities } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { inventoryManifest } from "./documents.ts";
import {
  algId,
  alias,
  count,
  coverage,
  inventoryEvidence,
  schemaVersion,
  utc,
} from "./wire.ts";

const owner = { rp: alias, account: alias };
const yesNoUnknown = z.enum(["yes", "no", "unknown"]);
const keyParameter = z.union([
  algId,
  z.null(),
  z.strictObject({ state: z.literal("not-applicable") }),
]);

function distinct<T extends typeof alias | typeof algId>(item: T) {
  return z
    .array(item)
    .refine((ids) => new Set(ids).size === ids.length, "DUPLICATE_REFERENCE")
    .meta({ uniqueItems: true });
}
const references = distinct(alias).overwrite((ids) => ids.sort());
const algorithms = distinct(algId).overwrite((ids) =>
  ids.sort((a, b) => a - b),
);

const account = z.strictObject({
  ...owner,
  assurance: alias,
  coverage: z.union([
    z.literal("inherit"),
    z.strictObject({
      credentials: coverage,
      alternatives: coverage,
      recovery: coverage,
    }),
  ]),
  cohort: alias.nullish(),
  activity: z.enum(accountActivities).optional(),
  lastActivity: utc.nullish(),
  criticality: alias.nullish(),
  deviceProfile: alias.nullish(),
  environment: alias.nullish(),
  sessionCoverage: z.literal("complete").optional(),
  operationalGroup: alias.nullish(),
});

const authority = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("credential"),
    ...owner,
    credential: alias,
    at: utc,
  }),
  z.strictObject({ kind: z.literal("independent"), evidence: alias, at: utc }),
  z.strictObject({ kind: z.literal("unknown") }),
]);

const credential = z.strictObject({
  ...owner,
  credential: alias,
  alg: algId.nullable(),
  state: z.enum([
    "active",
    "pendingProof",
    "retired",
    "revoked",
    "quarantined",
  ]),
  persisted: z.boolean().nullable(),
  usable: yesNoUnknown,
  lastAssertion: utc.nullable(),
  evidence: references,
  keyType: keyParameter.optional(),
  curve: keyParameter.optional(),
  createdAt: utc.nullish(),
  assurance: alias.nullish(),
  environment: alias.nullish(),
  backupEligible: z.boolean().nullish(),
  backupState: z.boolean().nullish(),
  discoverable: z.boolean().nullish(),
  storage: z
    .strictObject({
      lastUsedAt: utc.nullable(),
      algorithm: z.enum(["mapped", "unrecognized-algorithm", "unreadable-key"]),
    })
    .optional(),
  authority: authority.nullish(),
});

const method = z.strictObject({
  ...owner,
  method: alias,
  kind: z.enum(["direct", "recovery"]),
  status: z.enum(["approved", "unavailable", "revoked", "unknown"]),
  assurance: alias.nullable(),
  independent: yesNoUnknown,
  evidence: references,
  lastVerified: utc.nullish(),
  expiresAt: utc.nullish(),
  available: yesNoUnknown.nullish(),
  dependencyGroup: alias.nullish(),
  algorithms: algorithms.nullish(),
  factors: references.nullish(),
});

const session = z.strictObject({
  ...owner,
  authority: alias.nullable(),
  count,
  since: utc.nullable(),
  until: utc.nullable(),
  incidentExposure: z.enum(["known-exposed", "known-clear", "unknown"]),
  evidence: references,
});

export const inventoryLineHeader = z.strictObject({
  kind: z.literal("inventory"),
  schemaVersion,
  snapshot: inventoryManifest.shape.snapshot,
});

export const inventoryTables = [
  "accounts",
  "credentials",
  "methods",
  "evidence",
  "sessions",
] as const;

export type InventoryTable = (typeof inventoryTables)[number];

export function isInventoryTable(field: unknown): field is InventoryTable {
  return inventoryTables.some((table) => table === field);
}

function lineRecord<T extends InventoryTable, Row extends z.ZodType>(
  table: T,
  row: Row,
) {
  return z.strictObject({ table: z.literal(table), row });
}

export const inventoryLineRecord = z.discriminatedUnion("table", [
  lineRecord("accounts", account),
  lineRecord("credentials", credential),
  lineRecord("methods", method),
  lineRecord("evidence", inventoryEvidence),
  lineRecord("sessions", session),
]);

export const inventoryRows = inventoryLineHeader.extend({
  accounts: z.array(account),
  credentials: z.array(credential),
  methods: z.array(method),
  evidence: z
    .array(inventoryEvidence)
    .describe("Evidence IDs are unique within the snapshot."),
  sessions: z.array(session).default([]),
});

export type InventoryData = z.output<typeof inventoryRows>;
export type InventoryHeader = z.output<typeof inventoryLineHeader>;
export type InventoryRecord = z.output<typeof inventoryLineRecord>;

export function emptyInventory(header: InventoryHeader): InventoryData {
  return {
    ...header,
    accounts: [],
    credentials: [],
    methods: [],
    evidence: [],
    sessions: [],
  };
}

// Lexical errors precede shape validation. Never include unknown member names.
const wireFields = new Set(
  (
    "kind schemaVersion snapshot asOf scope sourceClass accountUniverse coverage " +
    "accounts credentials methods evidence sessions mappingRevision aliasNamespace " +
    "table row rp account assurance alternatives recovery cohort activity " +
    "lastActivity criticality deviceProfile environment sessionCoverage " +
    "operationalGroup credential alg state persisted usable lastAssertion " +
    "keyType curve createdAt backupEligible backupState discoverable storage " +
    "lastUsedAt algorithm authority method status independent lastVerified " +
    "expiresAt available dependencyGroup algorithms factors count since until " +
    "incidentExposure id claim subject source at outcome confidence rationale " +
    "artifactDigest class subtype"
  ).split(" "),
);

export function inventoryPointer(path: readonly (string | number)[]): string {
  let pointer = "";
  for (const part of path) {
    if (typeof part === "string" && !wireFields.has(part)) break;
    pointer += `/${part}`;
  }
  return pointer;
}
