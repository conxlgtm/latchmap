import { auditRuleIds } from "@latchmap/core/audit-input";
import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import { auditReport } from "./result-audit.ts";
import {
  assessmentModelIsPartial,
  attachmentEvidenceIsPartial,
  bucketIds,
  buckets,
  invalidArithmetic,
  reportCode,
  reportText,
  signedCount,
  statuses,
  transitions,
  uncertainty,
} from "./result-fields.ts";
import {
  assessmentCutoff,
  assessmentPolicy,
  assessmentScope,
  checkAssessmentCutoff,
  inventorySource,
  providerRequests,
} from "./result-provider-totals.ts";
import { frozenSimulationReport } from "./result-simulation.ts";
import {
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

export { providerTotalsPayload } from "./result-provider-totals.ts";

const unavailableReasons = [
  "missing-baseline",
  "incompatible-baseline-policy",
] as const;
const rate = z.strictObject({
  numerator: count.nullable(),
  denominator: count.nullable(),
  reason: z.enum([...unavailableReasons, "zero-denominator"]).nullable(),
  unknownOutcomes: count.nullable(),
});
const targetRate = rate.extend({
  basis: z.literal("included-accounts"),
  numerator: count,
  denominator: count,
  reason: z.literal("zero-denominator").nullable(),
  unknownOutcomes: count,
});
const eligibleRate = rate.extend({
  basis: z.literal("known-initially-eligible-source-accounts"),
});
const view = z.strictObject({
  buckets,
  direct: statuses,
  recovery: statuses,
  uncertainty,
  targetCoverage: targetRate,
  reasons: z
    .array(
      z.strictObject({
        code: reportCode,
        status: z.enum(["no", "unknown"]),
        accounts: count.min(1),
      }),
    )
    .max(1024),
});
const byCoverage = z.strictObject({
  complete: count,
  partial: count,
  unknown: count,
});
const population = z.strictObject({
  included: count,
  declared: count.nullable(),
  omitted: count.nullable(),
  excludedObserved: count,
  coverage,
  paths: z.strictObject({
    credentials: byCoverage,
    alternatives: byCoverage,
    recovery: byCoverage,
  }),
});
const actionGroups = [
  "recovery-only",
  "missing-direct",
  "missing-recovery",
  "missing-direct-and-recovery",
  "missing-credential-lists",
  "unresolved-key-metadata",
  "no-eligible-method",
] as const;
const bounds = z.strictObject({ min: count, max: count });
const scopeInterval = bounds.extend({ max: count.nullable() });
const testGap = z.enum([
  "environment-unavailable",
  "scope",
  "snapshot-time",
  "inventory-digest",
  "policy-digest",
  "environment-digest",
  "target-undeclared",
  "test-after-evidence-cut",
  "test-expired",
  "test-too-old",
]);
const sampleFacts = {
  artifact: alias,
  digest: sha256Hex,
  target: alias,
  outcome: z.enum(["passed", "failed", "unrun"]),
  at: utc.nullable(),
  expiresAt: utc.nullable(),
};
const tests = z.strictObject({
  state: z.enum(["untested", "synthetic-fixture"]),
  observed: z.literal("untested"),
  targets: z
    .array(
      z.strictObject({
        id: alias,
        state: z.enum([
          "untested",
          "sample-pass",
          "sample-fail",
          "sample-conflict",
        ]),
      }),
    )
    .max(64),
  samples: z
    .array(
      z.discriminatedUnion("status", [
        z.strictObject({ ...sampleFacts, status: z.literal("linked") }),
        z.strictObject({
          ...sampleFacts,
          status: z.literal("unmatched"),
          reasons: z.array(testGap).min(1).max(testGap.options.length),
        }),
      ]),
    )
    .max(8 * 128),
});
const auditGap = z.enum(["scope", "snapshot-time"]);
const forecastGap = z.enum([
  "scenario-form",
  "scope",
  "snapshot-time",
  "inventory-digest",
  "policy-digest",
  "capabilities-digest",
  "variant-budget",
]);
const integration = z.strictObject({
  inventoryDigest: sha256Hex,
  policyDigest: sha256Hex,
  evidenceCut: utc,
  referenceTime: utc,
  audit: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("not-requested") }),
    z.strictObject({
      status: z.literal("linked"),
      report: auditReport,
      bindingDigest: sha256Hex,
    }),
    z.strictObject({
      status: z.literal("unmatched"),
      environment: alias,
      rp: alias,
      asOf: utc,
      manifestDigest: sha256Hex,
      reasons: z.array(auditGap).min(1).max(auditGap.options.length),
    }),
  ]),
  forecasts: z
    .array(
      z.discriminatedUnion("status", [
        z.strictObject({
          scenario: alias,
          scenarioDigest: sha256Hex,
          status: z.literal("linked"),
          report: frozenSimulationReport,
        }),
        z.strictObject({
          scenario: alias,
          scenarioDigest: sha256Hex,
          status: z.literal("unmatched"),
          reasons: z.array(forecastGap).min(1).max(forecastGap.options.length),
        }),
      ]),
    )
    .max(4),
  tests,
  highestPriorityBlocker: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("audit-finding"),
        rule: z.enum(auditRuleIds),
        condition: reportCode,
        component: alias.nullable(),
        severity: z.enum(["info", "low", "medium", "high", "critical"]),
        next: reportText,
      }),
      z.strictObject({
        kind: z.literal("direct-access-loss"),
        confirmed: count.min(1),
        possibleAdditional: count,
        includedAccounts: count,
        next: reportText,
      }),
      z.strictObject({ kind: z.literal("missing-evidence"), next: reportText }),
    ])
    .nullable(),
});

