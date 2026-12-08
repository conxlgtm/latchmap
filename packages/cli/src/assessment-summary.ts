import type { AuditOutcome } from "@latchmap/auditor/public-result";
import type { AssessmentBlocker, AssessmentReport } from "./public-result.ts";
import { accountCount, algorithmLabel, reportTime } from "./report-labels.ts";

type AssessmentFacts = Pick<
  AssessmentReport,
  | "scope"
  | "population"
  | "asOf"
  | "inventorySource"
  | "policy"
  | "cutoff"
  | "loss"
  | "transitions"
  | "credentials"
  | "nextActions"
  | "current"
  | "retireNow"
> & {
  readonly scopeBounds?: AssessmentReport["scopeBounds"];
  readonly providerRequests?: AssessmentReport["providerRequests"];
  readonly integration?:
    | {
        readonly highestPriorityBlocker: AssessmentBlocker | null;
        readonly audit:
          | { readonly status: "not-requested" | "unmatched" }
          | {
              readonly status: "linked";
              readonly report: {
                readonly outcomes: readonly Pick<
                  AuditOutcome,
                  "status" | "severity" | "rule" | "condition" | "retest"
                >[];
              };
            };
      }
    | undefined;
};

function policyChange({ kind, refused, at }: AssessmentFacts["cutoff"]) {
  if (refused.length === 0)
    return "No additional algorithm refusal in this comparison.";
  const algorithms = refused.map(algorithmLabel).join(", ");
  const label = kind === "planned" ? "Proposed cutoff" : "Emergency refusal";
  return `${label}: refuse ${algorithms} sign-ins${at === null ? " (no date recorded)" : ` on ${reportTime(at)}`}.`;
}

function auditFinding(integration: AssessmentFacts["integration"]) {
  const blocker = integration?.highestPriorityBlocker;
  if (blocker?.kind === "audit-finding") return blocker;
  const audit = integration?.audit;
  if (audit?.status !== "linked") return undefined;
  const finding = audit.report.outcomes.find(
    ({ status, severity }) =>
      status === "confirmed-finding" &&
      (severity === "critical" || severity === "high"),
  );
  return (
    finding && {
      severity: finding.severity,
      rule: finding.rule,
      condition: finding.condition,
      next: finding.retest,
    }
  );
}

const nextChecks = {
  "account-roster": "Confirm the full account roster for this scope.",
  "credential-mapping":
    "Check incomplete credential lists and algorithm records.",
  "qualifying-sign-in": "Collect dated sign-in proof for eligible methods.",
  "alternative-methods": "Verify independent sign-in alternatives.",
  "approved-recovery": "Check which independent recovery methods are eligible.",
} satisfies Record<
  NonNullable<AssessmentFacts["providerRequests"]>[number]["code"],
  string
>;

type AffectedGroup = {
  accounts: number;
  outcome: string;
  next: string;
};

