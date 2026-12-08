import {
  assessmentModelIsPartial,
  attachmentEvidenceIsPartial,
} from "@latchmap/adapters/contracts";
import type {
  AssessmentResult,
  Bucket,
  ExactRate,
} from "@latchmap/auditor/public-result";

import { assessmentLeadLines } from "./assessment-summary.ts";
import { assessmentProviderGaps } from "./provider-workflow.ts";
import type {
  AssessmentIntegration,
  AssessmentNextAction,
  AssessmentReport,
} from "./public-result.ts";
import { accountCount, reportDuration } from "./report-labels.ts";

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

export function assessmentReport(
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

function age({ newestMs, oldestMs }: AssessmentResult["verificationAge"]) {
  if (newestMs === null || oldestMs === null) return "no dated records";
  const newest = reportDuration(newestMs);
  return newestMs === oldestMs
    ? newest
    : `${newest} to ${reportDuration(oldestMs)}`;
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
    lines.push(
      `Highest-priority blocker (ID): ${highestPriorityBlocker.kind}.`,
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
  const lines = assessmentLeadLines(report, color);
  const { execution, evidence, decision, gate } = report.disposition;
  lines.push(
    `Run: ${execution}; evidence: ${evidence}; decision: ${decision}; gate: ${gate}.`,
    "This result does not establish live readiness or authorize a cutoff.",
    "Counts do not identify accounts. For a known alias, use a private --explain-account trace.",
    "",
    "Snapshot and policy",
    `Snapshot as of (ISO): ${report.asOf}`,
    `Snapshot age: ${report.snapshotAgeMs === null ? "not measured (set --reference-time)" : `${reportDuration(report.snapshotAgeMs)} (${report.snapshotAgeMs} ms)`}`,
    `Mapping revision: ${report.scope.mappingRevision}.`,
    `Policy revision at snapshot: ${report.policy.current.revision ?? "none"}; history ${report.policy.current.history}.`,
    `Refusal policy revision: ${report.policy.retireNow.revision ?? "none"}; history ${report.policy.retireNow.history}.`,
    `Recorded verification age: ${age(report.verificationAge)}`,
    `Proposed cutoff (ISO): ${cutoff.at ?? "no date specified"}`,
  );
  appendRefusals(lines, cutoff.refused);
  lines.push(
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
    `Already without direct access: ${loss.alreadyWithoutDirect}`,
    `Without direct access if retired now: ${min === max ? min : `${min} to ${max}`}`,
    currentTarget === retireTarget
      ? `Verified target coverage: ${currentTarget} in both views.`
      : `Verified target coverage:\n  Current: ${currentTarget}\n  Retire now: ${retireTarget}`,
    `Observed campaign success: ${rate(migration.campaignSuccess)}`,
  );
  if (migration.campaignSuccess.denominator !== null)
    lines.push(
      "Campaign counts known source accounts without a verified target at baseline.",
    );
  if (migration.unknownEligibility)
    lines.push(`Campaign eligibility unknown: ${migration.unknownEligibility}`);

  if (report.nextActions.length > 0) {
    lines.push("", "Evidence and access follow-up (groups can overlap):");
    for (const { accounts, action } of report.nextActions)
      lines.push(`  ${accountCount(accounts)}: ${action}`);
  }
  if (report.providerRequests) {
    lines.push("", "Questions for the provider:");
    for (const { question } of report.providerRequests)
      lines.push(`  ${question}`);
  }
  return `${lines.join("\n")}\n`;
}

export function renderAssessment(
  report: AssessmentReport,
  format: "terminal" | "json",
  color: boolean,
): string {
  return format === "json"
    ? `${JSON.stringify(report)}\n`
    : terminal(report, color);
}
