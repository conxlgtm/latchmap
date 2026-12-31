import {
  type DoctorSettings,
  loginReferences,
  loginSelections,
  outcomeStages,
  uvRequirements,
  webAuthnFlows,
} from "@latchmap/core/doctor-settings";
import { z } from "zod";
import { schemaVersion } from "./wire.ts";

const common = {
  kind: z.literal("doctor-settings"),
  schemaVersion,
  version: z
    .string()
    .max(20)
    .regex(/^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$/)
    .nullable(),
};
const flag = z.boolean().nullable();
const uv = z.enum(uvRequirements).nullable();

/** Accept only a separate summary. Each setting requires a value or explicit null. */
export const doctorSettingsSchema = z.discriminatedUnion("profile", [
  z.strictObject({
    ...common,
    profile: z.literal("supabase"),
    postgresAudit: flag,
    externalAudit: flag,
    loginReference: z.enum(loginReferences).nullable(),
    outcomeStage: z.enum(outcomeStages).nullable(),
    eventUv: flag,
  }),
  z.strictObject({
    ...common,
    profile: z.literal("keycloak"),
    eventsEnabled: flag,
    loginEvents: z.enum(loginSelections).nullable(),
    eventsExpiration: z.int().min(0).max(2147483647).nullable(),
    externalListener: flag,
    flow: z.enum(webAuthnFlows).nullable(),
    uvStandard: uv,
    uvPasswordless: uv,
  }),
]) satisfies z.ZodType<DoctorSettings>;
