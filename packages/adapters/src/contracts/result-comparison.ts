import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { compareAliases, payloadDigest } from "./canonical.ts";
import { auditCheckId, reportFacts } from "./report-facts.ts";
import type { AuditFacts, FindingFact, ReportFacts } from "./report-facts.ts";
import {
  bucketIds,
  invalidArithmetic,
  reportCode,
  signedCount,
} from "./result-fields.ts";
import { alias, count, schemaVersion, sha256Hex } from "./wire.ts";

const reason = z.enum([
  "scope-changed",
  "family-changed",
  "account-metrics-unavailable",
  "source-class-changed",
  "evidence-cut-changed",
  "population-unavailable",
  "population-changed",
  "coverage-denominator-unavailable",
  "coverage-denominator-changed",
  "forecast-basis-changed",
  "forecast-grid-changed",
  "forecast-draws-changed",
  "audit-unavailable",
  "audit-environment-changed",
  "audit-catalog-changed",
  "audit-check-set-changed",
  "audit-coverage-incomplete",
  "audit-applicability-changed",
]);
const comparability = z.strictObject({
  kind: z.enum([
    "same-population",
    "paired-strategies",
    "changed-population",
    "same-scope-audit",
    "incompatible",
  ]),
  accounts: z.boolean(),
  findings: z.boolean(),
  reasons: z.array(reason),
});
const changedInput = z.strictObject({
  role: reportCode,
  before: sha256Hex.nullable(),
  after: sha256Hex.nullable(),
});
const auditShape = reportFacts.shape.audit.unwrap().shape;
const check = auditShape.checks.element;
const expiredWaiver = auditShape.expiredWaivers.element.extend({
  rp: alias,
  environment: alias,
});
const findingChange = z.strictObject({
  change: z.enum([
    "introduced",
    "persistent",
    "resolved",
    "newly-unevaluated",
    "expired-waiver",
  ]),
  before: check.nullable(),
  after: check.nullable(),
  beforeWaiver: expiredWaiver.nullable(),
  afterWaiver: expiredWaiver.nullable(),
});
const extentDelta = z.strictObject({ lower: signedCount, upper: signedCount });
const nullableDelta = signedCount.nullable();
const deltas = z.strictObject({
  currentDirect: extentDelta.nullable(),
  evaluatedDirect: extentDelta.nullable(),
  unresolvedAccounts: nullableDelta,
  directLossUpper: nullableDelta,
  outcomes: z.record(z.enum(bucketIds), signedCount).nullable(),
  credentialRows: nullableDelta,
  recoveryAttempts: nullableDelta,
  recoveryPeakAttempts: nullableDelta,
  recoveryBacklog: nullableDelta,
  replicates: z
    .array(
      z.strictObject({
        replicate: count.max(127),
        direct: signedCount,
        unresolved: signedCount,
      }),
    )
    .min(1)
    .max(128)
    .nullable(),
});
const comparisonPayload = z.strictObject({
  before: reportFacts,
  after: reportFacts,
  baselineDigest: sha256Hex,
  comparability,
  changedInputs: z.array(changedInput),
  findings: z.array(findingChange),
  deltas: deltas.nullable(),
});
const comparisonDocument = z.strictObject({
  kind: z.literal("comparison"),
  schemaVersion,
  disposition: z.strictObject({
    execution: z.literal("complete"),
    evidence: z.enum(["complete", "partial", "not-applicable"]),
    decision: z.literal("unevaluated"),
    gate: z.literal("not-requested"),
  }),
  payload: comparisonPayload,
  payloadDigest: sha256Hex,
});

export type ComparisonDocument = z.output<typeof comparisonDocument>;
type Reason = z.output<typeof reason>;
type FindingChange = z.output<typeof findingChange>;
type ChangedInput = z.output<typeof changedInput>;
type Deltas = z.output<typeof deltas>;

