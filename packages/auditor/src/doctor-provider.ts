import {
  reviewedVersions,
  type DoctorSettings,
} from "@latchmap/core/doctor-settings";
import type { DoctorProviderCheck } from "./doctor.ts";

type Supabase = Extract<DoctorSettings, { profile: "supabase" }>;
type Keycloak = Extract<DoctorSettings, { profile: "keycloak" }>;
type Finding = Pick<DoctorProviderCheck, "state" | "reason" | "action">;

function finding(
  state: Exclude<Finding["state"], "not-checked">,
  reason: string,
  action: string,
): Finding {
  return { state, reason, action };
}

/** Evaluate declarations separately from source findings and runtime evidence. */
export function providerChecks(
  settings: DoctorSettings,
): DoctorProviderCheck[] {
  const reviewed = reviewedVersions[settings.profile];
  function check(
    id: DoctorProviderCheck["id"],
    title: string,
    evaluate: () => Finding,
  ): DoctorProviderCheck {
    const result =
      settings.version === reviewed
        ? evaluate()
        : finding(
            "unknown",
            "unverified-version",
            `Check the deployed server version. This rule covers only ${reviewed}.`,
          );
    return { id, title, basis: "declaration", ...result, locations: [] };
  }

  if (settings.profile === "supabase") {
    return [
      check("supabase-audit-store", "Postgres audit storage", () =>
        auditStore(settings),
      ),
      check("supabase-login-link", "Login links to a credential row", () =>
        loginLink(settings),
      ),
      check("supabase-outcome", "Committed sign-in outcome", () =>
        outcome(settings),
      ),
      check("supabase-event-uv", "Per-event user verification", () =>
        eventUv(settings),
      ),
    ];
  }
  const store = check(
    "keycloak-login-store",
    "LOGIN selected for storage",
    () => loginStore(settings),
  );
  return [
    store,
    check("keycloak-retention", "LOGIN expiration interval", () =>
      retention(settings.eventsExpiration, store.state),
    ),
    check("keycloak-flow-uv", "Flow requires user verification", () =>
      flowUv(settings),
    ),
    check("keycloak-listener", "External event listener", () =>
      listener(settings),
    ),
  ];
}

function auditStore({ postgresAudit, externalAudit }: Supabase): Finding {
  const external =
    externalAudit === true
      ? "Test the declared external store separately, including on rollback."
      : externalAudit === false
        ? "External storage is disabled in the summary."
        : "Check external storage separately.";
  if (postgresAudit === null)
    return finding(
      "unknown",
      "postgres-audit-unknown",
      `Check the Postgres audit setting. ${external}`,
    );
  if (!postgresAudit)
    return finding(
      "not-seen",
      "postgres-audit-disabled",
      `Postgres audit storage is disabled. ${external}`,
    );
  return finding(
    "present",
    "postgres-audit-enabled",
    `Test which Postgres rows survive commit and rollback. ${external}`,
  );
}

function loginLink({ loginReference }: Supabase): Finding {
  switch (loginReference) {
    case "credential-row":
      return finding(
        "present",
        "credential-row-reference",
        "Test that passkey_id joins to exactly one row for the right account. Try both passkeys.",
      );
    case "webauthn-id":
      return finding(
        "conflict",
        "reference-mismatch",
        "Check the join. Native passkey_id identifies the database row. The WebAuthn credential ID is separate.",
      );
    case "none":
      return finding(
        "not-seen",
        "no-credential-reference",
        "An account alone fits both passkeys. Look for a scoped credential reference on the verified sign-in.",
      );
    case null:
      return finding(
        "unknown",
        "reference-unknown",
        "Check whether the login record points to a passkey row or only to the account.",
      );
  }
}

