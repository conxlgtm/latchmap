import type { AuditSourceSpan } from "./audit-input.ts";

export const doctorRequirements = [
  "server-passkey",
  "auth-hook",
  "credential-use",
  "uv-use",
  "credential-binding",
  "algorithm-field",
  "event-link",
  "event-uv",
  "event-scope",
] as const;
export const doctorIds = [...doctorRequirements, "weak-markers"] as const;
export const doctorProfiles = [
  "generic",
  "better-auth",
  "supabase",
  "keycloak",
] as const;
export const doctorStates = [
  "present",
  "not-seen",
  "not-checked",
  "unknown",
  "conflict",
] as const;
export const doctorProviderIds = [
  "supabase-audit-store",
  "supabase-login-link",
  "supabase-outcome",
  "supabase-event-uv",
  "keycloak-login-store",
  "keycloak-retention",
  "keycloak-flow-uv",
  "keycloak-listener",
] as const;
export const followUpIds = [
  "event-integrity",
  "retention",
  "roster",
  "alternative-sign-in",
  "recovery",
] as const;

export type DoctorRequirement = (typeof doctorRequirements)[number];
export type DoctorId = (typeof doctorIds)[number];
export type DoctorProfile = (typeof doctorProfiles)[number];
export type DoctorState = (typeof doctorStates)[number];

/** One scoped parser answer. Matching keys stay in memory and never enter a receipt. */
export interface DoctorObservation {
  readonly id: DoctorId;
  readonly state: DoctorState;
  readonly reason: string;
  readonly span: AuditSourceSpan | null;
  readonly relation?: string;
  readonly definition?: string;
}