export const comparison = comparisonDocument.superRefine((value, ctx) => {
  const { payload, disposition } = value;
  const expected = compareFacts(payload.before, payload.after);
  for (const key of [
    "baselineDigest",
    "comparability",
    "changedInputs",
    "findings",
    "deltas",
  ] as const) {
    if (!isDeepStrictEqual(payload[key], expected.payload[key]))
      invalidArithmetic(ctx, ["payload", key]);
  }
  if (disposition.evidence !== expected.disposition.evidence)
    invalidArithmetic(ctx, ["disposition", "evidence"]);
  if (value.payloadDigest !== expected.payloadDigest)
    ctx.addIssue({
      code: "custom",
      message: "RESULT_DIGEST_MISMATCH",
      path: ["payloadDigest"],
    });
});

function accountComparison(
  before: ReportFacts,
  after: ReportFacts,
  reasons: Reason[],
) {
  const sameScope = before.scope === after.scope;
  const sameFamily = before.family === after.family;
  if (!sameScope) reasons.push("scope-changed");
  if (!sameFamily) reasons.push("family-changed");
  const hasMetrics =
    before.family === "assessment" || before.simulation !== null;
  if (!sameScope || !sameFamily) return "incompatible";
  if (!hasMetrics) {
    if (before.family !== "audit") reasons.push("account-metrics-unavailable");
    return "incompatible";
  }

  const start = before.roster;
  const end = after.roster;
  const synthetic = before.family === "synthetic-forecast";
  const startDenominator = synthetic ? start.included : start.declared;
  const endDenominator = synthetic ? end.included : end.declared;
  const sameClass =
    before.sourceClass !== null && before.sourceClass === after.sourceClass;
  if (!sameClass) reasons.push("source-class-changed");
  const knownPopulation = start.digest !== null && end.digest !== null;
  const changedPopulation = knownPopulation && start.digest !== end.digest;
  if (!knownPopulation) reasons.push("population-unavailable");
  else if (changedPopulation) reasons.push("population-changed");
  if (before.asOf !== after.asOf) reasons.push("evidence-cut-changed");
  if (
    start.included === null ||
    end.included === null ||
    startDenominator === null ||
    endDenominator === null ||
    (!synthetic &&
      (start.coverage === null ||
        end.coverage === null ||
        start.coverage === "unknown" ||
        end.coverage === "unknown"))
  ) {
    reasons.push("coverage-denominator-unavailable");
  } else if (
    start.included !== end.included ||
    startDenominator !== endDenominator ||
    start.coverage !== end.coverage
  ) {
    reasons.push("coverage-denominator-changed");
  }
  const startSimulation = before.simulation;
  const endSimulation = after.simulation;
  if (startSimulation && endSimulation) {
    if (startSimulation.basisDigest !== endSimulation.basisDigest)
      reasons.push("forecast-basis-changed");
    if (startSimulation.gridDigest !== endSimulation.gridDigest)
      reasons.push("forecast-grid-changed");
    if (
      startSimulation.drawDigest !== endSimulation.drawDigest ||
      startSimulation.replicates.length !== endSimulation.replicates.length
    )
      reasons.push("forecast-draws-changed");
  }
  if (changedPopulation && sameClass) return "changed-population";
  if (reasons.length !== 0) return "incompatible";
  return startSimulation &&
    endSimulation &&
    startSimulation.strategyDigest !== endSimulation.strategyDigest
    ? "paired-strategies"
    : "same-population";
}

function changedInputs(before: ReportFacts, after: ReportFacts) {
  const start = new Map(
    before.semanticInputs.map(({ role, sha256 }) => [role, sha256]),
  );
  const end = new Map(
    after.semanticInputs.map(({ role, sha256 }) => [role, sha256]),
  );
  const changes: ChangedInput[] = [];
  function append(role: string, before: string | null, after: string | null) {
    if (before !== after) changes.push({ role, before, after });
  }
  append(
    "strategy",
    before.simulation?.strategyDigest ?? null,
    after.simulation?.strategyDigest ?? null,
  );
  for (const [role, digest] of start)
    append(role, digest, end.get(role) ?? null);
  for (const [role, digest] of end)
    if (!start.has(role)) append(role, null, digest);
  return changes.sort((a, b) => compareAliases(a.role, b.role));
}