function outcome({ outcomeStage }: Supabase): Finding {
  switch (outcomeStage) {
    case "committed-success":
      return finding(
        "present",
        "committed-success-declared",
        "Test a token failure and retry. Only the committed sign-in should count as complete.",
      );
    case "pre-commit":
      return finding(
        "not-seen",
        "pre-commit",
        "An external log can survive rollback. Test whether token failure leaves a misleading login record.",
      );
    case "attempt":
      return finding(
        "not-seen",
        "attempt-only",
        "Compare a failed attempt with a committed sign-in. Look for a separate completion signal.",
      );
    case null:
      return finding(
        "unknown",
        "outcome-unknown",
        "Check when the selected record becomes visible relative to token issuance and commit.",
      );
  }
}

function eventUv({ eventUv }: Supabase): Finding {
  if (eventUv === null)
    return finding(
      "unknown",
      "event-uv-unknown",
      "Check for a user verification result on the assertion event. A policy setting cannot answer this.",
    );
  return eventUv
    ? finding(
        "present",
        "event-uv-declared",
        "Test true, false and missing values against the verifier result for the same assertion.",
      )
    : finding(
        "not-seen",
        "no-event-uv",
        "Check whether the server can save the verifier’s UV result for each assertion.",
      );
}

function loginStore({ eventsEnabled, loginEvents }: Keycloak): Finding {
  if (eventsEnabled === false)
    return finding(
      "not-seen",
      "event-storage-disabled",
      "User event storage is disabled. Check listener delivery independently.",
    );
  if (loginEvents === "excluded")
    return finding(
      "not-seen",
      "login-excluded",
      "The saved types exclude LOGIN. Check whether a separate listener receives it.",
    );
  if (eventsEnabled === null || loginEvents === null)
    return finding(
      "unknown",
      "login-storage-unknown",
      "Confirm both Save events and the saved event types. An unknown list cannot establish the defaults.",
    );
  return finding(
    "present",
    loginEvents === "default" ? "login-by-default" : "login-included",
    "Test whether a saved LOGIN identifies the right credential. Compare a failed attempt too.",
  );
}

function duration(seconds: number): string {
  const [value, unit] =
    seconds % 86400 === 0
      ? [seconds / 86400, "day"]
      : seconds % 3600 === 0
        ? [seconds / 3600, "hour"]
        : seconds % 60 === 0
          ? [seconds / 60, "minute"]
          : [seconds, "second"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

function retention(seconds: number | null, store: Finding["state"]): Finding {
  if (seconds === null)
    return finding(
      "unknown",
      "expiration-unknown",
      "Check the user event expiration in seconds and when collection began.",
    );
  if (seconds === 0)
    return finding(
      "unknown",
      "zero-expiration",
      "Zero sets no positive expiration interval. Check actual history and deletion rules.",
    );
  const interval = `Configured expiration is ${duration(seconds)}.`;
  if (store !== "present")
    return finding(
      "unknown",
      "login-storage-unconfirmed",
      `${interval} Confirm LOGIN storage before relying on this interval.`,
    );
  return finding(
    "present",
    "expiration-declared",
    `${interval} Test which LOGIN records remain across your planning window.`,
  );
}

function flowUv({ flow, uvPasswordless, uvStandard }: Keycloak): Finding {
  if (flow === null)
    return finding(
      "unknown",
      "flow-unknown",
      "Identify whether the sign-in uses passwordless or second-factor WebAuthn.",
    );
  const policy = flow === "passwordless" ? uvPasswordless : uvStandard;
  if (policy === null)
    return finding(
      "unknown",
      "flow-policy-unknown",
      `Check the user verification policy for the ${flow} flow.`,
    );
  const action = `The ${flow} policy says ${policy}. Check the actual user verification result separately for each assertion.`;
  return policy === "required"
    ? finding("present", "uv-required", action)
    : finding("not-seen", "uv-not-required", action);
}

function listener({ externalListener }: Keycloak): Finding {
  if (externalListener === null)
    return finding(
      "unknown",
      "listener-unknown",
      "Check for an external listener separately from Save events.",
    );
  return externalListener
    ? finding(
        "present",
        "listener-declared",
        "Test which LOGIN details arrive, when they arrive and how long they remain.",
      )
    : finding(
        "not-seen",
        "no-external-listener",
        "Check whether the built-in store covers the events you need.",
      );
}
