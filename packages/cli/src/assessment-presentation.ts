import type {
  AssessmentResult,
  AssessmentView,
  Bucket,
  ExactRate,
} from "@latchmap/auditor/public-result";

import { assessmentProviderGaps } from "./provider-workflow.ts";
import type {
  AssessmentIntegration,
  AssessmentNextAction,
  AssessmentReport,
} from "./public-result.ts";

const outcomes = [
  ["T", "Verified target"],
  ["O", "Other direct"],
  ["R", "Recovery only"],
  ["N", "No eligible method"],
  ["U", "Not enough evidence"],
] as const satisfies readonly (readonly [Bucket, string])[];

function nextActions({ retireNow, population, credentials }: AssessmentResult) {
  const { buckets, uncertainty } = retireNow;
  const coverage = population.paths.credentials;
  const actions: AssessmentNextAction[] = [
    {
      group: "recovery-only",
      accounts: buckets.R,
      action: "Plan recovery and a new direct method.",
    },
    {
      group: "missing-direct",
      accounts: uncertainty.directOnly,
      action: "Check which direct methods are eligible.",
    },
    {
      group: "missing-recovery",
      accounts: uncertainty.recoveryOnly,
      action: "Check which recovery methods are eligible.",
    },
    {
      group: "missing-direct-and-recovery",
      accounts: uncertainty.both,
      action: "Check direct and recovery eligibility.",
    },
    {
      group: "missing-credential-lists",
      accounts: coverage.partial + coverage.unknown,
      action: "Request complete credential lists for this scope.",
    },
    {
      group: "unresolved-key-metadata",
      accounts: credentials.accountsWithUnresolvedAlgorithm,
      action: "Check the stored key format and algorithm at the source.",
    },
    {
      group: "no-eligible-method",
      accounts: buckets.N,
      action: "Plan an approved way to restore access.",
    },
  ];
  return actions.filter(({ accounts }) => accounts > 0);
}

function hasEvidenceGaps(view: AssessmentView) {
  return (
    view.direct.unknown > 0 ||
    view.recovery.unknown > 0 ||
    (view.targetCoverage.unknownOutcomes ?? 0) > 0
  );
}

export function assessmentModelIsPartial(result: AssessmentResult): boolean {
  const { population, current, retireNow, credentials } = result;
  return (
    population.coverage !== "complete" ||
    population.declared === null ||
    (population.omitted ?? 0) > 0 ||
    credentials.accountsWithUnresolvedAlgorithm > 0 ||
    Object.values(population.paths).some(
      ({ partial, unknown }) => partial > 0 || unknown > 0,
    ) ||
    hasEvidenceGaps(current) ||
    hasEvidenceGaps(retireNow)
  );
}

export function attachmentEvidenceIsPartial({
  audit,
  forecasts,
  tests,
}: Omit<AssessmentIntegration, "highestPriorityBlocker">): boolean {
  return (
    audit.status === "unmatched" ||
    (audit.status === "linked" &&
      audit.report.disposition.evidence === "partial") ||
    forecasts.some(
      (variant) =>
        variant.status === "unmatched" ||
        variant.report.disposition.evidence === "partial",
    ) ||
    tests.targets.length > 0 ||
    tests.samples.some((sample) => sample.status === "unmatched")
  );
}

function assessmentReport(
  result: AssessmentResult,
  snapshotAgeMs: number | null,
  integration?: AssessmentIntegration,
): AssessmentReport {
  const modelPartial = assessmentModelIsPartial(result);
  const incomplete =
    modelPartial ||
    (integration !== undefined && attachmentEvidenceIsPartial(integration));
  return {
    ...result,
    snapshotAgeMs,
    disposition: {
      execution: "complete",
      evidence: incomplete ? "partial" : "complete",
      decision: "unevaluated",
      gate: "not-requested",
    },
    nextActions: nextActions(result),
    ...(modelPartial ? assessmentProviderGaps(result) : {}),
    ...(integration === undefined ? {} : { integration }),
  };
}

function rate({ numerator, denominator, reason }: ExactRate): string {
  if (denominator === 0) return "not applicable (no accounts)";
  if (reason === "incompatible-baseline-policy")
    return "unavailable (baseline uses different algorithms)";
  return numerator === null || denominator === null
    ? "unavailable"
    : `${numerator}/${denominator}`;
}