function auditChecks(audit: AuditFacts | null) {
  const checks = new Map<string, FindingFact>();
  for (const check of audit?.checks ?? [])
    checks.set(auditCheckId(check), check);
  return checks;
}

function active(check: FindingFact | null) {
  return (
    check?.status === "confirmed-finding" ||
    check?.status === "potential-finding"
  );
}

function auditComparison(
  before: ReportFacts,
  after: ReportFacts,
  reasons: Reason[],
) {
  const start = before.audit;
  const end = after.audit;
  const oldChecks = auditChecks(start);
  const newChecks = auditChecks(end);
  const changes: FindingChange[] = [];
  let sameScope = false;
  let comparable = false;
  if (start && end) {
    if (start.environment !== end.environment)
      reasons.push("audit-environment-changed");
    if (start.catalog !== end.catalog) reasons.push("audit-catalog-changed");
    sameScope =
      before.scope === after.scope &&
      start.environment === end.environment &&
      start.catalog === end.catalog;
    if (sameScope) {
      let sameKeys = oldChecks.size === newChecks.size;
      let sameApplicability = true;
      for (const [key, old] of oldChecks) {
        const next = newChecks.get(key);
        if (!next) sameKeys = false;
        else if (
          (old.disposition === "not-applicable") !==
          (next.disposition === "not-applicable")
        )
          sameApplicability = false;
      }
      const complete =
        start.evaluated > 0 &&
        end.evaluated > 0 &&
        start.evaluated === start.applicableOrUnresolved &&
        end.evaluated === end.applicableOrUnresolved &&
        start.excluded === 0 &&
        end.excluded === 0;
      if (!sameKeys) reasons.push("audit-check-set-changed");
      if (!complete) reasons.push("audit-coverage-incomplete");
      if (!sameApplicability) reasons.push("audit-applicability-changed");
      comparable = sameKeys && complete && sameApplicability;
    }
  } else if (
    start ||
    end ||
    before.family === "audit" ||
    after.family === "audit"
  ) {
    reasons.push("audit-unavailable");
  }

  function finding(
    change: FindingChange["change"],
    before: FindingFact | null,
    after: FindingFact | null,
  ) {
    changes.push({
      change,
      before,
      after,
      beforeWaiver: null,
      afterWaiver: null,
    });
  }
  for (const [key, old] of oldChecks) {
    const next = sameScope ? (newChecks.get(key) ?? null) : null;
    if (active(old) && active(next)) finding("persistent", old, next);
    else if (active(old) && next?.status === "pass")
      finding("resolved", old, next);
    else if (
      old.disposition === "evaluated" &&
      next?.disposition !== "evaluated"
    )
      finding("newly-unevaluated", old, next);
  }
  for (const [key, next] of newChecks) {
    const old = sameScope ? (oldChecks.get(key) ?? null) : null;
    if (active(next) && !active(old)) finding("introduced", old, next);
  }

  type Expired = AuditFacts["expiredWaivers"][number];
  const waiverKey = (waiver: Expired) => `${auditCheckId(waiver)}/${waiver.id}`;
  const oldWaivers = new Map(
    start?.expiredWaivers.map((waiver) => [waiverKey(waiver), waiver]),
  );
  const newWaivers = new Map(
    end?.expiredWaivers.map((waiver) => [waiverKey(waiver), waiver]),
  );
  function waiverChange(old: Expired | null, next: Expired | null) {
    changes.push({
      change: "expired-waiver",
      before: old ? (oldChecks.get(auditCheckId(old)) ?? null) : null,
      after: next ? (newChecks.get(auditCheckId(next)) ?? null) : null,
      beforeWaiver:
        old && start
          ? { ...old, rp: before.scope, environment: start.environment }
          : null,
      afterWaiver:
        next && end
          ? { ...next, rp: after.scope, environment: end.environment }
          : null,
    });
  }
  for (const [key, old] of oldWaivers)
    waiverChange(old, sameScope ? (newWaivers.get(key) ?? null) : null);
  for (const [key, next] of newWaivers)
    if (!sameScope || !oldWaivers.has(key)) waiverChange(null, next);

  return { sameScope, comparable, changes };
}