const assessment = z.strictObject({
  kind: z.literal("result"),
  schemaVersion,
  command: z.literal("assess"),
  basis: z.literal("point-in-time-model"),
  asOf: utc,
  scope: assessmentScope,
  inventorySource,
  verificationAge: z.strictObject({
    newestMs: count.nullable(),
    oldestMs: count.nullable(),
  }),
  cutoff: assessmentCutoff,
  policy: assessmentPolicy,
  population,
  current: view,
  retireNow: view,
  transitions,
  loss: z.strictObject({
    certain: count,
    possible: count,
    alreadyWithoutDirect: count,
    retireNowWithoutDirect: bounds,
  }),
  migration: z.strictObject({
    baselineAt: utc.nullable(),
    baselineAccountsOmitted: count.nullable(),
    newlyQualified: count.nullable(),
    retained: count.nullable(),
    lost: count.nullable(),
    unknownEligibility: count.nullable(),
    campaignSuccess: eligibleRate,
    campaignGainsRetainedUnderRefusal: eligibleRate,
    allInitiallySourceBearing: rate.extend({
      basis: z.literal("known-initially-source-bearing-accounts"),
    }),
    refusalDelta: signedCount,
  }),
  credentials: z.strictObject({
    rows: count,
    sourceRows: count,
    sourceBearingAccounts: count,
    sourceOnlyOnFile: count,
    mixedOnFile: count,
    accountsWithoutRows: count,
    completeEmptyLists: count,
    accountsWithUnresolvedAlgorithm: count,
    unreadableKeyRows: count,
    unrecognizedAlgorithmRows: count,
    unknownAlgorithmRows: count,
    pendingProofRows: count,
  }),
  snapshotAgeMs: count.nullable(),
  nextActions: z
    .array(
      z.strictObject({
        group: z.enum(actionGroups),
        accounts: count.min(1),
        action: reportText,
      }),
    )
    .max(actionGroups.length),
  scopeBounds: z
    .strictObject({
      basis: z.literal("declared-rp-scope"),
      newDirectLoss: scopeInterval,
      withoutDirectAfterRefusal: scopeInterval,
    })
    .optional(),
  providerRequests: providerRequests.optional(),
  integration: integration.optional(),
});

