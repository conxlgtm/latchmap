import { auditRuleIds } from "@latchmap/core/audit-input";
import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import { severity } from "./ci-gate.ts";
import type { ResultEnvelope } from "./result-envelope.ts";
import { buckets, invalidArithmetic, reportCode } from "./result-fields.ts";
import { alias, count, coverage, sha256Hex, utc } from "./wire.ts";

const countOrUnknown = count.nullable();
const extent = z
  .strictObject({ min: count, max: count })
  .superRefine(({ min, max }, ctx) => {
    if (min > max) invalidArithmetic(ctx, ["max"]);
  });
const checkKey = {
  rule: z.enum(auditRuleIds),
  revision: alias,
  component: alias.nullable(),
  condition: reportCode,
};
const finding = z.strictObject({
  ...checkKey,
  severity,
  status: z.enum([
    "pass",
    "confirmed-finding",
    "potential-finding",
    "not-evaluated",
    "not-applicable",
  ]),
  disposition: z.enum([
    "evaluated",
    "unresolved",
    "excluded",
    "not-applicable",
  ]),
});
const auditFacts = z.strictObject({
  environment: alias,
  catalog: alias,
  evaluated: count,
  applicableOrUnresolved: count,
  excluded: count,
  checks: z.array(finding),
  expiredWaivers: z.array(
    z.strictObject({
      ...checkKey,
      id: alias,
      owner: alias,
      issue: alias,
      expiresAt: utc,
    }),
  ),
});
const sourceRole = z.strictObject({ role: reportCode, sha256: sha256Hex });
const roster = z.strictObject({
  included: countOrUnknown,
  declared: countOrUnknown,
  omitted: countOrUnknown,
  coverage: coverage.nullable(),
  digest: sha256Hex.nullable(),
});
const results = z.strictObject({
  currentDirect: extent.nullable(),
  evaluatedDirect: extent.nullable(),
  unresolvedAccounts: countOrUnknown,
  directLossUpper: countOrUnknown,
  directLossDenominator: countOrUnknown,
  outcomes: buckets.nullable(),
  credentialRows: countOrUnknown,
  recoveryAttempts: countOrUnknown,
  recoveryPeakAttempts: countOrUnknown,
  recoveryBacklog: countOrUnknown,
});
const replicate = z.strictObject({
  replicate: count.max(127),
  direct: count,
  unresolved: count,
});

export const reportFacts = z
  .strictObject({
    digest: sha256Hex,
    asOf: utc,
    evaluatesAt: utc,
    scope: alias,
    evidence: z.enum(["complete", "partial", "not-applicable"]),
    family: z.enum([
      "assessment",
      "provider-totals",
      "audit",
      "frozen-forecast",
      "synthetic-forecast",
      "experiment",
    ]),
    sourceClass: z.enum(["synthetic", "authorized-export"]).nullable(),
    semanticInputs: z.array(sourceRole).max(512),
    roster,
    results,
    audit: auditFacts.nullable(),
    testEvidence: z
      .strictObject({
        observed: z.literal("untested"),
        targets: z.array(alias).max(64),
      })
      .nullable(),
    simulation: z
      .strictObject({
        gridDigest: sha256Hex,
        basisDigest: sha256Hex,
        strategy: alias,
        strategyDigest: sha256Hex,
        drawDigest: sha256Hex,
        replicates: z.array(replicate).min(1).max(128),
      })
      .nullable(),
  })
  .superRefine((value, ctx) => {
    const { roster, results, simulation, family, audit } = value;
    const included = roster.included;
    if (
      included !== null &&
      roster.declared !== null &&
      (included > roster.declared ||
        roster.omitted !== roster.declared - included)
    )
      invalidArithmetic(ctx, ["roster"]);
    if (roster.declared === null && roster.omitted !== null)
      invalidArithmetic(ctx, ["roster", "omitted"]);
    if (
      included !== null &&
      [
        results.currentDirect?.max,
        results.evaluatedDirect?.max,
        results.unresolvedAccounts,
      ].some((quantity) => quantity != null && quantity > included)
    )
      invalidArithmetic(ctx, ["results"]);
    if (
      results.outcomes !== null &&
      Object.values(results.outcomes).reduce((sum, n) => sum + n, 0) !==
        included
    )
      invalidArithmetic(ctx, ["results", "outcomes"]);
    if (
      (results.directLossUpper === null) !==
        (results.directLossDenominator === null) ||
      (results.directLossUpper !== null &&
        results.directLossDenominator !== null &&
        results.directLossUpper > results.directLossDenominator)
    )
      invalidArithmetic(ctx, ["results", "directLossUpper"]);
    if (
      (simulation !== null) !==
      (family === "frozen-forecast" || family === "synthetic-forecast")
    )
      invalidArithmetic(ctx, ["simulation"]);
    if (
      simulation &&
      (included === null ||
        simulation.replicates.some(
          (row, i) =>
            row.replicate !== i ||
            row.direct > included ||
            row.unresolved > included - row.direct,
        ))
    )
      invalidArithmetic(ctx, ["simulation", "replicates"]);
    if (audit) {
      const keys = new Set<string>();
      let evaluated = 0;
      let unresolved = 0;
      let excluded = 0;
      for (const [i, check] of audit.checks.entries()) {
        const key = auditCheckId(check);
        if (
          keys.has(key) ||
          (check.disposition === "evaluated") !==
            (check.status === "pass" ||
              check.status === "confirmed-finding" ||
              check.status === "potential-finding") ||
          (check.disposition === "not-applicable") !==
            (check.status === "not-applicable")
        )
          invalidArithmetic(ctx, ["audit", "checks", i]);
        keys.add(key);
        if (check.disposition === "evaluated") evaluated++;
        if (check.disposition === "unresolved") unresolved++;
        if (check.disposition === "excluded") excluded++;
      }
      if (
        audit.evaluated !== evaluated ||
        audit.applicableOrUnresolved !== evaluated + unresolved ||
        audit.excluded !== excluded
      )
        invalidArithmetic(ctx, ["audit"]);
    }
    const known = new Set<string>();
    for (const [i, entry] of value.semanticInputs.entries()) {
      if (known.has(entry.role)) invalidArithmetic(ctx, ["semanticInputs", i]);
      known.add(entry.role);
    }
  });

