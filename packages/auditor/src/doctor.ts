import {
  doctorIds,
  followUpIds,
  type doctorProviderIds,
  type DoctorId,
  type DoctorObservation,
  type DoctorProfile,
  type DoctorRequirement,
  type DoctorState,
} from "@latchmap/core/doctor-input";
import type { DoctorSettings } from "@latchmap/core/doctor-settings";
import { providerChecks } from "./doctor-provider.ts";

interface Location {
  readonly alias: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

interface Check {
  readonly state: DoctorState;
  readonly title: string;
  readonly reason: string;
  readonly action: string;
  readonly locations: readonly Location[];
}

export interface DoctorCheck extends Check {
  readonly id: DoctorId;
  readonly basis: "source";
}

export interface DoctorProviderCheck extends Check {
  readonly id: (typeof doctorProviderIds)[number];
  readonly basis: "declaration";
}

export interface DoctorResult {
  readonly kind: "doctor-result";
  readonly schemaVersion: "1.0";
  readonly mode: "selected" | "example";
  readonly example: "before" | "after" | null;
  readonly profile: DoctorProfile;
  readonly runtime: "unverified";
  readonly checks: readonly DoctorCheck[];
  readonly providerChecks: readonly DoctorProviderCheck[];
  readonly followUp: readonly {
    id: (typeof followUpIds)[number];
    action: string;
  }[];
  readonly gate: {
    status: "passed" | "failed" | "not-requested";
    required: readonly DoctorRequirement[];
    unmet: readonly DoctorRequirement[];
  };
}

type Observed = DoctorObservation & { alias: string };
interface Input {
  readonly observations: readonly Observed[];
  readonly settings: DoctorSettings | undefined;
  readonly example: DoctorResult["example"];
  readonly profile: DoctorProfile;
  readonly required: readonly DoctorRequirement[];
  readonly hasServer: boolean;
  readonly hasSchema: boolean;
}

const guidance: Record<DoctorId, [string, string]> = {
  "server-passkey": [
    "Server passkey code",
    "Select the server module that configures the plugin or verifies the assertion.",
  ],
  "auth-hook": [
    "Authentication verification hook",
    "Check authentication.afterVerification separately from registration and session creation.",
  ],
  "credential-use": [
    "Credential ID read from result",
    "Test whether the verified credential maps to the right internal alias. Keep raw IDs out of logs.",
  ],
  "uv-use": [
    "User verification result read",
    "Test verified, unverified and missing values separately. A policy setting cannot supply the result.",
  ],
  "credential-binding": [
    "Account and credential fields",
    "Check that each credential maps to exactly one owner in the intended scope.",
  ],
  "algorithm-field": [
    "Stored algorithm field",
    "Confirm where the algorithm and relevant key parameters come from. Leave omissions unknown.",
  ],
  "event-link": [
    "Credential reference on the login event",
    "Test whether a completed sign-in can reference the exact credential with an approved internal alias.",
  ],
  "event-uv": [
    "User verification field on the event",
    "Check user_verified on the same event. Keep false distinct from an unknown result.",
  ],
  "event-scope": [
    "RP and environment fields on the event",
    "Check rp_ref and environment_ref on the linked event before joining records.",
  ],
  "weak-markers": [
    "Counter or use marker",
    "A counter or date alone cannot identify which passkey was used for a particular sign-in.",
  ],
};
const followUpActions = {
  "event-integrity":
    "Try P and Q on one synthetic account and a second account. Compare success, failure, rollback and retry in the same RP and environment.",
  retention:
    "Check the first recording date and what survives the planning window. New fields cannot recover earlier history.",
  roster:
    "Reconcile the scoped roster, including dormant accounts and accounts without passkeys.",
  "alternative-sign-in":
    "Check whether an independent, available sign-in method meets the account policy.",
  recovery:
    "Test recovery availability, independence, assurance, freshness and completion separately.",
};
const advice: Record<string, string> = {
  "missing-credential":
    "Check for an internal credential reference on the same login event as the account, time and outcome. Test that a completed sign-in saves it.",
  "missing-account":
    "Check for an account reference on the same login event as the credential, time and outcome.",
  "missing-time":
    "Check for a timestamp on the same login event as the credential, account and outcome.",
  "missing-outcome":
    "Check for the sign-in outcome on the same login event as the credential, account and time.",
  "missing-rp":
    "Check for a relying party reference on the same login event as the credential and environment.",
  "missing-environment":
    "Check for an environment reference on the same login event as the credential and relying party.",
  "unsupported-server":
    "Review the handler manually or select a direct call to verifyAuthenticationResponse through a named import from SimpleWebAuthn.",
  "client-only":
    "Browser code cannot show server verification. Select the server handler that verifies the assertion.",
  "registration-hook-only":
    "Registration and authentication have separate hooks. Check authentication.afterVerification on the server.",
  "registration-only":
    "Registration creates a credential. Select the authentication handler for later sign-ins.",
  "import-only":
    "Select the module that calls the imported verifier or configures the plugin.",
  "parse-error":
    "Select a complete, parseable source copy. Resolve the syntax gap before relying on this check.",
  "no-event-table":
    "A registration cannot identify a later sign-in. Add the login_event declaration with the account, credential, time and outcome.",
  "no-sql-source":
    "Select schema-only SQL with the login event and credential declarations. Do not include data rows.",
  "no-server-plugin":
    "This Better Auth configuration has no passkey plugin. Check the server module that handles passkey sign-in.",
  "no-server-source":
    "Select a sanitized copy of the server verification module to inspect the fields it reads.",
  "no-supported-table":
    "Select a CREATE TABLE declaration for login_event or passkey. Check other names manually.",
  "dynamic-hook":
    "Review spreads, computed options and indirect callbacks. Select an inline authentication.afterVerification function.",
  "unresolved-result":
    "Look for a local const bound to the awaited verifier result and check verified before using its fields.",
  "indirect-reference":
    "Trace the value manually. Only direct reads from the bound result are recognized.",
  "modified-result":
    "Check where this result or its fields are reassigned before relying on a read.",
  "unsupported-ddl":
    "Select one plain CREATE TABLE statement per relation. Check conditional or generated definitions manually.",
  "dynamic-configuration":
    "Select a literal plugin configuration. Review spreads and computed options by hand.",
  "direct-verifier":
    "A direct SimpleWebAuthn call has no Better Auth hook. Check verified and the final session outcome separately.",
  "unsupported-table":
    "Select a supported table such as login_event or passkey. Check custom names manually.",
  "unsupported-column-type":
    "Check the declared column type against the supported SQL types before using it.",
  "uncertain-order":
    "Select one final schema definition. File order does not establish which changes took effect.",
  "mixed-subjects":
    "Select one service or relation at a time. The selected definitions give different answers.",
  "incompatible-definitions":
    "Resolve the competing definitions of this table and select one authoritative schema.",
  "event-row-reference":
    "Verify that passkey_id joins the intended credential row. It is a row reference, not a WebAuthn identifier.",
};
function actionFor(
  id: DoctorId,
  state: DoctorState,
  reason: string,
  profile: DoctorProfile,
) {
  if (reason === "missing-account" && id === "credential-binding")
    return "Check the owner reference on the credential table, such as user_id or account_ref.";
  if (
    id === "server-passkey" &&
    state === "present" &&
    reason === "better-auth-plugin"
  )
    return "Trace the verified result through session creation and commit. Test a failed session and a successful retry.";
  if (reason === "missing-credential" && id === "credential-binding")
    return "Check for a credential_id or credential_ref on the same table as its owner.";
  if (
    reason === "multiple-subjects" &&
    state === "not-seen" &&
    id.startsWith("event-")
  )
    return "Check each login table separately. The required fields must belong to the same event.";
  if (advice[reason]) return advice[reason];
  if (state === "unknown")
    return "Review this unsupported form manually or select a simpler, unambiguous declaration.";
  if (reason === "no-authentication-hook" && id !== "auth-hook")
    return "Select a verification callback to check which fields it reads.";
  if (profile === "better-auth" && id === "auth-hook")
    return "Check authentication.afterVerification in the server plugin. Test session failure after this callback separately.";
  if (profile === "better-auth" && id === "server-passkey")
    return "Select the module with betterAuth({ plugins: [passkey()] }). Confirm the server version separately.";
  if (reason === "simplewebauthn-call")
    return "Test both values of verified. A verifier call alone cannot show a successful sign-in.";
  return guidance[id][1];
}

// A failed prerequisite says nothing about whether the dependent columns exist.
function titleFor(id: DoctorId, reason: string) {
  if (reason === "missing-credential") {
    if (id === "event-uv") return "User verification linked to a credential";
    if (id === "event-scope")
      return "RP and environment linked to a credential";
  }
  if (
    [
      "missing-account",
      "missing-time",
      "missing-outcome",
      "multiple-subjects",
    ].includes(reason)
  ) {
    if (id === "event-link") return "Credential on a complete login event";
    if (id === "event-uv") return "User verification on a complete event";
    if (id === "event-scope") return "RP and environment on a complete event";
  }
  return guidance[id][0];
}

function summarize(
  rows: readonly Observed[],
  fallback: string,
): [DoctorState, string] {
  const definitions = new Map<string, string>();
  for (const { relation, definition, state, reason } of rows) {
    if (state === "conflict") return ["conflict", reason];
    if (relation === undefined || definition === undefined) continue;
    const prior = definitions.get(relation);
    if (prior !== undefined && prior !== definition)
      return ["conflict", "incompatible-definitions"];
    definitions.set(relation, definition);
  }
  const unknown = rows.find((row) => row.state === "unknown");
  if (unknown) return ["unknown", unknown.reason];
  const first = rows[0];
  if (!first) return ["not-checked", fallback];
  if (rows.some((row) => row.state !== first.state))
    return ["unknown", "mixed-subjects"];
  if (rows.some((row) => row.reason !== first.reason))
    return [first.state, "multiple-subjects"];
  return [first.state, first.reason];
}

function structural(input: Input, id: DoctorId): DoctorCheck {
  const selected = input.observations.filter((row) => row.id === id);
  // Missing members on real subjects count. Irrelevant files do not vote.
  const rows = selected.filter(
    (r) => r.state !== "not-checked" || r.span !== null,
  );
  const server =
    id === "server-passkey" ||
    id === "auth-hook" ||
    id === "credential-use" ||
    id === "uv-use";
  const absent = server
    ? input.hasServer
      ? "unsupported-server"
      : "no-server-source"
    : input.hasSchema
      ? "no-supported-table"
      : "no-sql-source";
  const missingEvent =
    id.startsWith("event-") &&
    input.observations.some(
      (row) => row.id === "credential-binding" && row.span !== null,
    );
  const [state, reason] = summarize(
    rows,
    missingEvent ? "no-event-table" : (selected[0]?.reason ?? absent),
  );
  const locations: Location[] = [];
  for (const { alias, span } of rows) {
    if (span)
      locations.push({
        alias,
        line: span.startLine,
        column: span.startColumn,
        endLine: span.endLine,
        endColumn: span.endColumn,
      });
  }
  locations.sort((a, b) =>
    a.alias < b.alias
      ? -1
      : a.alias > b.alias
        ? 1
        : a.line - b.line ||
          a.column - b.column ||
          a.endLine - b.endLine ||
          a.endColumn - b.endColumn,
  );
  return {
    id,
    basis: "source",
    title: state === "not-seen" ? titleFor(id, reason) : guidance[id][0],
    state,
    reason,
    action: actionFor(id, state, reason, input.profile),
    locations,
  };
}

/** Only explicit structural requirements affect the exit status. No runtime claim flows into an assessment. */
export function diagnose(input: Input): DoctorResult {
  const checks = doctorIds.map((id) => structural(input, id));
  const required = input.required.toSorted();
  const unmet = required.filter(
    (id) => !checks.some((c) => c.id === id && c.state === "present"),
  );
  return {
    kind: "doctor-result",
    schemaVersion: "1.0",
    mode: input.example === null ? "selected" : "example",
    example: input.example,
    profile: input.profile,
    runtime: "unverified",
    checks,
    providerChecks: input.settings ? providerChecks(input.settings) : [],
    followUp: followUpIds.map((id) => ({ id, action: followUpActions[id] })),
    gate: {
      status: !required.length
        ? "not-requested"
        : unmet.length
          ? "failed"
          : "passed",
      required,
      unmet,
    },
  };
}
