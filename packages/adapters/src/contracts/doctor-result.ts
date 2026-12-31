import {
  doctorIds,
  doctorProfiles,
  doctorProviderIds,
  doctorRequirements,
  doctorStates,
  followUpIds,
} from "@latchmap/core/doctor-input";
import { z } from "zod";
import { alias, schemaVersion } from "./wire.ts";

const coordinate = z.int().positive();
const location = z.strictObject({
  alias,
  line: coordinate,
  column: coordinate,
  endLine: coordinate,
  endColumn: coordinate,
});
const check = {
  state: z.enum(doctorStates),
  reason: z.string().regex(/^[a-z][a-z0-9-]*$/),
  title: z.string().min(1),
  action: z.string().min(1),
};
const requested = z
  .array(z.enum(doctorRequirements))
  .max(doctorRequirements.length);

/** An output contract only. It is deliberately outside the saved assessment union. */
export const doctorResultSchema = z
  .strictObject({
    kind: z.literal("doctor-result"),
    schemaVersion,
    mode: z.enum(["example", "selected"]),
    example: z.enum(["before", "after"]).nullable(),
    profile: z.enum(doctorProfiles),
    runtime: z.literal("unverified"),
    checks: z
      .array(
        z.strictObject({
          id: z.enum(doctorIds),
          basis: z.literal("source"),
          ...check,
          locations: z.array(location).max(4096),
        }),
      )
      .length(doctorIds.length),
    providerChecks: z
      .array(
        z.strictObject({
          id: z.enum(doctorProviderIds),
          basis: z.literal("declaration"),
          ...check,
          locations: z.array(location).max(0),
        }),
      )
      .max(4),
    followUp: z
      .array(z.strictObject({ id: z.enum(followUpIds), action: check.action }))
      .length(followUpIds.length),
    gate: z.strictObject({
      status: z.enum(["not-requested", "passed", "failed"]),
      required: requested,
      unmet: requested,
    }),
  })
  .refine((result) => {
    const { required, unmet, status } = result.gate;
    const expected = required.filter(
      (id) => !result.checks.some((c) => c.id === id && c.state === "present"),
    );
    const providerIds = doctorProviderIds.filter((id) =>
      id.startsWith(result.profile + "-"),
    );
    const example = result.mode === "example";
    return (
      example === (result.example !== null) &&
      (!example || (!required.length && result.profile === "generic")) &&
      result.providerChecks.length === providerIds.length &&
      result.providerChecks.every((c, i) => c.id === providerIds[i]) &&
      result.followUp.every((c, i) => c.id === followUpIds[i]) &&
      result.checks.every(
        (c, i) =>
          c.id === doctorIds[i] &&
          (c.state !== "present" || c.locations.length > 0) &&
          c.locations.every(
            (s) =>
              s.line < s.endLine ||
              (s.line === s.endLine && s.column < s.endColumn),
          ),
      ) &&
      required.every((id, i) => i === 0 || (required[i - 1] ?? "") < id) &&
      expected.length === unmet.length &&
      expected.every((id, i) => id === unmet[i]) &&
      status ===
        (!required.length
          ? "not-requested"
          : expected.length
            ? "failed"
            : "passed")
    );
  });