export type ReportFacts = z.output<typeof reportFacts>;
export type FindingFact = z.output<typeof finding>;
export type AuditFacts = z.output<typeof auditFacts>;
type Saved = ResultEnvelope["payload"]["report"];
type Audit = Extract<Saved, { basis: "declared-evidence" }>;

type CheckKey = Pick<
  FindingFact,
  "rule" | "component" | "revision" | "condition"
>;
export function auditCheckId({
  rule,
  revision,
  component,
  condition,
}: CheckKey) {
  return `${rule}/${revision}/${component ?? ""}/${condition}`;
}

function scopedAudit(report: Audit): AuditFacts {
  const { global } = report.coverage;
  return {
    environment: report.environment,
    catalog: report.catalogVersion,
    evaluated: global.evaluated,
    applicableOrUnresolved: global.applicableOrUnresolved,
    excluded: global.excluded,
    checks: report.outcomes.map(
      ({
        rule,
        revision,
        component,
        condition,
        severity,
        status,
        disposition,
      }) => ({
        rule,
        revision,
        component,
        condition,
        severity,
        status,
        disposition,
      }),
    ),
    expiredWaivers: report.expiredWaivers.map(
      ({
        rule,
        revision,
        component,
        condition,
        id,
        owner,
        issue,
        expiresAt,
      }) => ({
        rule,
        revision,
        component,
        condition,
        id,
        owner,
        issue,
        expiresAt,
      }),
    ),
  };
}

const unavailableRoster = {
  included: null,
  declared: null,
  omitted: null,
  coverage: null,
  digest: null,
};
const unavailableResults = {
  currentDirect: null,
  evaluatedDirect: null,
  unresolvedAccounts: null,
  directLossUpper: null,
  directLossDenominator: null,
  outcomes: null,
  credentialRows: null,
  recoveryAttempts: null,
  recoveryPeakAttempts: null,
  recoveryBacklog: null,
};

function point(value: number) {
  return { min: value, max: value };
}

type Forecast = Extract<
  ResultEnvelope["payload"]["report"],
  { kind: "simulation" }
>;
type ForecastView = Forecast["replicates"][number]["views"][number];
type LossScope =
  | { status: "available"; denominator: number; omitted: number }
  | { status: "no-pre-refusal-baseline" | "unknown-roster" };
type WorstForecastDirectLoss =
  | {
      status: "available";
      upper: number;
      denominator: number;
      omitted: number;
      at: string;
      phase: ForecastView["phase"];
      replicate: number;
      end: { upper: number; denominator: number };
    }
  | {
      status: "no-pre-refusal-baseline" | "unknown-roster" | "no-observations";
    };

