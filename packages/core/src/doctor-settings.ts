/** Verified source references. Other server versions have no declaration rules. */
export const reviewedVersions = {
  supabase: "2.198.0",
  keycloak: "26.8.4",
} as const;

/** Meanings an operator can assign to the reference on a Supabase login. */
export const loginReferences = [
  "credential-row",
  "webauthn-id",
  "none",
] as const;

/** Where the selected record falls in the sign-in transaction. */
export const outcomeStages = [
  "attempt",
  "pre-commit",
  "committed-success",
] as const;

/** A confirmed empty event selector uses Keycloak's defaults. */
export const loginSelections = ["default", "included", "excluded"] as const;

/** Each Keycloak flow has a separate user verification policy. */
export const webAuthnFlows = ["passwordless", "second-factor"] as const;

/** The configured requirement says nothing about an individual assertion. */
export const uvRequirements = ["required", "preferred", "discouraged"] as const;

/** Operator declarations for one server version. Null means the operator cannot tell. */
export type DoctorSettings = {
  readonly kind: "doctor-settings";
  readonly schemaVersion: "1.0";
  readonly version: string | null;
} & (
  | {
      readonly profile: "supabase";
      readonly postgresAudit: boolean | null;
      readonly externalAudit: boolean | null;
      readonly loginReference: (typeof loginReferences)[number] | null;
      readonly outcomeStage: (typeof outcomeStages)[number] | null;
      readonly eventUv: boolean | null;
    }
  | {
      readonly profile: "keycloak";
      readonly eventsEnabled: boolean | null;
      readonly loginEvents: (typeof loginSelections)[number] | null;
      readonly eventsExpiration: number | null;
      readonly externalListener: boolean | null;
      readonly flow: (typeof webAuthnFlows)[number] | null;
      readonly uvStandard: (typeof uvRequirements)[number] | null;
      readonly uvPasswordless: (typeof uvRequirements)[number] | null;
    }
);
