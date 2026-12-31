import type { DoctorSettings } from "@latchmap/core/doctor-settings";
import { expect, test } from "vitest";
import { providerChecks } from "../src/doctor-provider.ts";

const supabase = {
  kind: "doctor-settings",
  schemaVersion: "1.0",
  profile: "supabase",
  version: "2.198.0",
  postgresAudit: true,
  externalAudit: null,
  loginReference: "credential-row",
  outcomeStage: "pre-commit",
  eventUv: null,
} satisfies DoctorSettings;
const keycloak = {
  kind: "doctor-settings",
  schemaVersion: "1.0",
  profile: "keycloak",
  version: "26.8.4",
  eventsEnabled: true,
  loginEvents: "default",
  eventsExpiration: 604800,
  externalListener: null,
  flow: "passwordless",
  uvStandard: "required",
  uvPasswordless: "preferred",
} satisfies DoctorSettings;

test("Supabase distinguishes a row link from a completed sign-in", () => {
  const result = providerChecks(supabase);
  expect(result).toMatchObject([
    { id: "supabase-audit-store", state: "present" },
    {
      id: "supabase-login-link",
      state: "present",
    },
    { id: "supabase-outcome", state: "not-seen", reason: "pre-commit" },
    { id: "supabase-event-uv", state: "unknown" },
  ]);
  expect(result[1]?.action).toContain("passkey_id");
  const externalOnly = providerChecks({
    ...supabase,
    postgresAudit: false,
    externalAudit: true,
    loginReference: "webauthn-id",
    outcomeStage: "attempt",
    eventUv: false,
  });
  expect(externalOnly[0]?.action).toContain("external");
  expect(externalOnly).toMatchObject([
    {
      state: "not-seen",
      reason: "postgres-audit-disabled",
    },
    { state: "conflict" },
    { state: "not-seen", reason: "attempt-only" },
    { state: "not-seen" },
  ]);
});

test("Supabase settings answer independent questions about the selected source", () => {
  expect(
    providerChecks({
      ...supabase,
      postgresAudit: null,
      loginReference: null,
      outcomeStage: null,
    }).map((c) => c.state),
  ).toEqual(["unknown", "unknown", "unknown", "unknown"]);
  expect(
    providerChecks({
      ...supabase,
      externalAudit: false,
      loginReference: "none",
      outcomeStage: "committed-success",
      eventUv: true,
    }).map((c) => c.state),
  ).toEqual(["present", "not-seen", "present", "present"]);
});

test("Keycloak distinguishes selected LOGIN events, expiration, flow policy and listeners", () => {
  const result = providerChecks(keycloak);
  expect(result[1]?.action).toContain("7 days");
  expect(result[2]?.action).toContain("passwordless policy says preferred");
  expect(result).toMatchObject([
    {
      id: "keycloak-login-store",
      state: "present",
      reason: "login-by-default",
    },
    {
      id: "keycloak-retention",
      state: "present",
    },
    {
      id: "keycloak-flow-uv",
      state: "not-seen",
    },
    { id: "keycloak-listener", state: "unknown" },
  ]);
  expect(
    providerChecks({
      ...keycloak,
      eventsEnabled: false,
      loginEvents: null,
      externalListener: true,
      flow: "second-factor",
    }),
  ).toMatchObject([
    { state: "not-seen", reason: "event-storage-disabled" },
    { state: "unknown", reason: "login-storage-unconfirmed" },
    { state: "present", reason: "uv-required" },
    { state: "present" },
  ]);
});

test.each([
  [true, "included", "present", "present"],
  [true, "excluded", "not-seen", "unknown"],
  [null, "excluded", "not-seen", "unknown"],
  [true, null, "unknown", "unknown"],
  [null, "included", "unknown", "unknown"],
  [null, "default", "unknown", "unknown"],
  [false, "included", "not-seen", "unknown"],
] as const)(
  "storage %s and selector %s do not decide listener presence",
  (eventsEnabled, loginEvents, saved, expiration) => {
    const result = providerChecks({
      ...keycloak,
      eventsEnabled,
      loginEvents,
      externalListener: false,
    });
    expect(result.map((c) => c.state)).toEqual([
      saved,
      expiration,
      "not-seen",
      "not-seen",
    ]);
  },
);

test("zero and unknown expiration do not predict the number of retained days", () => {
  for (const eventsExpiration of [0, null]) {
    const check = providerChecks({ ...keycloak, eventsExpiration })[1];
    expect(check).toMatchObject({
      state: "unknown",
      reason: eventsExpiration === 0 ? "zero-expiration" : "expiration-unknown",
    });
    expect(check?.action).not.toMatch(/days?|forever|unlimited/);
  }
  expect(
    providerChecks({ ...keycloak, eventsExpiration: 1 })[1]?.action,
  ).toContain("1 second.");
  expect(
    providerChecks({ ...keycloak, eventsExpiration: 2147483647 })[1]?.action,
  ).toContain("2147483647 seconds");
});

test.each([
  ["passwordless", "preferred", "required", "present"],
  ["second-factor", "preferred", "required", "not-seen"],
  ["passwordless", "required", null, "unknown"],
  ["second-factor", null, "required", "unknown"],
  ["passwordless", null, "discouraged", "not-seen"],
  [null, "required", "required", "unknown"],
] as const)(
  "only the chosen flow %s selects a policy from %s and %s",
  (flow, uvStandard, uvPasswordless, expected) => {
    const result = providerChecks({
      ...keycloak,
      flow,
      uvStandard,
      uvPasswordless,
    });
    expect(result[2]?.state).toBe(expected);
  },
);

for (const settings of [supabase, keycloak]) {
  test(`${settings.profile} has no source locations and makes no claims for other versions`, () => {
    for (const version of [
      null,
      "99.0.0",
      settings.profile === "supabase" ? "26.8.4" : "2.198.0",
    ]) {
      const result = providerChecks({ ...settings, version });
      expect(result).toHaveLength(4);
      for (const check of result) {
        expect(check).toMatchObject({
          state: "unknown",
          reason: "unverified-version",
          basis: "declaration",
          locations: [],
        });
        expect(check.id.startsWith(settings.profile + "-")).toBe(true);
        expect(check.action).toContain(settings.version);
      }
    }
    for (const check of providerChecks(settings)) {
      expect(check).toMatchObject({ basis: "declaration", locations: [] });
      expect(check.reason).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
      expect(check.action).toMatch(/\S/);
    }
  });
}
