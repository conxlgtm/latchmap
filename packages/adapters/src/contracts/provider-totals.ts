import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import { algId, alias, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

const algorithmGroup = z.strictObject({
  alg: algId.nullable(),
  credentials: count,
});
const fields = z.strictObject({
  kind: z.literal("provider-totals"),
  schemaVersion,
  asOf: utc,
  rp: alias,
  sourceClass: z.enum(["synthetic", "authorized-export"]),
  mappingRevision: alias,
  accountUniverse: count.nullable(),
  algorithms: z.array(algorithmGroup).min(1).max(4096),
});

export type ProviderTotalsDocument = z.output<typeof fields>;
type Group = z.output<typeof algorithmGroup>;

function compareGroups(a: Group, b: Group) {
  if (a.alg === null) return b.alg === null ? 0 : 1;
  return b.alg === null ? -1 : a.alg - b.alg;
}

function credentialRows(doc: ProviderTotalsDocument) {
  let rows = 0;
  for (const { credentials } of doc.algorithms) {
    if (credentials > Number.MAX_SAFE_INTEGER - rows) return Infinity;
    rows += credentials;
  }
  return rows;
}

function checkTotals(doc: ProviderTotalsDocument, ctx: z.RefinementCtx) {
  if (ctx.issues.length !== 0) return;
  const seen = new Set<number | null>();
  for (const [index, { alg }] of doc.algorithms.entries()) {
    if (seen.has(alg)) {
      ctx.addIssue({ code: "custom", path: ["algorithms", index, "alg"] });
      return;
    }
    seen.add(alg);
  }
  const rows = credentialRows(doc);
  if (!Number.isSafeInteger(rows)) {
    ctx.addIssue({
      code: "custom",
      path: ["algorithms"],
      message: "INVALID_NUMBER",
    });
  } else if (doc.accountUniverse === 0 && rows > 0) {
    ctx.addIssue({ code: "custom", path: ["accountUniverse"] });
  }
}

export const providerTotals = fields
  .superRefine(checkTotals)
  .overwrite((doc) => {
    doc.algorithms.sort(compareGroups);
    return doc;
  });

/** Summarize a normalized provider-totals document. */
export function summarizeProviderTotals(doc: ProviderTotalsDocument) {
  return {
    basis: "provider-totals",
    input: doc,
    credentialRows: credentialRows(doc),
    semanticDigest: payloadDigest("provider-totals", doc),
  } as const;
}

const normalizedInput = fields
  .extend({
    asOf: z
      .string()
      .regex(/\.\d{3}Z$/)
      .pipe(utc),
  })
  .superRefine(checkTotals)
  .superRefine((doc, ctx) => {
    if (ctx.issues.length !== 0) return;
    for (const [index, group] of doc.algorithms.entries()) {
      const previous = doc.algorithms[index - 1];
      if (previous !== undefined && compareGroups(previous, group) >= 0) {
        ctx.addIssue({ code: "custom", path: ["algorithms", index, "alg"] });
        return;
      }
    }
  });

export const providerTotalsSummary = z
  .strictObject({
    basis: z.literal("provider-totals"),
    input: normalizedInput,
    credentialRows: count,
    semanticDigest: sha256Hex,
  })
  .superRefine((summary, ctx) => {
    if (ctx.issues.length !== 0) return;
    const expected = summarizeProviderTotals(summary.input);
    for (const field of ["credentialRows", "semanticDigest"] as const) {
      if (summary[field] !== expected[field]) {
        ctx.addIssue({ code: "custom", path: [field] });
      }
    }
  });

export function providerTotalsIntegerPath(
  path: readonly (string | number)[],
  offset = 0,
) {
  const root = path[offset];
  if (path.length === offset + 1 && root === "accountUniverse") {
    return "/accountUniverse";
  }
  const index = path[offset + 1];
  const field = path[offset + 2];
  if (
    path.length === offset + 3 &&
    root === "algorithms" &&
    typeof index === "number" &&
    (field === "alg" || field === "credentials")
  ) {
    return `/algorithms/${index}/${field}`;
  }
  return undefined;
}
