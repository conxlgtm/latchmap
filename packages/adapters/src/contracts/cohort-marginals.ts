import {
  cohortOverlapBounds,
  maxPopulationAccounts,
  type CohortAllocationReceipt,
  type CohortCell,
  type CohortMarginalsDefinition,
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

type Marginal = { id: string; accounts: number; disjoint: Set<Marginal> };

function connect(first: Marginal, second: Marginal) {
  // Empty subsets satisfy all disjoint claims without using capacity.
  if (first !== second && first.accounts > 0 && second.accounts > 0) {
    first.disjoint.add(second);
    second.disjoint.add(first);
  }
}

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

type Span = { start: number; end: number };

function firstFit(component: Marginal[], population: number): boolean {
  component.sort(
    (a, b) =>
      b.accounts - a.accounts ||
      b.disjoint.size - a.disjoint.size ||
      compareMarginals(a, b),
  );
  const allocated = new Map<Marginal, Span[]>();
  for (const row of component) {
    const blocked: Span[] = [];
    for (const neighbor of row.disjoint) {
      const spans = allocated.get(neighbor);
      if (spans) blocked.push(...spans);
    }
    blocked.sort((a, b) => a.start - b.start);

    const spans: Span[] = [];
    let remaining = row.accounts;
    let cursor = 0;
    // Scan the union of blocked spans and fill its gaps. All positions are
    // abstract. Only the last new span can add a new boundary.
    for (const { start, end } of blocked) {
      if (start > cursor) {
        const length = Math.min(start - cursor, remaining);
        spans.push({ start: cursor, end: cursor + length });
        remaining -= length;
        if (remaining === 0) break;
      }
      cursor = Math.max(cursor, end);
    }
    if (remaining > population - cursor) return false;
    if (remaining > 0) spans.push({ start: cursor, end: cursor + remaining });
    allocated.set(row, spans);
  }
  return true;
}

function disjointCapacityIssue(
  marginals: Iterable<Marginal>,
  population: number,
) {
  const sides = new Map<Marginal, boolean>();
  let unverified = false;
  for (const root of marginals) {
    if (root.disjoint.size === 0 || sides.has(root)) continue;
    const component = [root];
    sides.set(root, false);
    let bipartite = true;
    let ring = true;
    let total = 0;
    for (const row of component) {
      total += row.accounts;
      ring &&= row.disjoint.size === 2;
      const opposite = !sides.get(row);
      for (const neighbor of row.disjoint) {
        const side = sides.get(neighbor);
        if (side === undefined) {
          sides.set(neighbor, opposite);
          component.push(neighbor);
        } else if (side !== opposite) {
          bipartite = false;
        }
      }
    }
    // Use [0, accounts) on one side and [population - accounts, population)
    // on the other. The pair checks guarantee that the spans fit.
    if (bipartite) continue;
    if (ring) {
      // Each position can serve at most k nonadjacent vertices in an odd ring.
      const capacity = Math.floor(component.length / 2) * population;
      if (total > capacity) return "CONTRADICTORY_COHORT_CLAIMS";
      // Put spans and gaps in ring order, with combined length k * population.
      // Project the result onto a circle of length population. For each gap,
      // the edge bound allows population - a - b spaces between sizes a and b.
      // Their total capacity suffices for the k * population - total gap.
      continue;
    }
    if (firstFit(component, population)) continue;
    if (disjointOverflow(new Set(component), population))
      return "CONTRADICTORY_COHORT_CLAIMS";
    unverified = true;
  }
  return unverified ? "COHORT_DISJOINTNESS_UNVERIFIED" : undefined;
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
    accounts.set(id, { id, accounts: size, disjoint: new Set() });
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
      connect(first, second);
    }
  }
  if (ctx.issues.length !== 0) return;
  const issue = disjointCapacityIssue(accounts.values(), doc.population);
  if (issue) ctx.addIssue({ code: "custom", path: ["pairs"], message: issue });
}

export function assumedOverlapIssue(
  report: CohortMarginalsDefinition,
  { left, right, counts }: CohortAllocationReceipt,
) {
  const a = left.id;
  const b = right.id;
  const selected = (id: string) => id === a || id === b;
  // Unlinked marginals impose no additional constraints on the selected pair.
  if (
    !report.pairs.some(
      (edge) =>
        edge.relation === "declared-disjoint" &&
        selected(edge.left) !== selected(edge.right),
    )
  )
    return undefined;

  // Replace the selected sets with four explicit disjoint cells. Their counts
  // sum to the universe. Other claims must fit all the cells they exclude.
  const cell = (id: CohortCell): Marginal => ({
    id: `:${id}`,
    accounts: counts[id],
    disjoint: new Set(),
  });
  const both = cell("both");
  const onlyLeft = cell("left-only");
  const onlyRight = cell("right-only");
  const partition = [both, onlyLeft, onlyRight, cell("neither")];
  for (const first of partition) {
    for (const second of partition) {
      if (first === second) break;
      connect(first, second);
    }
  }

  const nodes = [...partition];
  const endpoints = new Map<string, Marginal[]>([
    [a, [both, onlyLeft]],
    [b, [both, onlyRight]],
  ]);
  for (const row of report.marginals) {
    if (selected(row.id)) continue;
    const node = { ...row, disjoint: new Set<Marginal>() };
    nodes.push(node);
    endpoints.set(row.id, [node]);
  }
  for (const edge of report.pairs) {
    if (
      edge.relation !== "declared-disjoint" ||
      (selected(edge.left) && selected(edge.right))
    )
      continue;
    const from = endpoints.get(edge.left);
    const to = endpoints.get(edge.right);
    if (!from || !to) throw new Error("Unmatched normalized disjoint pair");
    for (const first of from) for (const second of to) connect(first, second);
  }
  // The original pair limits still hold when a set is replaced by a subset.
  const issue = disjointCapacityIssue(nodes, report.population);
  if (issue === "CONTRADICTORY_COHORT_CLAIMS")
    return "INVALID_COHORT_ALLOCATION";
  return issue === undefined ? undefined : "COHORT_ALLOCATION_UNVERIFIED";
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
