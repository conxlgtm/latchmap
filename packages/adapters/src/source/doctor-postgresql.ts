import { createHash } from "node:crypto";
import type { AuditSourceSpan } from "@latchmap/core/audit-input";
import type { DoctorObservation } from "@latchmap/core/doctor-input";

const credentials = ["passkey", "passkeys", "webauthn_credentials"];
const events = [
  "login_event",
  "login_events",
  "passkey_authentication_events",
  "webauthn_assertions",
];
const credentialChecks = [
  "credential-binding",
  "algorithm-field",
  "weak-markers",
] as const;
const eventChecks = ["event-link", "event-uv", "event-scope"] as const;
const sqlChecks = [...credentialChecks, ...eventChecks] as const;
type Check = (typeof sqlChecks)[number];

const integer = ["smallint", "integer", "bigint"];
const text = ["text", "varchar"];
const reference = [...text, "uuid", ...integer];
const timestamp = ["timestamp", "timestamptz"];
const flag = ["boolean"];

function fields(types: string[], ...names: string[]) {
  return { types, names };
}

const credential = fields(
  [...reference, "bytea"],
  "credential_ref",
  "credential_id",
  "credentialID",
);

// Alternatives for one role belong to one CREATE TABLE declaration.
const roles = {
  account: [
    fields(reference, "account_ref", "account_id", "user_id", "userId"),
  ],
  credential: [credential],
  eventCredential: [credential, fields(reference, "passkey_id")],
  algorithm: [fields(integer, "cose_alg", "algorithm_id", "cose_algorithm")],
  marker: [
    fields(integer, "counter", "sign_count"),
    fields(timestamp, "last_used_at", "updated_at"),
  ],
  time: [fields(timestamp, "occurred_at", "verified_at", "event_at")],
  outcome: [
    fields([...text, ...flag], "outcome"),
    fields(flag, "success", "verified"),
  ],
  uv: [fields(flag, "user_verified", "uv_verified", "userVerified")],
  rp: [fields(reference, "rp_ref", "rp_id")],
  environment: [fields(reference, "environment_ref", "environment_id")],
};
type Role = keyof typeof roles;

/** A column from a fully parsed declaration. Never pass names to a report. */
export interface DoctorColumn {
  readonly type: string;
  readonly signature: string;
  readonly primary?: true;
  readonly nullable: boolean | undefined;
  readonly start: number;
  readonly end: number;
}

type Table = { readonly table: string; readonly schema?: string };

function checksFor(table: string): readonly Check[] {
  if (credentials.includes(table)) return credentialChecks;
  if (events.includes(table)) return eventChecks;
  return [];
}

// The caller needs to compare definitions across files, without retaining
// identifiers or exposing them through the adapter's result.
function key(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Keep changes to one known table separate from statements with unknown scope. */
export function unresolvedTable(
  table: Table | undefined,
  reason: string,
  span: AuditSourceSpan,
  columns: readonly string[] = [],
): DoctorObservation[] {
  const ids: readonly Check[] = table ? checksFor(table.table) : sqlChecks;
  // A known optional field has fewer dependents than the table itself.
  // Keep the full gap for an unrecognized change or a link field.
  const affected = new Set<Check>();
  for (const name of columns) {
    const matches = (role: Role) =>
      roles[role].some((field) => field.names.includes(name));
    if (ids.includes("event-link") && matches("uv")) affected.add("event-uv");
    else if (
      ids.includes("event-link") &&
      (matches("rp") || matches("environment"))
    )
      affected.add("event-scope");
    else if (ids.includes("credential-binding") && matches("algorithm"))
      affected.add("algorithm-field");
    else if (ids.includes("credential-binding") && matches("marker"))
      affected.add("weak-markers");
    else {
      affected.clear();
      break;
    }
  }
  return ids
    .filter((id) => !affected.size || affected.has(id))
    .map((id) => ({ id, state: "unknown", reason, span }));
}

/** Explain an input which contains only tables outside the supported vocabulary. */
export function unsupportedTables(): DoctorObservation[] {
  return sqlChecks.map((id) => ({
    id,
    state: "not-checked",
    reason: "unsupported-table",
    span: null,
  }));
}

/** Find structural witnesses on one table. A compatible column says nothing about stored values. */
export function inspectTable(
  table: Table,
  columns: ReadonlyMap<string, DoctorColumn>,
  span: AuditSourceSpan,
  locate: (start: number, end: number) => AuditSourceSpan,
): DoctorObservation[] {
  if (!checksFor(table.table).length) return [];
  const relation = key([table.schema, table.table]);
  const definition = key(
    [...columns.keys()].sort().map((name) => {
      const column = columns.get(name);
      return [
        name,
        column?.signature,
        column?.primary,
        column?.primary || column?.nullable === false,
      ];
    }),
  );

  function check(
    id: Check,
    required: Role[],
    reason: string,
  ): DoctorObservation {
    const scope = { id, relation, definition };
    const pointAt = id === "event-link" ? "eventCredential" : required.at(-1);
    let witness = span;
    let missing: string | undefined;
    for (const role of required) {
      let found = false;
      for (const { names, types } of roles[role]) {
        for (const name of names) {
          const column = columns.get(name);
          if (!column) continue;
          const point = locate(column.start, column.end);
          if (!types.includes(column.type)) {
            return {
              ...scope,
              state: "unknown",
              reason: "unsupported-column-type",
              span: point,
            };
          }
          if (found) continue;
          if (name === "passkey_id" && id === "event-link")
            reason = "event-row-reference";
          if (role === pointAt) witness = point;
          found = true;
        }
      }
      if (!found) missing ??= role === "eventCredential" ? "credential" : role;
    }
    return missing
      ? { ...scope, state: "not-seen", reason: `missing-${missing}`, span }
      : { ...scope, state: "present", reason, span: witness };
  }
  if (credentials.includes(table.table))
    return [
      check(
        "credential-binding",
        ["account", "credential"],
        "credential-columns",
      ),
      check("algorithm-field", ["algorithm"], "algorithm-column"),
      check("weak-markers", ["marker"], "weak-marker"),
    ];
  const link: Role[] = ["account", "eventCredential", "time", "outcome"];
  return [
    check("event-link", link, "event-columns"),
    check("event-uv", [...link, "uv"], "uv-column"),
    check("event-scope", [...link, "rp", "environment"], "scope-columns"),
  ];
}