export function assessmentSummary(report: AssessmentFacts) {
  const { certain, possible } = report.loss;
  const { included, declared, coverage } = report.population;
  const { T, O, N } = report.transitions;
  const noMethod = T.N + O.N;
  const recoveryOnly = T.R + O.R;
  // T/O to R or N always loses direct sign-in. Remaining confirmed losses
  // end in U with no direct method, so only recovery is unknown for them.
  const recoveryUnknown = certain - noMethod - recoveryOnly;
  const groups: AffectedGroup[] = [];
  if (noMethod > 0)
    groups.push({
      accounts: noMethod,
      outcome: "No eligible method would remain.",
      next: "Arrange and test another sign-in method.",
    });
  if (recoveryUnknown > 0)
    groups.push({
      accounts: recoveryUnknown,
      outcome: "Recovery eligibility is unknown.",
      next: "Check which recovery methods still qualify.",
    });
  if (recoveryOnly > 0)
    groups.push({
      accounts: recoveryOnly,
      outcome: "Only recovery would qualify.",
      next: "Confirm the recovery route and plan another sign-in method.",
    });

  const finding = auditFinding(report.integration);
  const roster =
    declared === null
      ? `${accountCount(included)} included; roster size unknown`
      : `${included} of ${declared} roster accounts included`;
  const bounds = report.scopeBounds?.newDirectLoss;
  const scopeLoss =
    bounds === undefined
      ? undefined
      : bounds.max === null
        ? `Across the full scope: at least ${bounds.min} new direct sign-in losses; upper bound unknown.`
        : `Across the full scope: ${bounds.min} to ${bounds.max} new direct sign-in losses are possible.`;
  const request = report.providerRequests?.[0];
  const blocker = report.integration?.highestPriorityBlocker;
  const next =
    groups.length > 0 || finding !== undefined
      ? undefined
      : request
        ? nextChecks[request.code]
        : blocker?.kind === "missing-evidence"
          ? blocker.next
          : (report.nextActions[0]?.action ??
            "Review the scope and sign-in evidence before deciding.");
  const pending = report.credentials.pendingProofRows;
  return {
    title:
      included === 0
        ? "No accounts assessed"
        : certain === 0
          ? "No confirmed direct sign-in losses"
          : `${accountCount(certain)} would lose direct sign-in`,
    proposal: policyChange(report.cutoff),
    scope: `Scope: ${report.scope.rp} · ${roster}${coverage !== "complete" && declared !== null ? ` (${coverage} roster coverage)` : ""}`,
    snapshot: `Records as of ${reportTime(report.asOf)}.`,
    possibleLoss:
      possible === 0
        ? undefined
        : `Up to ${possible} more ${possible === 1 ? "account" : "accounts"} in these records may lose direct sign-in.`,
    scopeLoss,
    finding: finding && {
      label: `${finding.severity === "critical" ? "Critical" : "High-severity"} audit finding: ${finding.rule} / ${finding.condition}.`,
      next: finding.next,
    },
    groups,
    recoveryOnly,
    next,
    existing:
      N.N === 0
        ? undefined
        : `${accountCount(N.N)} already ${N.N === 1 ? "has" : "have"} no eligible method. Track ${N.N === 1 ? "that account" : "those accounts"} separately.`,
    pending:
      pending === 0
        ? undefined
        : `${pending} stored ${pending === 1 ? "passkey still needs" : "passkeys still need"} qualifying sign-in proof.`,
    basis:
      report.policy.retireNow.branch === "alternate-history"
        ? "This comparison uses an alternate policy history on the same account records. It is not a forecast."
        : "Both policies use the same snapshot. This is not a forecast; proof can expire before or at the cutoff.",
    historyWarning:
      report.policy.current.history === "verified" &&
      report.policy.retireNow.history === "verified"
        ? undefined
        : report.policy.current.history === "mismatch" ||
            report.policy.retireNow.history === "mismatch"
          ? "The policy history does not match its recorded anchor."
          : "The policy history is unverified.",
  };
}

export function assessmentLeadLines(
  report: AssessmentFacts,
  color: boolean,
): string[] {
  const brief = assessmentSummary(report);
  const { current, retireNow, population } = report;
  const lines = [
    color ? `\x1b[1m${brief.title}\x1b[0m` : brief.title,
    brief.proposal,
    brief.scope,
    `${brief.snapshot} ${report.inventorySource === "synthetic" ? "Synthetic sample." : "Authorized export."}`,
    `Confirmed direct sign-in: ${current.direct.yes} to ${retireNow.direct.yes} of ${population.included}. Direct status unknown: ${current.direct.unknown} current, ${retireNow.direct.unknown} with refusal.`,
  ];
  if (brief.possibleLoss) lines.push(brief.possibleLoss);
  if (brief.scopeLoss) lines.push(brief.scopeLoss);
  if (brief.finding)
    lines.push(brief.finding.label, `Next: ${brief.finding.next}`);
  if (brief.groups.length > 0) {
    lines.push("Of the confirmed losses:");
    for (const { accounts, outcome, next } of brief.groups)
      lines.push(`  ${accountCount(accounts)}: ${outcome} ${next}`);
    if (brief.recoveryOnly > 0)
      lines.push("Eligible recovery is not completed recovery.");
  }
  if (brief.next) lines.push(`Next: ${brief.next}`);
  if (brief.existing) lines.push(brief.existing);
  if (brief.pending) lines.push(brief.pending);
  if (brief.historyWarning) lines.push(brief.historyWarning);
  lines.push(brief.basis);
  return lines;
}