function delta(before: number | null, after: number | null) {
  return before === null || after === null ? null : after - before;
}

// Subtract matching endpoints, not the bounds of a difference.
function boundsDelta(
  before: ReportFacts["results"]["currentDirect"],
  after: typeof before,
) {
  return before && after
    ? { lower: after.min - before.min, upper: after.max - before.max }
    : null;
}

function aggregateDeltas(
  before: ReportFacts,
  after: ReportFacts,
  paired: boolean,
): Deltas {
  const start = before.results;
  const end = after.results;
  const oldReplicates = before.simulation?.replicates;
  const newReplicates = after.simulation?.replicates;
  const replicates: NonNullable<Deltas["replicates"]> | null =
    paired && oldReplicates && newReplicates ? [] : null;
  if (replicates && oldReplicates && newReplicates) {
    for (const [i, old] of oldReplicates.entries()) {
      const next = newReplicates[i];
      if (next === undefined)
        throw new TypeError("Paired forecast must have matching replicates");
      replicates.push({
        replicate: old.replicate,
        direct: next.direct - old.direct,
        unresolved: next.unresolved - old.unresolved,
      });
    }
  }
  const oldOutcomes = start.outcomes;
  const newOutcomes = end.outcomes;
  return {
    currentDirect: boundsDelta(start.currentDirect, end.currentDirect),
    evaluatedDirect: boundsDelta(start.evaluatedDirect, end.evaluatedDirect),
    unresolvedAccounts: delta(start.unresolvedAccounts, end.unresolvedAccounts),
    directLossUpper:
      start.directLossDenominator === end.directLossDenominator
        ? delta(start.directLossUpper, end.directLossUpper)
        : null,
    outcomes:
      oldOutcomes && newOutcomes
        ? {
            T: newOutcomes.T - oldOutcomes.T,
            O: newOutcomes.O - oldOutcomes.O,
            R: newOutcomes.R - oldOutcomes.R,
            N: newOutcomes.N - oldOutcomes.N,
            U: newOutcomes.U - oldOutcomes.U,
          }
        : null,
    credentialRows: delta(start.credentialRows, end.credentialRows),
    recoveryAttempts: delta(start.recoveryAttempts, end.recoveryAttempts),
    recoveryPeakAttempts: delta(
      start.recoveryPeakAttempts,
      end.recoveryPeakAttempts,
    ),
    recoveryBacklog: delta(start.recoveryBacklog, end.recoveryBacklog),
    replicates,
  };
}

export function compareFacts(
  before: ReportFacts,
  after: ReportFacts,
): ComparisonDocument {
  const reasons: Reason[] = [];
  const accountKind = accountComparison(before, after, reasons);
  const audit = auditComparison(before, after, reasons);
  const accounts =
    accountKind === "same-population" || accountKind === "paired-strategies";
  const kind =
    accountKind === "incompatible" && audit.sameScope
      ? "same-scope-audit"
      : accountKind;
  const disposition: ComparisonDocument["disposition"] = {
    execution: "complete",
    evidence: before.evidence === after.evidence ? after.evidence : "partial",
    decision: "unevaluated",
    gate: "not-requested",
  };
  const payload: ComparisonDocument["payload"] = {
    before,
    after,
    baselineDigest: payloadDigest("comparison-baseline", before),
    comparability: { kind, accounts, findings: audit.comparable, reasons },
    changedInputs: changedInputs(before, after),
    findings: audit.changes,
    deltas: accounts
      ? aggregateDeltas(before, after, accountKind === "paired-strategies")
      : null,
  };
  return {
    kind: "comparison",
    schemaVersion: "1.0",
    disposition,
    payload,
    payloadDigest: payloadDigest("comparison", { disposition, payload }),
  };
}