function duration(ms: number): string {
  const parts: string[] = [];
  const units = [
    [86_400_000, "d"],
    [3_600_000, "h"],
    [60_000, "m"],
    [1_000, "s"],
    [1, "ms"],
  ] as const;
  for (const [size, unit] of units) {
    const count = Math.floor(ms / size);
    if (count > 0) parts.push(`${count}${unit}`);
    ms %= size;
  }
  return parts.length === 0 ? "0s" : parts.join(" ");
}

function age({ newestMs, oldestMs }: AssessmentResult["verificationAge"]) {
  if (newestMs === null || oldestMs === null) return "no dated records";
  const newest = duration(newestMs);
  return newestMs === oldestMs ? newest : `${newest} to ${duration(oldestMs)}`;
}

function appendRefusals(lines: string[], refused: readonly number[]) {
  let line = "Proposed refusals (algorithm IDs):";
  for (const id of refused) {
    const token = id < 0 ? `${id}` : `+${id}`;
    if (line.length + token.length + 1 > 80) {
      lines.push(line);
      line = " ";
    }
    line += ` ${token}`;
  }
  lines.push(line);
}

function appendIntegration(
  lines: string[],
  { audit, forecasts, tests, highestPriorityBlocker }: AssessmentIntegration,
) {
  if (audit.status === "linked") {
    const { evaluated, applicableOrUnresolved } = audit.report.coverage.global;
    lines.push(
      `Audit ${audit.report.environment}: ${evaluated}/${applicableOrUnresolved} checks evaluated.`,
    );
  } else if (audit.status === "unmatched") {
    lines.push(
      `Unmatched audit ${audit.environment}: ${audit.reasons.join(", ")}.`,
    );
  } else lines.push("Audit: not requested.");
  for (const variant of forecasts) {
    lines.push(
      variant.status === "linked"
        ? `Forecast ${variant.scenario}: linked, modeled only.`
        : `Unmatched forecast ${variant.scenario}: ${variant.reasons.join(", ")}.`,
    );
  }
  lines.push("Observed lab tests: untested.");
  if (tests.targets.length > 0) {
    const { targets } = tests;
    const counts = {
      untested: 0,
      "sample-pass": 0,
      "sample-fail": 0,
      "sample-conflict": 0,
    };
    for (const target of targets) counts[target.state]++;
    lines.push(
      `Synthetic samples: ${counts["sample-pass"]} pass, ${counts["sample-fail"]} fail, ${counts["sample-conflict"]} conflict, ${counts.untested} untested (${targets.length} targets).`,
    );
  }
  const unmatched = tests.samples.filter(
    (sample) => sample.status === "unmatched",
  );
  if (unmatched.length > 0) {
    const reasons = new Set(unmatched.flatMap((sample) => sample.reasons));
    lines.push(
      `Unmatched test samples: ${unmatched.length} (${[...reasons].sort().join(", ")}).`,
    );
  }
  if (highestPriorityBlocker) {
    const blocker = highestPriorityBlocker;
    const label =
      blocker.kind === "audit-finding"
        ? `${blocker.rule} / ${blocker.condition}`
        : blocker.kind === "direct-access-loss"
          ? "confirmed direct-access loss"
          : "missing evidence";
    lines.push(
      `Highest-priority blocker: ${label}.`,
      `Next verification: ${blocker.next}`,
    );
  }
}

