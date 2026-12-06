import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import { providerTotals } from "./provider-totals.ts";
import { invalidArithmetic, reportText } from "./result-fields.ts";
import { algId, alias, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

export const assessmentScope = z.strictObject({
  rp: alias,
  mappingRevision: alias,
});
export const inventorySource = providerTotals.shape.sourceClass;

const branch = z.enum(["prospective", "alternate-history"]);
const continuity = z.enum(["verified", "unverified", "mismatch"]);
const policyBasis = z.strictObject({
  revision: alias.nullable(),
  digest: sha256Hex,
  history: continuity,
  branch,
});
export const assessmentPolicy = z.strictObject({
  current: policyBasis,
  retireNow: policyBasis,
});
export const assessmentCutoff = z.strictObject({
  kind: z.enum(["planned", "emergency"]),
  at: utc.nullable(),
  refused: z.array(algId).min(1),
});

export function checkAssessmentCutoff(
  cutoff: z.output<typeof assessmentCutoff>,
  asOf: string,
  ctx: z.RefinementCtx,
) {
  const { at, kind, refused } = cutoff;
  if (
    kind === "emergency" ? at === null || at > asOf : at !== null && at <= asOf
  )
    invalidArithmetic(ctx, ["cutoff", "at"]);
  let previous = -Infinity;
  for (const [i, alg] of refused.entries()) {
    if (alg <= previous) {
      invalidArithmetic(ctx, ["cutoff", "refused", i]);
      break;
    }
    previous = alg;
  }
}

const requestCodes = [
  "account-roster",
  "credential-mapping",
  "qualifying-sign-in",
  "alternative-methods",
  "approved-recovery",
] as const;
export const providerRequests = z
  .array(
    z.strictObject({
      code: z.enum(requestCodes),
      question: reportText,
    }),
  )
  .min(1)
  .max(requestCodes.length);

const facts = {
  kind: z.literal("result"),
  schemaVersion,
  basis: z.literal("provider-algorithm-totals"),
  asOf: utc,
  scope: assessmentScope,
  inventorySource,
  inputDigest: sha256Hex,
  population: z.strictObject({
    declared: count.nullable(),
    included: z.null(),
    omitted: z.null(),
  }),
  credentials: z.strictObject({
    unit: z.literal("credential-rows"),
    rows: count,
    algorithms: providerTotals.shape.algorithms,
  }),
  accountMetrics: z.null(),
  unavailableReason: z.literal("account-mapping-not-supplied"),
  providerRequests,
};

export const providerTotalsPayload = z
  .discriminatedUnion("command", [
    z.strictObject({
      ...facts,
      command: z.literal("assess"),
      cutoff: assessmentCutoff,
      policy: assessmentPolicy,
      snapshotAgeMs: count.nullable(),
    }),
    z.strictObject({
      ...facts,
      command: z.literal("simulate"),
      scenario: alias,
      scenarioDigest: sha256Hex,
      strategy: z.enum(["deadline-driven", "emergency", "no-change"]),
      policy: z.strictObject({ digest: sha256Hex, branch, continuity }),
      start: utc,
      endExclusive: utc,
      requestedObservations: z.array(utc).min(1).max(4096),
      replicates: z.null(),
    }),
  ])
  .superRefine((report, ctx) => {
    const { algorithms, rows } = report.credentials;
    const { declared } = report.population;
    let total = 0;
    let previous = -Infinity;
    for (const [i, group] of algorithms.entries()) {
      const alg = group.alg ?? Infinity;
      if (alg <= previous)
        invalidArithmetic(ctx, ["credentials", "algorithms", i, "alg"]);
      previous = alg;
      total += group.credentials;
    }
    if (total !== rows) invalidArithmetic(ctx, ["credentials", "rows"]);
    if (declared === 0 && rows !== 0)
      invalidArithmetic(ctx, ["population", "declared"]);
    const digest = payloadDigest("provider-totals", {
      kind: "provider-totals",
      schemaVersion: report.schemaVersion,
      asOf: report.asOf,
      rp: report.scope.rp,
      sourceClass: report.inventorySource,
      mappingRevision: report.scope.mappingRevision,
      accountUniverse: declared,
      algorithms,
    });
    if (report.inputDigest !== digest) invalidArithmetic(ctx, ["inputDigest"]);

    const expected = declared === null ? requestCodes : requestCodes.slice(1);
    const requested = new Set(report.providerRequests.map(({ code }) => code));
    if (
      report.providerRequests.length !== expected.length ||
      !expected.every((code) => requested.has(code))
    )
      invalidArithmetic(ctx, ["providerRequests"]);

    if (report.command === "assess") {
      checkAssessmentCutoff(report.cutoff, report.asOf, ctx);
      return;
    }
    if (report.start < report.asOf) invalidArithmetic(ctx, ["start"]);
    const duration = Date.parse(report.endExclusive) - Date.parse(report.start);
    if (duration <= 0 || duration > 730 * 86_400_000)
      invalidArithmetic(ctx, ["endExclusive"]);
    let lastTime = "";
    for (const [i, at] of report.requestedObservations.entries()) {
      if (at < report.start || at >= report.endExclusive || at <= lastTime)
        invalidArithmetic(ctx, ["requestedObservations", i]);
      lastTime = at;
    }
  });
