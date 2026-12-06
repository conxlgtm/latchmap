import {
  cohortOverlapBounds,
  maxPopulationAccounts,
} from "@latchmap/core/population";
import { z } from "zod";
import { validated } from "./checked.ts";
import { compareAliases, payloadDigest } from "./canonical.ts";
import { alias, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

const accountCount = count.max(maxPopulationAccounts);
const marginal = z.strictObject({ id: alias, accounts: accountCount });
const pair = z.strictObject({
  left: alias,
  right: alias,
  relation: z.enum(["unmeasured", "declared-disjoint"]),
});
const fields = z.strictObject({
  kind: z.literal("cohort-marginals"),
  schemaVersion,
  sourceClass: z.enum(["synthetic", "authorized-aggregate"]),
  rp: alias,
  asOf: utc,
  population: accountCount,
  marginals: z.array(marginal).min(2).max(64),
  pairs: z.array(pair).max(256),
});

export type CohortMarginalsDocument = z.output<typeof fields>;
type Pair = z.output<typeof pair>;

function compareMarginals(a: { id: string }, b: { id: string }) {
  return compareAliases(a.id, b.id);
}

function comparePairs(a: Pair, b: Pair) {
  return compareAliases(a.left, b.left) || compareAliases(a.right, b.right);
}

type Marginal = { accounts: number; disjoint: Set<Marginal> };

function disjointOverflow(
  candidates: Set<Marginal>,
  remaining: number,
): boolean {
  if (remaining < 0) return true;
  let upper = 0;
  for (const row of candidates) upper += row.accounts;
  if (upper <= remaining) return false;

  const pivot = candidates.values().next().value;
  if (!pivot) return false;
  // A clique made only of the pivot's neighbors can include the pivot as well.
  for (const row of candidates) {
    if (pivot.disjoint.has(row)) continue;
    const shared = new Set<Marginal>();
    for (const other of row.disjoint)
      if (candidates.has(other)) shared.add(other);
    if (disjointOverflow(shared, remaining - row.accounts)) return true;
    candidates.delete(row);
  }
  return false;
}

function checkRelations(doc: CohortMarginalsDocument, ctx: z.RefinementCtx) {
  if (ctx.issues.length !== 0) return;
  const accounts = new Map<string, Marginal>();
  for (const [index, { id, accounts: size }] of doc.marginals.entries()) {
    if (accounts.has(id)) {
      ctx.addIssue({ code: "custom", path: ["marginals", index, "id"] });
    }
    if (size > doc.population) {
      ctx.addIssue({ code: "custom", path: ["marginals", index, "accounts"] });
    }
    accounts.set(id, { accounts: size, disjoint: new Set() });
  }
  if (ctx.issues.length !== 0) return;
  const seen = new Set<string>();
  for (const [index, { left, right, relation }] of doc.pairs.entries()) {
    const first = accounts.get(left);
    const second = accounts.get(right);
    if (first === undefined) {
      ctx.addIssue({ code: "custom", path: ["pairs", index, "left"] });
    }
    if (second === undefined || left === right) {
      ctx.addIssue({ code: "custom", path: ["pairs", index, "right"] });
    }
    const key = left < right ? `${left}:${right}` : `${right}:${left}`;
    if (seen.has(key)) {
      ctx.addIssue({ code: "custom", path: ["pairs", index] });
    }
    seen.add(key);
    if (
      relation === "declared-disjoint" &&
      first &&
      second &&
      first !== second
    ) {
      if (
        cohortOverlapBounds(doc.population, first.accounts, second.accounts)
          .min > 0
      ) {
        ctx.addIssue({ code: "custom", path: ["pairs", index, "relation"] });
      }
      first.disjoint.add(second);
      second.disjoint.add(first);
    }
  }
  if (
    ctx.issues.length === 0 &&
    disjointOverflow(new Set(accounts.values()), doc.population)
  )
    ctx.addIssue({
      code: "custom",
      path: ["pairs"],
      message: "CONTRADICTORY_COHORT_CLAIMS",
    });
}

export const cohortMarginals = fields
  .superRefine(checkRelations)
  .overwrite((doc) => {
    doc.marginals.sort(compareMarginals);
    for (const entry of doc.pairs) {
      if (entry.left > entry.right) {
        [entry.left, entry.right] = [entry.right, entry.left];
      }
    }
    doc.pairs.sort(comparePairs);
    return doc;
  });

export function validateCohortMarginals(
  input: unknown,
): CohortMarginalsDocument {
  return validated(cohortMarginals, input);
}

/** Summarize a normalized cohort-marginals document. */
export function summarizeMarginals(doc: CohortMarginalsDocument) {
  const accounts = new Map<string, number>();
  for (const entry of doc.marginals) accounts.set(entry.id, entry.accounts);
  return {
    basis: "marginal-bounds",
    semanticDigest: payloadDigest("cohort-marginals", doc),
    input: doc,
    pairs: doc.pairs.map((entry) => {
      const left = accounts.get(entry.left);
      const right = accounts.get(entry.right);
      if (left === undefined || right === undefined)
        throw new Error("Unmatched normalized marginal pair");
      return { ...entry, ...cohortOverlapBounds(doc.population, left, right) };
    }),
  } as const;
}

const normalizedInput = fields
  .extend({
    asOf: z
      .string()
      .regex(/\.\d{3}Z$/)
      .pipe(utc),
  })
  .superRefine(checkRelations)
  .superRefine((doc, ctx) => {
    const badMarginal = doc.marginals.findIndex((entry, index) => {
      const previous = doc.marginals[index - 1];
      return previous !== undefined && compareMarginals(previous, entry) >= 0;
    });
    if (badMarginal !== -1) {
      ctx.addIssue({ code: "custom", path: ["marginals", badMarginal] });
    }
    const badPair = doc.pairs.findIndex((entry, index) => {
      const previous = doc.pairs[index - 1];
      return (
        entry.left >= entry.right ||
        (previous !== undefined && comparePairs(previous, entry) >= 0)
      );
    });
    if (badPair !== -1) {
      ctx.addIssue({ code: "custom", path: ["pairs", badPair] });
    }
  });

export const marginalSummary = z
  .strictObject({
    basis: z.literal("marginal-bounds"),
    semanticDigest: sha256Hex,
    input: normalizedInput,
    pairs: z
      .array(pair.extend({ min: accountCount, max: accountCount }))
      .max(256),
  })
  .superRefine((summary, ctx) => {
    // A failed input refinement can still leave Zod a value for this refinement.
    if (ctx.issues.length !== 0) return;
    const expected = summarizeMarginals(summary.input);
    if (summary.semanticDigest !== expected.semanticDigest) {
      ctx.addIssue({ code: "custom", path: ["semanticDigest"] });
    }
    if (summary.pairs.length !== expected.pairs.length) {
      ctx.addIssue({ code: "custom", path: ["pairs"] });
      return;
    }
    for (const [index, entry] of expected.pairs.entries()) {
      for (const field of [
        "left",
        "right",
        "relation",
        "min",
        "max",
      ] as const) {
        if (summary.pairs[index]?.[field] !== entry[field]) {
          ctx.addIssue({ code: "custom", path: ["pairs", index, field] });
        }
      }
    }
  });