function forecastLossScope(report: Forecast): LossScope {
  let refusalAt: string | null | undefined;
  if ("example" in report) refusalAt = report.boundary.at;
  else {
    const strategy = report.assumptions.strategy;
    if (strategy.kind === "emergency") refusalAt = strategy.incidentAt;
    else if ("cutoff" in strategy) refusalAt = strategy.cutoff;
  }
  // A baseline already subject to refusal cannot measure losses it already includes.
  if (
    refusalAt != null &&
    Date.parse(refusalAt) <= Date.parse(report.analysis.snapshot)
  )
    return { status: "no-pre-refusal-baseline" };

  if (!("population" in report))
    return { status: "available", denominator: report.accounts, omitted: 0 };
  const { declared, omitted } = report.population;
  return declared === null || omitted === null
    ? { status: "unknown-roster" }
    : { status: "available", denominator: declared, omitted };
}

function transitionLossUpper(view: ForecastView): number {
  const transitions = view.metrics.campaign.baselineTransitions;
  // U can still contain an unknown direct path. Include every plausible loss.
  let upper = 0;
  for (const from of ["T", "O", "U"] as const)
    upper += transitions[from].R + transitions[from].N + transitions[from].U;
  return upper;
}

export function worstForecastDirectLoss(
  report: Forecast,
): WorstForecastDirectLoss {
  const scope = forecastLossScope(report);
  if (scope.status !== "available") return scope;

  let worstView: ForecastView | undefined;
  let worstReplicate = 0;
  let worstUpper = -1;
  let firstIndex = Infinity;
  let endUpper = 0;
  for (const { replicate, views } of report.replicates) {
    for (const [index, view] of views.entries()) {
      const upper = transitionLossUpper(view) + scope.omitted;
      if (index === views.length - 1) endUpper = Math.max(endUpper, upper);
      if (upper < worstUpper || (upper === worstUpper && index >= firstIndex))
        continue;
      worstView = view;
      worstReplicate = replicate;
      worstUpper = upper;
      firstIndex = index;
    }
  }
  if (!worstView) return { status: "no-observations" };
  return {
    status: "available",
    upper: worstUpper,
    denominator: worstView.metrics.included + scope.omitted,
    omitted: scope.omitted,
    at: worstView.at,
    phase: worstView.phase,
    replicate: worstReplicate,
    end: { upper: endUpper, denominator: scope.denominator },
  };
}

