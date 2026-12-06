import {
  aliasPattern,
  confidenceLevels,
  coverageLevels,
  documentKinds,
  evidenceClasses,
  evidenceReasons,
  maxAliasLength,
  observationTypes,
  schemaRevision,
  supportStates,
} from "@latchmap/core/vocabulary";
import { z } from "zod";
import { ContractError } from "./error.ts";

export const schemaVersion = z.literal(schemaRevision);
export const documentHeader = z.strictObject({
  kind: z.enum(documentKinds),
  schemaVersion,
});
export const alias = z.string().min(1).max(maxAliasLength).regex(aliasPattern);
export const coverage = z.enum(coverageLevels);
export const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const algId = z.number().int().min(-2147483648).max(2147483647);
export const sha256Hex = z
  .string()
  .length(64)
  .regex(/^[0-9a-f]+$/);
export const evidenceReason = z.enum(evidenceReasons);
export const supportState = z.enum(supportStates);

const utcSyntax =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/;
function milliseconds(value: string) {
  return `${value.slice(0, 19)}.${value.slice(20, -1).padEnd(3, "0")}Z`;
}
export const utc = z
  .string()
  .regex(utcSyntax)
  .refine((value) => {
    const time = Date.parse(value);
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString() === milliseconds(value)
    );
  }, "INVALID_UTC")
  .overwrite(milliseconds);

export function normalizeUtc(value: string): string {
  const result = utc.safeParse(value);
  if (!result.success) throw new ContractError("INVALID_UTC", "");
  return result.data;
}

// Null means unrecorded. A tagged object cannot collide with a real alias.
const notApplicable = z.strictObject({ state: z.literal("not-applicable") });
const aliasDimension = z.union([alias, z.null(), notApplicable]);

const claimFields = {
  id: alias,
  claim: alias,
  subject: alias,
  source: alias,
  scope: z.strictObject({
    rp: aliasDimension,
    environment: aliasDimension,
    alg: z.union([algId, z.null(), notApplicable]),
  }),
  at: utc,
  expiresAt: utc.nullable(),
  outcome: z.enum(["positive", "negative", "inconclusive"]),
  confidence: z.enum(confidenceLevels),
  rationale: z
    .string()
    .regex(/\S/u)
    .regex(/^[\s\S]{1,256}$/u)
    .refine((text) => text.isWellFormed()),
  artifactDigest: sha256Hex.nullable(),
};
const nonObserved = evidenceClasses.filter((kind) => kind !== "observed");
const observedClaim = z.strictObject({
  ...claimFields,
  class: z.literal("observed"),
  subtype: z.enum(observationTypes),
});
const otherClaim = z.strictObject({
  ...claimFields,
  class: z.enum(nonObserved),
  subtype: z.null(),
});
function checkClaimDates(
  claim: { at: string; expiresAt: string | null },
  context: z.RefinementCtx,
) {
  if (claim.expiresAt !== null && claim.expiresAt <= claim.at) {
    context.addIssue({
      code: "custom",
      path: ["expiresAt"],
      message: "INVALID_CHRONOLOGY",
    });
  }
}

export const evidence = z
  .discriminatedUnion("class", [observedClaim, otherClaim])
  .superRefine(checkClaimDates);
const accountField = { account: alias.optional() };
export const inventoryEvidence = z
  .discriminatedUnion("class", [
    observedClaim.extend(accountField),
    otherClaim.extend(accountField),
  ])
  .superRefine(checkClaimDates);