type Assessment = z.output<typeof assessment>;
type Integration = z.output<typeof integration>;
type Rate = z.output<typeof rate>;
type Check = (valid: boolean, ...path: (string | number)[]) => void;

function sum(record: Record<string, number>) {
  let total = 0;
  for (const value of Object.values(record)) total += value;
  return total;
}

function distinct(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function checkView(
  report: Assessment,
  key: "current" | "retireNow",
  check: Check,
) {
  const {
    buckets: b,
    direct,
    recovery,
    uncertainty: u,
    targetCoverage,
    reasons,
  } = report[key];
  const { included } = report.population;
  check(sum(b) === included, key, "buckets");
  check(sum(u) === b.U, key, "uncertainty");
  check(
    direct.yes === b.T + b.O &&
      direct.no === b.R + b.N + u.recoveryOnly &&
      direct.unknown === u.directOnly + u.both,
    key,
    "direct",
  );
  // Recovery is independent of the direct path for T and O accounts.
  check(
    sum(recovery) === included &&
      recovery.unknown >= u.recoveryOnly + u.both &&
      recovery.unknown - u.recoveryOnly - u.both <= direct.yes &&
      recovery.yes >= b.R &&
      recovery.no >= b.N,
    key,
    "recovery",
  );
  check(
    targetCoverage.denominator === included &&
      targetCoverage.numerator === b.T &&
      targetCoverage.unknownOutcomes <= b.O + direct.unknown &&
      targetCoverage.reason === (included === 0 ? "zero-denominator" : null),
    key,
    "targetCoverage",
  );
  check(
    distinct(reasons.map(({ status, code }) => `${status}:${code}`)) &&
      reasons.every(({ accounts }) => accounts <= included),
    key,
    "reasons",
  );
}

function checkTransitions(
  { current, retireNow, transitions: matrix, loss }: Assessment,
  check: Check,
) {
  for (const id of bucketIds) {
    check(sum(matrix[id]) === current.buckets[id], "transitions", id);
    let column = 0;
    for (const from of bucketIds) column += matrix[from][id];
    check(column === retireNow.buckets[id], "transitions", id);
  }
  const afterNo = retireNow.direct.no;
  const afterUnknown = retireNow.direct.unknown;
  check(
    loss.alreadyWithoutDirect === current.direct.no,
    "loss",
    "alreadyWithoutDirect",
  );
  check(
    loss.retireNowWithoutDirect.min === afterNo &&
      loss.retireNowWithoutDirect.max === afterNo + afterUnknown,
    "loss",
    "retireNowWithoutDirect",
  );

  // T and O have direct access. R and N do not. U can be no or unknown.
  const yesToNo = matrix.T.R + matrix.T.N + matrix.O.R + matrix.O.N;
  const yesToU = matrix.T.U + matrix.O.U;
  check(
    loss.certain >= yesToNo + Math.max(0, yesToU - afterUnknown) &&
      loss.certain <=
        yesToNo + Math.min(yesToU, retireNow.uncertainty.recoveryOnly),
    "loss",
    "certain",
  );
  const yesToUnknown = yesToNo + yesToU - loss.certain;
  const uToNo = matrix.U.R + matrix.U.N;
  const uToU = matrix.U.U;
  const remainingNoInU =
    retireNow.uncertainty.recoveryOnly - (loss.certain - yesToNo);
  const unknownToNoMin = Math.max(
    0,
    uToNo +
      Math.max(0, remainingNoInU - matrix.R.U - matrix.N.U) -
      current.uncertainty.recoveryOnly,
  );
  // Unknown to unknown counts only with refusal exposure, which is not in the aggregate.
  const unknownToNonYesMax = Math.min(
    current.direct.unknown,
    uToNo + uToU,
    afterNo + afterUnknown - yesToNo - yesToU,
  );
  check(
    loss.possible >= yesToUnknown + unknownToNoMin &&
      loss.possible <= yesToUnknown + unknownToNonYesMax,
    "loss",
    "possible",
  );
}

function checkMigration(
  { migration: m, asOf, current, retireNow, population: p }: Assessment,
  check: Check,
) {
  check(
    m.refusalDelta === retireNow.buckets.T - current.buckets.T,
    "migration",
    "refusalDelta",
  );
  const {
    campaignSuccess: gains,
    campaignGainsRetainedUnderRefusal: underRefusal,
    allInitiallySourceBearing: bearing,
    baselineAccountsOmitted: omitted,
    newlyQualified: newly,
    retained,
    lost,
    unknownEligibility: unknown,
  } = m;
  if (m.baselineAt === null) {
    check(
      omitted === null &&
        newly === null &&
        retained === null &&
        lost === null &&
        unknown === null &&
        [gains, underRefusal, bearing].every(
          (r) =>
            r.numerator === null &&
            r.denominator === null &&
            r.unknownOutcomes === null &&
            r.reason === gains.reason &&
            r.reason !== null &&
            r.reason !== "zero-denominator",
        ),
      "migration",
    );
    return;
  }
  const available = (
    r: Rate,
  ): r is Rate & {
    numerator: number;
    denominator: number;
    unknownOutcomes: number;
  } =>
    r.numerator !== null &&
    r.denominator !== null &&
    r.unknownOutcomes !== null &&
    r.numerator + r.unknownOutcomes <= r.denominator &&
    r.reason === (r.denominator === 0 ? "zero-denominator" : null);
  if (
    omitted == null ||
    newly == null ||
    retained == null ||
    lost == null ||
    unknown == null ||
    !available(gains) ||
    !available(underRefusal) ||
    !available(bearing)
  ) {
    check(false, "migration");
    return;
  }
  check(
    m.baselineAt <= asOf &&
      (p.coverage !== "complete" || omitted === 0) &&
      (p.omitted === null || omitted <= p.omitted) &&
      Number.isSafeInteger(p.included + omitted),
    "migration",
    "baselineAccountsOmitted",
  );
  check(
    newly + retained <= current.buckets.T &&
      lost <= p.included - current.buckets.T &&
      gains.numerator <= newly &&
      underRefusal.numerator <=
        Math.min(gains.numerator, retireNow.buckets.T) &&
      underRefusal.denominator === gains.denominator &&
      bearing.numerator === gains.numerator &&
      bearing.denominator >= gains.denominator &&
      bearing.unknownOutcomes >= gains.unknownOutcomes &&
      bearing.denominator <= p.included + omitted &&
      gains.denominator + unknown <= p.included + omitted,
    "migration",
  );
}

function checkCredentials(
  { credentials: c, population: p }: Assessment,
  check: Check,
) {
  const withRows = p.included - c.accountsWithoutRows;
  const sketchedSources = c.sourceOnlyOnFile + c.mixedOnFile;
  const unresolvedRows = c.unknownAlgorithmRows + c.unrecognizedAlgorithmRows;
  check(
    withRows >= 0 &&
      withRows <= c.rows &&
      c.sourceBearingAccounts <= withRows &&
      c.sourceBearingAccounts <= c.sourceRows &&
      c.sourceBearingAccounts > 0 === c.sourceRows > 0 &&
      c.sourceRows + c.unknownAlgorithmRows <= c.rows &&
      c.mixedOnFile <= c.rows - c.sourceRows - c.unknownAlgorithmRows &&
      sketchedSources <= c.sourceBearingAccounts &&
      c.sourceBearingAccounts - sketchedSources <=
        c.accountsWithUnresolvedAlgorithm,
    "credentials",
  );
  const complete = p.paths.credentials.complete;
  check(
    c.completeEmptyLists <= Math.min(c.accountsWithoutRows, complete) &&
      c.completeEmptyLists >= c.accountsWithoutRows - (p.included - complete),
    "credentials",
    "completeEmptyLists",
  );
  check(
    c.accountsWithUnresolvedAlgorithm <= Math.min(withRows, unresolvedRows) &&
      c.accountsWithUnresolvedAlgorithm > 0 === unresolvedRows > 0 &&
      c.unreadableKeyRows <= c.rows &&
      c.unrecognizedAlgorithmRows <= c.rows &&
      c.pendingProofRows <= c.rows,
    "credentials",
  );
}

function checkTests(
  { tests, audit, evidenceCut, referenceTime }: Integration,
  check: Check,
) {
  const targets = new Map(tests.targets.map(({ id, state }) => [id, state]));
  check(
    targets.size === tests.targets.length &&
      (audit.status === "linked" || targets.size === 0),
    "integration",
    "tests",
    "targets",
  );
  const byDigest = new Map<
    string,
    { artifact: string; targets: Set<string> }
  >();
  const outcomes = new Map<string, number>();
  for (const [i, sample] of tests.samples.entries()) {
    const { at, expiresAt, outcome } = sample;
    const path = ["integration", "tests", "samples", i] as const;
    check(
      outcome === "unrun"
        ? at === null && expiresAt === null
        : at !== null && expiresAt !== null && expiresAt > at,
      ...path,
    );
    let artifact = byDigest.get(sample.digest);
    if (!artifact) {
      artifact = { artifact: sample.artifact, targets: new Set() };
      byDigest.set(sample.digest, artifact);
    }
    check(
      artifact.artifact === sample.artifact &&
        !artifact.targets.has(sample.target),
      ...path,
    );
    artifact.targets.add(sample.target);
    const linkedAudit = audit.status === "linked";
    const declared = targets.has(sample.target);
    const afterCut = at !== null && at > evidenceCut;
    const expired = expiresAt !== null && expiresAt <= referenceTime;
    if (sample.status === "linked") {
      check(linkedAudit && declared && !afterCut && !expired, ...path);
      if (outcome !== "unrun")
        outcomes.set(
          sample.target,
          (outcomes.get(sample.target) ?? 0) | (outcome === "passed" ? 1 : 2),
        );
    } else {
      const { reasons } = sample;
      check(
        distinct(reasons) &&
          reasons.includes("environment-unavailable") === !linkedAudit &&
          reasons.includes("target-undeclared") ===
            (linkedAudit && !declared) &&
          reasons.includes("test-after-evidence-cut") === afterCut &&
          reasons.includes("test-expired") === expired &&
          (!reasons.includes("test-too-old") ||
            (linkedAudit && declared && at !== null)) &&
          (!reasons.includes("environment-digest") || linkedAudit),
        ...path,
        "reasons",
      );
    }
  }
  check(
    byDigest.size <= 8 &&
      [...byDigest.values()].every(({ targets }) => targets.size <= 128),
    "integration",
    "tests",
    "samples",
  );
  check(
    tests.state === (outcomes.size === 0 ? "untested" : "synthetic-fixture"),
    "integration",
    "tests",
    "state",
  );
  const states = ["untested", "sample-pass", "sample-fail", "sample-conflict"];
  for (const [i, target] of tests.targets.entries())
    check(
      target.state === states[outcomes.get(target.id) ?? 0],
      "integration",
      "tests",
      "targets",
      i,
      "state",
    );
}

function checkIntegration(report: Assessment, link: Integration, check: Check) {
  const {
    asOf,
    scope: { rp },
    snapshotAgeMs,
    population: p,
    loss,
  } = report;
  const {
    audit,
    forecasts,
    evidenceCut,
    referenceTime,
    inventoryDigest,
    policyDigest,
  } = link;
  check(
    evidenceCut === asOf && p.excludedObserved === 0,
    "integration",
    "evidenceCut",
  );
  check(
    Date.parse(referenceTime) - Date.parse(evidenceCut) ===
      (snapshotAgeMs ?? 0),
    "integration",
    "referenceTime",
  );
  check(
    policyDigest === report.policy.current.digest,
    "integration",
    "policyDigest",
  );
  let capabilitiesDigest: string | null = null;
  if (audit.status === "linked") {
    const { report: nested } = audit;
    const { environment, historyAnchor, capabilities, rules } =
      nested.inputDigests;
    capabilitiesDigest = capabilities;
    check(
      nested.rp === rp &&
        nested.asOf === asOf &&
        nested.gateAt === referenceTime &&
        nested.inputDigests.inventory === inventoryDigest &&
        nested.inputDigests.policy === policyDigest,
      "integration",
      "audit",
      "report",
    );
    if (nested.population !== undefined)
      check(
        nested.population.rp === rp &&
          nested.population.asOf === asOf &&
          nested.population.included === p.included &&
          nested.population.declared === p.declared &&
          nested.population.omitted === p.omitted &&
          nested.population.coverage === p.coverage,
        "integration",
        "audit",
        "report",
        "population",
      );
    check(
      audit.bindingDigest ===
        payloadDigest("environment", {
          environment,
          historyAnchor,
          capabilities,
          rules,
          sources: nested.sources.map((source) => ({
            id: source.id,
            sha256: source.state === "inspected" ? source.sha256 : null,
          })),
        }),
      "integration",
      "audit",
      "bindingDigest",
    );
  } else if (audit.status === "unmatched") {
    check(
      distinct(audit.reasons) &&
        audit.reasons.includes("scope") === (audit.rp !== rp) &&
        audit.reasons.includes("snapshot-time") === (audit.asOf !== asOf),
      "integration",
      "audit",
      "reasons",
    );
  }
  for (const [i, forecast] of forecasts.entries()) {
    if (forecast.status === "unmatched") {
      check(
        distinct(forecast.reasons),
        "integration",
        "forecasts",
        i,
        "reasons",
      );
      continue;
    }
    const { report: nested } = forecast;
    check(
      nested.scenario === forecast.scenario &&
        nested.scenarioDigest === forecast.scenarioDigest &&
        nested.scope.length === 1 &&
        nested.scope[0] === rp &&
        nested.analysis.snapshot === asOf &&
        nested.start === asOf &&
        nested.populationDigest === inventoryDigest &&
        nested.policy.digest === policyDigest &&
        (capabilitiesDigest === null ||
          nested.assumptions.capabilities.initial === capabilitiesDigest) &&
        nested.accounts === p.included &&
        nested.sourceClass === report.inventorySource &&
        nested.replicates.length === 1 &&
        nested.assumptions.limits.replicates === 1 &&
        nested.assumptions.limits.maxExecutedEvents <= 62_500_000 &&
        nested.assumptions.limits.maxWallSeconds <= 900,
      "integration",
      "forecasts",
      i,
      "report",
    );
    const fp = nested.population;
    check(
      fp.included === p.included &&
        fp.declared === p.declared &&
        fp.omitted === p.omitted &&
        fp.coverage === p.coverage,
      "integration",
      "forecasts",
      i,
      "report",
      "population",
    );
  }
  checkTests(link, check);
  const blocker = link.highestPriorityBlocker;
  const findings = audit.status === "linked" ? audit.report.outcomes : [];
  const critical = findings.find(
    ({ severity, status }) =>
      severity === "critical" && status === "confirmed-finding",
  );
  const high = findings.find(
    ({ severity, status }) =>
      severity === "high" && status === "confirmed-finding",
  );
  const finding = critical ?? (loss.certain === 0 ? high : undefined);
  const path = ["integration", "highestPriorityBlocker"] as const;
  if (finding) {
    check(
      blocker?.kind === "audit-finding" &&
        blocker.rule === finding.rule &&
        blocker.component === finding.component &&
        blocker.condition === finding.condition &&
        blocker.severity === finding.severity,
      ...path,
    );
  } else if (loss.certain > 0) {
    check(
      blocker?.kind === "direct-access-loss" &&
        blocker.confirmed === loss.certain &&
        blocker.possibleAdditional === loss.possible &&
        blocker.includedAccounts === p.included,
      ...path,
    );
  } else {
    const partial =
      assessmentModelIsPartial(report) || attachmentEvidenceIsPartial(link);
    check(
      partial ? blocker?.kind === "missing-evidence" : blocker === null,
      ...path,
    );
  }
}

export const assessmentPayload = assessment.superRefine((report, ctx) => {
  const check: Check = (valid, ...path) => {
    if (!valid) invalidArithmetic(ctx, path);
  };
  const {
    population: p,
    verificationAge: age,
    loss,
    current,
    retireNow,
    credentials: c,
  } = report;
  check(
    p.declared === null
      ? p.omitted === null
      : p.omitted !== null &&
          p.excludedObserved === 0 &&
          p.declared === p.included + p.omitted,
    "population",
    "declared",
  );
  check(
    Number.isSafeInteger(p.included + p.excludedObserved) &&
      (p.coverage !== "complete" || p.omitted === null || p.omitted === 0),
    "population",
    "omitted",
  );
  for (const k of ["credentials", "alternatives", "recovery"] as const)
    check(sum(p.paths[k]) === p.included, "population", "paths", k);
  check(
    age.newestMs === null
      ? age.oldestMs === null
      : age.oldestMs !== null && age.newestMs <= age.oldestMs && p.included > 0,
    "verificationAge",
  );
  checkAssessmentCutoff(report.cutoff, report.asOf, ctx);
  checkView(report, "current", check);
  checkView(report, "retireNow", check);
  checkTransitions(report, check);
  checkMigration(report, check);
  checkCredentials(report, check);

  const expectedActions = {
    "recovery-only": retireNow.buckets.R,
    "missing-direct": retireNow.uncertainty.directOnly,
    "missing-recovery": retireNow.uncertainty.recoveryOnly,
    "missing-direct-and-recovery": retireNow.uncertainty.both,
    "missing-credential-lists": p.included - p.paths.credentials.complete,
    "unresolved-key-metadata": c.accountsWithUnresolvedAlgorithm,
    "no-eligible-method": retireNow.buckets.N,
  };
  check(
    distinct(report.nextActions.map(({ group }) => group)) &&
      report.nextActions.length ===
        Object.values(expectedActions).filter((n) => n > 0).length &&
      report.nextActions.every(
        ({ group, accounts }) => accounts === expectedActions[group],
      ),
    "nextActions",
  );

  const rosterMissing = p.omitted !== 0 || p.coverage !== "complete";
  const b = report.scopeBounds;
  check(rosterMissing === (b !== undefined), "scopeBounds");
  if (b) {
    const { min, max } = loss.retireNowWithoutDirect;
    check(
      b.newDirectLoss.min === loss.certain &&
        b.newDirectLoss.max ===
          (p.omitted === null
            ? null
            : loss.certain + loss.possible + p.omitted),
      "scopeBounds",
      "newDirectLoss",
    );
    check(
      b.withoutDirectAfterRefusal.min === min &&
        b.withoutDirectAfterRefusal.max ===
          (p.omitted === null ? null : max + p.omitted),
      "scopeBounds",
      "withoutDirectAfterRefusal",
    );
  }
  const directUnknown =
    current.direct.unknown > 0 || retireNow.direct.unknown > 0;
  const expectedRequests = {
    "account-roster": rosterMissing,
    "credential-mapping":
      p.paths.credentials.complete !== p.included ||
      c.accountsWithUnresolvedAlgorithm > 0,
    "qualifying-sign-in":
      directUnknown ||
      current.targetCoverage.unknownOutcomes > 0 ||
      retireNow.targetCoverage.unknownOutcomes > 0,
    "alternative-methods":
      directUnknown || p.paths.alternatives.complete !== p.included,
    "approved-recovery":
      current.recovery.unknown > 0 ||
      retireNow.recovery.unknown > 0 ||
      p.paths.recovery.complete !== p.included,
  };
  const requests = report.providerRequests ?? [];
  check(
    distinct(requests.map(({ code }) => code)) &&
      requests.length ===
        Object.values(expectedRequests).filter(Boolean).length &&
      requests.every(({ code }) => expectedRequests[code]),
    "providerRequests",
  );
  if (report.integration) checkIntegration(report, report.integration, check);
});