export function projectReportFacts(bundle: ResultEnvelope): ReportFacts {
  const {
    payload: { report, provenance },
  } = bundle;
  let inputs = provenance.semanticInputs;
  for (const input of bundle.receipt.rawInputDigests) {
    // The audit reads selected source as bytes. Formatting changes can matter.
    if (!input.role.startsWith("source-")) continue;
    if (inputs === provenance.semanticInputs) inputs = [...inputs];
    inputs.push(input);
  }
  const hash = (role: string) =>
    inputs.find((item) => item.role === role)?.sha256 ?? null;
  const base = {
    digest: bundle.payloadDigest,
    asOf: provenance.evidenceCut,
    evaluatesAt: provenance.evidenceCut,
    evidence: bundle.disposition.evidence,
    semanticInputs: inputs,
    roster: unavailableRoster,
    results: unavailableResults,
    audit: null,
    testEvidence: null,
    simulation: null,
  };
  if (report.basis === "point-in-time-model") {
    const { current, retireNow, population, loss, scopeBounds, integration } =
      report;
    const upper =
      scopeBounds?.newDirectLoss.max === null
        ? null
        : (scopeBounds?.newDirectLoss.max ?? loss.certain + loss.possible);
    return {
      ...base,
      family: "assessment",
      scope: report.scope.rp,
      sourceClass: report.inventorySource,
      semanticInputs: [
        ...inputs,
        {
          role: "evaluated-policy",
          sha256: payloadDigest("comparison", [
            report.cutoff,
            report.policy.retireNow,
          ]),
        },
      ],
      roster: {
        included: population.included,
        declared: population.declared,
        omitted: population.omitted,
        coverage: population.coverage,
        digest: hash("inventory"),
      },
      results: {
        ...unavailableResults,
        currentDirect: point(current.direct.yes),
        evaluatedDirect: point(retireNow.direct.yes),
        unresolvedAccounts: retireNow.buckets.U,
        directLossUpper: upper,
        directLossDenominator:
          upper === null ? null : (population.declared ?? population.included),
        outcomes: retireNow.buckets,
        credentialRows: report.credentials.rows,
      },
      audit:
        integration?.audit.status === "linked"
          ? scopedAudit(integration.audit.report)
          : null,
      testEvidence:
        integration === undefined
          ? null
          : {
              observed: integration.tests.observed,
              targets: integration.tests.targets.map(({ id }) => id),
            },
    };
  }
  if (report.basis === "provider-algorithm-totals")
    return {
      ...base,
      family: "provider-totals",
      scope: report.scope.rp,
      sourceClass: report.inventorySource,
      roster: { ...unavailableRoster, declared: report.population.declared },
      results: {
        ...unavailableResults,
        credentialRows: report.credentials.rows,
      },
    };
  if (report.basis === "declared-evidence")
    return {
      ...base,
      family: "audit",
      evaluatesAt: report.gateAt,
      scope: report.rp,
      sourceClass: null,
      roster:
        report.population === undefined
          ? unavailableRoster
          : {
              included: report.population.included,
              declared: report.population.declared,
              omitted: report.population.omitted,
              coverage: report.population.coverage,
              digest: report.inputDigests.inventory,
            },
      audit: scopedAudit(report),
    };
  const scope = report.scope[0];
  if (scope === undefined)
    throw new TypeError("Saved forecast must have a scope");
  if (report.kind === "simulation-experiment")
    return {
      ...base,
      family: "experiment",
      scope,
      sourceClass: report.sourceClass,
      roster: {
        ...unavailableRoster,
        included: report.accounts,
        digest: report.populationDigest,
      },
    };
  const reference = report.replicates[0];
  if (!reference) throw new TypeError("Saved forecast must have a replicate");
  const frozen = "population" in report;
  const last = reference.views.at(-1);
  if (!last) throw new TypeError("Saved forecast must have a final view");
  const lossScope = forecastLossScope(report);
  const direct = { min: report.accounts, max: 0 };
  let unresolvedAccounts = 0;
  let lossMax = 0;
  let recoveryAttempts: number | null = null;
  let recoveryPeakAttempts: number | null = null;
  let recoveryBacklog: number | null = null;
  const replicates = report.replicates.map(
    ({ replicate, views, recoveryWorkload }) => {
      const end = views.at(-1);
      if (!end) throw new TypeError("Saved forecast must have a final view");
      direct.min = Math.min(direct.min, end.direct.yes);
      direct.max = Math.max(direct.max, end.direct.yes);
      unresolvedAccounts = Math.max(unresolvedAccounts, end.buckets.U);
      if (lossScope.status === "available")
        lossMax = Math.max(lossMax, transitionLossUpper(end));
      if (recoveryWorkload) {
        recoveryAttempts = Math.max(
          recoveryAttempts ?? 0,
          recoveryWorkload.totals.attempts,
        );
        recoveryPeakAttempts = Math.max(
          recoveryPeakAttempts ?? 0,
          recoveryWorkload.peaks.attempts?.count ?? 0,
        );
        const queue = recoveryWorkload.capacity?.days.at(-1)?.carryover;
        if (queue !== undefined)
          recoveryBacklog = Math.max(recoveryBacklog ?? 0, queue);
      }
      return { replicate, direct: end.direct.yes, unresolved: end.buckets.U };
    },
  );
  const lossUpper =
    lossScope.status === "available" ? lossMax + lossScope.omitted : null;
  return {
    ...base,
    family: frozen ? "frozen-forecast" : "synthetic-forecast",
    scope,
    sourceClass: report.sourceClass,
    evaluatesAt: last.evaluatesAt,
    roster: {
      ...unavailableRoster,
      ...(frozen ? report.population : { included: report.accounts }),
      digest: report.populationDigest,
    },
    results: {
      ...unavailableResults,
      evaluatedDirect: direct,
      unresolvedAccounts,
      directLossUpper: lossUpper,
      directLossDenominator:
        lossScope.status === "available" ? lossScope.denominator : null,
      recoveryAttempts,
      recoveryPeakAttempts,
      recoveryBacklog,
    },
    simulation: {
      strategy: report.strategy,
      strategyDigest: payloadDigest(
        "comparison",
        "example" in report
          ? report.boundary
          : [report.assumptions.strategy, report.assumptions.rollout],
      ),
      basisDigest: payloadDigest("comparison", [
        report.policy,
        "example" in report ? null : report.assumptions.capabilities,
      ]),
      gridDigest: payloadDigest("comparison", [
        report.start,
        report.endExclusive,
        reference.views.map(({ at, evaluatesAt, phase }) => [
          at,
          evaluatesAt,
          phase,
        ]),
        reference.goal.denominator,
      ]),
      drawDigest: payloadDigest("comparison", [
        report.seed,
        report.drawVersion,
        report.modelVersion,
        report.replicates.length,
        "example" in report
          ? report.assumptions.profiles
          : [
              report.assumptions.defaultProfile,
              report.assumptions.strata,
              report.assumptions.retry,
              report.assumptions.outages,
              report.assumptions.capacity ?? null,
            ],
      ]),
      replicates,
    },
  };
}