function terminal(report: AssessmentReport, color: boolean) {
  const {
    population,
    cutoff,
    current,
    retireNow,
    loss,
    migration,
    credentials,
  } = report;
  const title = "Cutoff assessment";
  const lines = [
    color ? `\x1b[1m${title}\x1b[0m` : title,
    `Snapshot as of: ${report.asOf}`,
    `Snapshot age: ${report.snapshotAgeMs === null ? "not measured (set --reference-time)" : duration(report.snapshotAgeMs)}`,
    `Inventory: ${report.inventorySource === "synthetic" ? "synthetic" : "authorized export"}.`,
    `Relying party: ${report.scope.rp} (${report.scope.mappingRevision}).`,
    `Policy revision at snapshot: ${report.policy.current.revision ?? "none"}; history ${report.policy.current.history}.`,
    `Recorded verification age: ${age(report.verificationAge)}`,
    `Proposed cutoff: ${cutoff.at ?? "no date specified"}`,
  ];
  appendRefusals(lines, cutoff.refused);
  lines.push(
    "Both views use the same snapshot. This model does not authorize a cutoff.",
    "Sign-in refusal is not the same as stopping new registrations.",
    "Recorded evidence does not establish live readiness.",
    "Recovery eligibility does not mean recovery is complete.",
    report.disposition.evidence === "partial"
      ? "Evidence: partial. Missing evidence does not mean loss of access."
      : "Evidence: complete for this model.",
    population.declared === null
      ? `Accounts included: ${population.included} observed (roster size unknown).`
      : `Accounts included: ${population.included} of ${population.declared} on the roster.`,
    `Roster coverage: ${population.coverage}. Other observed RP records excluded: ${population.excludedObserved}.`,
  );
  if (population.omitted)
    lines.push(`Roster accounts not observed: ${population.omitted}`);
  if (report.integration) appendIntegration(lines, report.integration);

  const lists = population.paths.credentials;
  lines.push(
    "",
    "Credential inventory (stored records, not sign-in evidence)",
    `  Credential rows: ${credentials.rows}; source rows: ${credentials.sourceRows}.`,
    `  Accounts with a source: ${credentials.sourceBearingAccounts}; only source on file: ${credentials.sourceOnlyOnFile}; mixed on file: ${credentials.mixedOnFile}.`,
    `  Accounts without credential rows: ${credentials.accountsWithoutRows}; complete empty lists: ${credentials.completeEmptyLists}.`,
    `  Rows with no algorithm ID: ${credentials.unknownAlgorithmRows}; unreadable key: ${credentials.unreadableKeyRows}; unfamiliar ID: ${credentials.unrecognizedAlgorithmRows}.`,
    `  Accounts with partial or unknown credential lists: ${lists.partial + lists.unknown}.`,
    "",
    "Sign-in impact",
    "A stored replacement counts only with qualifying policy and evidence.",
  );

  const countWidth = String(population.included).length;
  const currentWidth = Math.max("Current".length, countWidth);
  const retireWidth = Math.max("Retire now".length, countWidth);
  const row = (
    label: string,
    before: string | number,
    after: string | number,
  ) =>
    `${label.padEnd(19)}  ${String(before).padStart(currentWidth)}  ${String(after).padStart(retireWidth)}`;
  lines.push("", row("Outcome", "Current", "Retire now"));
  for (const [bucket, label] of outcomes)
    lines.push(row(label, current.buckets[bucket], retireNow.buckets[bucket]));
  lines.push(row("Confirmed direct", current.direct.yes, retireNow.direct.yes));
  lines.push(
    row("Recovery eligible", current.recovery.yes, retireNow.recovery.yes),
  );

  const { min, max } = loss.retireNowWithoutDirect;
  const currentTarget = rate(current.targetCoverage);
  const retireTarget = rate(retireNow.targetCoverage);
  lines.push(
    "",
    `Direct losses: ${loss.certain} definite, ${loss.possible} additional possible.`,
    `Already without direct access: ${loss.alreadyWithoutDirect}`,
    `Without direct access if retired now: ${min === max ? min : `${min} to ${max}`}`,
    currentTarget === retireTarget
      ? `Verified target coverage: ${currentTarget} in both views.`
      : `Verified target coverage:\n  Current: ${currentTarget}\n  Retire now: ${retireTarget}`,
    `Observed campaign success: ${rate(migration.campaignSuccess)}`,
  );
  if (loss.possible > 0 || report.scopeBounds !== undefined)
    lines.push("The actual number of direct losses is unknown.");
  if (report.scopeBounds) {
    const { min, max } = report.scopeBounds.newDirectLoss;
    lines.push(
      `Whole scope, new direct losses: at least ${min}; upper bound ${max ?? "unknown"}.`,
    );
  }
  if (migration.campaignSuccess.denominator !== null)
    lines.push(
      "Campaign counts known source accounts without a verified target at baseline.",
    );
  if (migration.unknownEligibility)
    lines.push(`Campaign eligibility unknown: ${migration.unknownEligibility}`);

  if (report.nextActions.length > 0) {
    lines.push("", "Next steps if retired now:");
    for (const { accounts, action } of report.nextActions)
      lines.push(
        `  ${accounts} ${accounts === 1 ? "account" : "accounts"}: ${action}`,
      );
  }
  if (report.providerRequests) {
    lines.push("", "Questions for the provider:");
    for (const { question } of report.providerRequests)
      lines.push(`  ${question}`);
  }
  return `${lines.join("\n")}\n`;
}

export function renderAssessment(
  result: AssessmentResult,
  format: "terminal" | "json",
  color: boolean,
  snapshotAgeMs: number | null,
  integration?: AssessmentIntegration,
): string {
  const report = assessmentReport(result, snapshotAgeMs, integration);
  return format === "json"
    ? `${JSON.stringify(report)}\n`
    : terminal(report, color);
}
