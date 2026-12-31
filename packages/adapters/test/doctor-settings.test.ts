import type { DoctorSettings } from "@latchmap/core/doctor-settings";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { exportSchema } from "../src/contracts/schemas.ts";
import { doctorSettingsSchema } from "../src/contracts/doctor-settings.ts";

const supabase = {
  kind: "doctor-settings",
  schemaVersion: "1.0",
  profile: "supabase",
  version: null,
  postgresAudit: null,
  externalAudit: null,
  loginReference: null,
  outcomeStage: null,
  eventUv: null,
} satisfies DoctorSettings;
const keycloak = {
  kind: "doctor-settings",
  schemaVersion: "1.0",
  profile: "keycloak",
  version: null,
  eventsEnabled: null,
  loginEvents: null,
  eventsExpiration: null,
  externalListener: null,
  flow: null,
  uvStandard: null,
  uvPasswordless: null,
} satisfies DoctorSettings;

const validate = new Ajv2020({ strict: true, ownProperties: true }).compile(
  exportSchema("doctor-settings"),
);

function accepts(input: unknown, expected: boolean) {
  expect(doctorSettingsSchema.safeParse(input).success).toBe(expected);
  expect(validate(input)).toBe(expected);
}

for (const settings of [supabase, keycloak]) {
  test(`${settings.profile} requires explicit unknowns and rejects extra fields`, () => {
    accepts(settings, true);
    for (const key of Object.keys(settings)) {
      const partial = new Map(Object.entries(settings));
      partial.delete(key);
      accepts(Object.fromEntries(partial), false);
    }
    accepts({ ...settings, schemaVersion: "1.1" }, false);
    accepts({ ...settings, kind: "environment" }, false);
    accepts({ ...settings, profile: "better-auth" }, false);
    accepts({ ...settings, events: [] }, false);
  });
  test(`${settings.profile} accepts only canonical numeric server versions`, () => {
    for (const version of ["0.0.0", "1.2.345", "999999.999999.999999"])
      accepts({ ...settings, version }, true);
    for (const version of [
      1,
      false,
      "",
      "1",
      "0.0",
      "v1.2.3",
      "01.2.3",
      "1.02.3",
      "1.2.03",
      "1.2.3.4",
      "1.2.3-beta",
      "1.2.3\n",
      "1000000.0.0",
      "0.0.1000000",
    ])
      accepts({ ...settings, version }, false);
  });
}

test("Supabase accepts a small declaration, never an event or an unchecked label", () => {
  accepts(
    {
      ...supabase,
      version: "2.198.0",
      postgresAudit: false,
      externalAudit: true,
      loginReference: "webauthn-id",
      outcomeStage: "attempt",
      eventUv: false,
    },
    true,
  );
  for (const change of [
    { postgresAudit: 1 },
    { externalAudit: "false" },
    { loginReference: "id" },
    { outcomeStage: "verified" },
    { eventUv: "required" },
    { passkey_id: "private" },
    { profile: "keycloak" },
  ])
    accepts({ ...supabase, ...change }, false);
});

test("Keycloak bounds expiration seconds and rejects a realm or an unchecked policy", () => {
  const sample = {
    ...keycloak,
    version: "26.8.4",
    eventsEnabled: true,
    loginEvents: "default",
    externalListener: false,
    flow: "second-factor",
    uvStandard: "required",
    uvPasswordless: "discouraged",
  };
  for (const eventsExpiration of [0, 604800, 2147483647])
    accepts({ ...sample, eventsExpiration }, true);
  for (const eventsExpiration of [-1, 0.5, "60", false, 2147483648])
    accepts({ ...sample, eventsExpiration }, false);
  for (const change of [
    { realm: "private", clients: [] },
    { eventsEnabled: "yes" },
    { loginEvents: [] },
    { externalListener: [] },
    { flow: "standard" },
    { uvStandard: "yes" },
    { uvPasswordless: false },
    { profile: "supabase" },
  ])
    accepts({ ...sample, ...change }, false);
});
