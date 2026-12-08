import type { ResultEnvelope } from "@latchmap/adapters/contracts";
import { assessmentSummary } from "./assessment-summary.ts";
import { accountCount, reportDuration } from "./report-labels.ts";
import { auditDetails, auditLead } from "./report-html-audit.ts";
import {
  experimentDetails,
  simulationDetails,
} from "./report-html-forecast.ts";
import {
  escape,
  facts,
  list,
  paragraph,
  reportDocument,
  section,
  table,
  utcLabel,
  type ReportCell,
  type SavedAggregate,
} from "./report-html-markup.ts";
import { displayRecipe } from "./saved-report.ts";

type Assessment = Extract<SavedAggregate, { basis: "point-in-time-model" }>;
type Totals = Extract<SavedAggregate, { basis: "provider-algorithm-totals" }>;
type AssessmentView = Assessment["retireNow"];
type Link = readonly [id: string, label: string];

const outcomes = [
  {
    label: "Can sign in directly",
    count: (view: AssessmentView) => view.direct.yes,
    more: ["direct", "Verified target and other direct methods"],
  },
  {
    label: "Needs account recovery",
    count: (view: AssessmentView) => view.buckets.R,
    more: ["recovery", "Why these accounts need recovery"],
  },
  {
    label: "No eligible method in these records",
    count: (view: AssessmentView) => view.buckets.N,
    more: ["no-method", "Why no method qualifies"],
  },
  {
    label: "Not enough information",
    count: (view: AssessmentView) => view.buckets.U,
    more: ["unknown", "What the records cannot tell us"],
  },
] as const;

function link([id, label]: Link, from?: string) {
  return `<a${from === undefined ? "" : ` id="${escape(from)}"`} href="#${escape(id)}">${escape(label)}</a>`;
}

function navigation(links: readonly Link[]) {
  return `<nav aria-label="Report sections"><ul>${links.map((item) => `<li>${link(item)}</li>`).join("")}</ul></nav>`;
}

function heading(title: string) {
  return `<h1>${escape(title)}</h1>`;
}

function evidenceDate(at: string | null) {
  return at === null ? "Not dated" : utcLabel(at);
}

function backToOutcome(id: string, label: string) {
  return `<p class="section-return">${link([`outcome-${id}`, label])}</p>`;
}

function policyFacts(
  report: Assessment | Extract<Totals, { command: "assess" }>,
) {
  return facts([
    ["Refused algorithm IDs", report.cutoff.refused.join(", ")],
    ["Current policy revision", report.policy.current.revision],
    ["Refusal policy revision", report.policy.retireNow.revision],
    ["Policy branch", report.policy.retireNow.branch],
    ["Policy history", report.policy.retireNow.history],
  ]);
}

function displayDisposition({
  execution,
  evidence,
  decision,
  gate,
}: ResultEnvelope["disposition"]) {
  return section(
    "status",
    "Run and evidence",
    facts([
      ["Run", execution === "complete" ? "Completed" : "Failed"],
      [
        "Evidence",
        evidence === "partial"
          ? "Partial"
          : evidence === "complete"
            ? "Complete"
            : "Not applicable",
      ],
      ["Decision", decision === "unevaluated" ? "Not evaluated" : decision],
      ["Checks", gate === "not-requested" ? "Not requested" : gate],
    ]) +
      (evidence === "partial" ? paragraph("Unknown does not mean zero.") : "") +
      paragraph(
        "This result does not establish live readiness or authorize a policy change.",
      ),
  );
}

function directComparison({ current, retireNow, population }: Assessment) {
  const row = (label: string, { yes, unknown }: AssessmentView["direct"]) => {
    const { included } = population;
    const track =
      included === 0
        ? ""
        : `<svg aria-hidden="true" class="direct-track" viewBox="0 0 100 6" width="100" height="6" preserveAspectRatio="none"><path d="M0 3H100"/><path class="direct-fill" d="M0 3H${((100 * yes) / included).toFixed(2)}"/></svg>`;
    return `<tr><th scope="row">${escape(label)}</th><td class="number"><div class="measure">${track}<strong>${yes} of ${included}</strong></div></td><td class="number">${unknown}</td></tr>`;
  };
  return section(
    "outcome-direct",
    "Confirmed direct sign-in",
    `<table class="direct-table" aria-labelledby="outcome-direct"><thead><tr><th scope="col">Policy</th><th scope="col" class="number">Can sign in</th><th scope="col" class="number">Direct status unknown</th></tr></thead><tbody>${row("Current policy", current.direct)}${row("With refusal", retireNow.direct)}</tbody></table>`,
  );
}

function assessmentOpening(report: Assessment) {
  const brief = assessmentSummary(report);
  const { finding } = brief;
  let body =
    heading(brief.title) +
    `<p class="proposal">${escape(brief.proposal)}</p>` +
    `<div class="scope">${paragraph(brief.scope)}${paragraph(brief.snapshot)}</div>`;
  if (brief.possibleLoss)
    body += `<p><strong>${escape(brief.possibleLoss)}</strong></p>`;
  if (brief.scopeLoss) body += paragraph(brief.scopeLoss);
  if (finding)
    body += `<p class="notice"><strong>${escape(finding.label)}</strong> ${escape(finding.next)}</p>`;
  body += directComparison(report);
  const actions =
    brief.groups.length > 0
      ? `<ul class="actions" role="list">${brief.groups
          .map(
            ({ accounts, outcome, next }) =>
              `<li><strong>${escape(accountCount(accounts))}</strong><span>${escape(outcome)}</span><span>${escape(next)}</span></li>`,
          )
          .join("")}</ul>`
      : brief.next === undefined
        ? ""
        : paragraph(brief.next);
  if (actions)
    body += section(
      "next",
      brief.groups.length > 0
        ? "What to do for the confirmed losses"
        : "What to check next",
      actions,
    );
  if (brief.existing) body += paragraph(brief.existing);
  if (brief.pending) body += paragraph(brief.pending);
  const notes =
    brief.basis +
    (brief.historyWarning ? ` ${brief.historyWarning}` : "") +
    (brief.recoveryOnly > 0
      ? " Eligible recovery is not completed recovery."
      : "");
  return (
    body +
    `<p class="support">${escape(notes)}</p>` +
    `<p>Counts do not identify accounts. For a known alias, use a private <code>--explain-account</code> trace.</p>`
  );
}

function assessmentClassification(report: Assessment) {
  return report.inventorySource === "synthetic"
    ? "Confidential · Local report · Synthetic sample"
    : "Confidential · Local report";
}

function printOptions(view: "summary" | "full") {
  const print =
    view === "summary"
      ? "This file prints the short summary. Omit <code>--summary</code> to generate the full technical report."
      : "This file prints the full technical report. Add <code>--summary</code> to <code>latchmap report</code> for a shorter copy.";
  return `<p class="print-help">${print} Turn off browser headers and footers to omit local paths. Printing is not redaction.</p>`;
}

export function renderHtmlAssessmentSummary(
  report: Assessment,
  disposition: ResultEnvelope["disposition"],
): string {
  return reportDocument(
    "Cutoff summary",
    assessmentClassification(report),
    assessmentOpening(report) +
      displayDisposition(disposition) +
      printOptions("summary"),
  );
}

function assessmentDetails(report: Assessment) {
  const { current, retireNow, loss, population, transitions } = report;
  const rows: [string, number, number][] = outcomes.map(({ label, count }) => [
    label,
    count(current),
    count(retireNow),
  ]);
  rows.push(["Accounts included", population.included, population.included]);
  const { T, O, R, U } = retireNow.buckets;
  const newNoMethod = transitions.T.N + transitions.O.N + transitions.R.N;
  return (
    section(
      "outcomes",
      "Compare outcomes",
      table(
        "Sign-in outcomes for the same snapshot",
        ["Outcome", "Current policy", "Refusal at snapshot"],
        rows,
        [1, 2],
      ) +
        `<p class="detail-links">${outcomes
          .map(({ more }) =>
            link(more, more[0] === "direct" ? undefined : `outcome-${more[0]}`),
          )
          .join(" ")}</p>` +
        paragraph(
          `Confirmed without direct sign-in before refusal: ${accountCount(loss.alreadyWithoutDirect)}. Without direct sign-in after refusal: ${loss.retireNowWithoutDirect.min === loss.retireNowWithoutDirect.max ? loss.retireNowWithoutDirect.min : `${loss.retireNowWithoutDirect.min} to ${loss.retireNowWithoutDirect.max}`}.`,
        ),
    ) +
    section(
      "direct",
      "Who has another way in?",
      paragraph(
        `${accountCount(T)} ${T === 1 ? "has" : "have"} a verified target passkey. ${accountCount(O)} ${O === 1 ? "has" : "have"} another eligible direct method. A stored passkey is not sign-in proof.`,
      ) +
        (report.migration.baselineAt === null
          ? ""
          : facts([
              ["Campaign baseline", utcLabel(report.migration.baselineAt)],
              [
                "Newly qualified during the campaign",
                report.migration.newlyQualified,
              ],
              ["Previously qualified and retained", report.migration.retained],
            ])) +
        backToOutcome("direct", "Back to confirmed direct sign-in"),
    ) +
    section(
      "recovery",
      "Why recovery is needed",
      paragraph(
        `Approved recovery without an eligible direct method: ${accountCount(R)}. Eligibility does not show completed recovery.`,
      ) + backToOutcome("recovery", "Back to the recovery outcome"),
    ) +
    section(
      "no-method",
      "Why no method qualifies",
      facts([
        ["Previously had an eligible method", newNoMethod],
        ["Already had no eligible method", transitions.N.N],
        ["Earlier outcome unresolved", transitions.U.N],
      ]) + backToOutcome("no-method", "Back to the no eligible method outcome"),
    ) +
    section(
      "unknown",
      "What is still unknown?",
      paragraph(
        `Unresolved outcomes: ${accountCount(U)}. Unknown direct sign-in: ${current.direct.unknown} before refusal and ${retireNow.direct.unknown} after. Unknown recovery after refusal: ${retireNow.recovery.unknown}. These groups can overlap.`,
      ) +
        (report.scopeBounds === undefined
          ? ""
          : facts([
              [
                "Possible new direct losses across declared scope, lower bound",
                report.scopeBounds.newDirectLoss.min,
              ],
              [
                "Possible new direct losses across declared scope, upper bound",
                report.scopeBounds.newDirectLoss.max,
              ],
            ])) +
        backToOutcome("unknown", "Back to the unresolved outcome"),
    )
  );
}

function assessmentEvidence(report: Assessment) {
  const { population, retireNow, providerRequests } = report;
  let html =
    facts([
      ["Coverage of accounts", population.coverage],
      ["Included accounts", population.included],
      ["Declared accounts", population.declared],
      ["Omitted in scope", population.omitted],
      ["Observed but outside scope", population.excludedObserved],
      ["Recorded credential rows", report.credentials.rows],
      [
        "Snapshot age",
        report.snapshotAgeMs === null
          ? null
          : reportDuration(report.snapshotAgeMs),
      ],
      ["Snapshot age (ms)", report.snapshotAgeMs],
      ["Records as of (UTC)", utcLabel(report.asOf)],
      ["Recorded cutoff (UTC)", evidenceDate(report.cutoff.at)],
    ]) +
    policyFacts(report) +
    table(
      "Coverage of sign-in and recovery evidence by accounts",
      ["Records", "Complete", "Partial", "Unknown"],
      [
        [
          "Credential lists",
          population.paths.credentials.complete,
          population.paths.credentials.partial,
          population.paths.credentials.unknown,
        ],
        [
          "Direct alternatives",
          population.paths.alternatives.complete,
          population.paths.alternatives.partial,
          population.paths.alternatives.unknown,
        ],
        [
          "Recovery methods",
          population.paths.recovery.complete,
          population.paths.recovery.partial,
          population.paths.recovery.unknown,
        ],
      ],
      [1, 2, 3],
    );
  if (retireNow.reasons.length)
    html += table(
      "Reasons after refusal; accounts can have more than one reason",
      ["Reason ID", "Status", "Accounts"],
      retireNow.reasons.map(({ code, status, accounts }) => [
        code,
        status,
        accounts,
      ]),
      [2],
    );
  if (providerRequests?.length)
    html += section(
      "requests",
      "What to request from the provider",
      list(providerRequests.map(({ question }) => question)),
      "h3",
    );
  return section("evidence", "Evidence", html);
}

function attachments(integration: Assessment["integration"]) {
  if (!integration) return "";
  const { audit, forecasts, tests } = integration;
  let html = "";
  if (audit.status === "linked")
    html += auditDetails(audit.report, "linked-audit");
  if (audit.status === "unmatched")
    html += section(
      "linked-audit",
      "Unmatched environment audit",
      paragraph(
        "The manifest did not match this assessment. Its sources were not inspected and it supplies no supporting evidence.",
      ) +
        facts([
          ["Environment", audit.environment],
          ["Scope", audit.rp],
          ["Evidence date", utcLabel(audit.asOf)],
          ["Mismatch", audit.reasons.join(", ")],
        ]),
    );
  for (const [i, forecast] of forecasts.entries()) {
    const id = `forecast-${i + 1}`;
    html +=
      forecast.status === "linked"
        ? simulationDetails(forecast.report, id)
        : section(
            id,
            "Unmatched forecast",
            paragraph(
              `Scenario ${forecast.scenario} supplies no supporting evidence: ${forecast.reasons.join(", ")}.`,
            ),
          );
  }
  if (tests.targets.length || tests.samples.length) {
    html += section(
      "tests",
      "Test evidence",
      paragraph(
        "Live lab results: untested. Imported synthetic samples do not establish browser or device support.",
      ) +
        table(
          "Compatibility targets",
          ["Target", "Synthetic sample status"],
          tests.targets.map(({ id, state }) => [id, state]),
        ) +
        (tests.samples.length
          ? table(
              "Imported synthetic test samples",
              [
                "Artifact",
                "Target",
                "Sample outcome",
                "Observed at",
                "Expires",
                "Scope match",
              ],
              tests.samples.map((sample) => [
                sample.artifact,
                sample.target,
                sample.outcome,
                sample.at === null ? null : utcLabel(sample.at),
                sample.expiresAt === null ? null : utcLabel(sample.expiresAt),
                sample.status === "linked"
                  ? "Matched"
                  : sample.reasons.join(", "),
              ]),
            )
          : ""),
    );
  }
  return html;
}

function assessmentLetter(report: Assessment, status: string) {
  return (
    assessmentOpening(report) +
    navigation([
      ["outcomes", "Outcome details"],
      ["evidence", "Evidence"],
      ["reproduce", "Reproduce this report"],
    ]) +
    printOptions("full") +
    status +
    assessmentDetails(report) +
    assessmentEvidence(report) +
    attachments(report.integration)
  );
}

function totalsLetter(report: Totals, status: string) {
  const header = facts(
    [
      ["Scope", report.scope.rp],
      ["Records as of", utcLabel(report.asOf)],
      report.command === "assess"
        ? ["Cutoff", evidenceDate(report.cutoff.at)]
        : ["Scenario", report.scenario],
    ],
    "context",
  );
  const exportFacts = table(
    "Provider credential rows by algorithm",
    ["Algorithm ID", "Credential rows"],
    report.credentials.algorithms.map(({ alg, credentials }) => [
      alg,
      credentials,
    ]),
    [1],
  );
  return (
    heading("Account impact is not available.") +
    paragraph(
      "The provider supplied per-algorithm totals, not which accounts hold those credentials. Direct sign-in and recovery outcomes are unavailable. Credential rows are not accounts.",
    ) +
    header +
    section(
      "provider-requests",
      "What to request from the provider",
      list(report.providerRequests.map(({ question }) => question)),
    ) +
    navigation([
      ["provider-requests", "What to request from the provider"],
      ["reproduce", "How to reproduce this report"],
    ]) +
    section(
      "export",
      "What the export includes",
      exportFacts +
        facts([
          ["Recorded credential rows", report.credentials.rows],
          ["Included accounts", null],
          ["Declared accounts", report.population.declared],
          ["Excluded accounts", null],
        ]),
    ) +
    status +
    (report.command === "assess"
      ? section("policy", "Policy in this preview", policyFacts(report))
      : section(
          "policy",
          "Scenario sent for modeling",
          facts([
            ["Policy branch", report.policy.branch],
            ["Policy history", report.policy.continuity],
            ["Start", utcLabel(report.start)],
            ["End (excluded)", utcLabel(report.endExclusive)],
          ]) +
            paragraph(
              "No timeline ran because the input does not identify accounts.",
            ),
        ))
  );
}

function reproduce(bundle: ResultEnvelope) {
  const { report, provenance } = bundle.payload;
  const versions: [string, ReportCell][] = [
    ["Tool version", provenance.version],
    ["Result schema", bundle.schemaVersion],
    ["Evidence cut", utcLabel(provenance.evidenceCut)],
    ["Ordering", provenance.ordering],
    ["Payload SHA-256", bundle.payloadDigest],
  ];
  if (report.basis === "modeled") {
    versions.push(
      ["Model version", report.modelVersion],
      ["Draw version", report.drawVersion],
    );
    if (report.kind === "simulation")
      versions.push(["Scenario", report.scenario], ["Seed", report.seed]);
    else
      versions.push(
        ["Scenario grid", report.grid],
        ["Seeds", report.seeds.join(", ")],
      );
  }
  if (report.basis === "declared-evidence")
    versions.push(["Audit catalog version", report.catalogVersion]);
  return section(
    "reproduce",
    "How to reproduce this report",
    paragraph(
      "Use the same local files. Replace the placeholders with approved paths. The recipe is text; this document cannot run commands.",
    ) +
      `<pre><code>${escape(displayRecipe(bundle.receipt.recipe))}</code></pre>` +
      facts(versions) +
      table(
        "Semantic input digests",
        ["Input role", "SHA-256"],
        provenance.semanticInputs.map(({ role, sha256 }) => [role, sha256]),
      ) +
      paragraph(
        "The saved JSON keeps the runtime receipt separate. The digest does not establish the origin or truth of the evidence.",
      ),
  );
}

function shareLetter(report: SavedAggregate, threshold: number) {
  const rows =
    report.basis === "point-in-time-model" &&
    report.population.coverage === "complete" &&
    report.population.declared === report.population.included &&
    report.population.omitted === 0
      ? outcomes.map(
          ({ label, count }) => [label, count(report.retireNow)] as const,
        )
      : undefined;
  // Do not publish a total, a neighboring count, or a second marginal table if there is a small cell.
  const show =
    rows !== undefined &&
    rows.some(([, count]) => count > 0) &&
    rows.every(([, count]) => count === 0 || count >= threshold);
  const title = show
    ? "Account outcomes in the cutoff preview"
    : "Account breakdown withheld";
  const content = show
    ? table(
        "Cutoff preview, included accounts only",
        ["Outcome", "Accounts"],
        rows,
        [1],
      ) +
      paragraph(
        "These outcomes come from a policy preview. They do not establish live sign-in or completed recovery.",
      )
    : paragraph(
        "This copy omits the breakdown if the roster is incomplete, the result has no account outcomes, or the counts could reveal a small group.",
      );
  return reportDocument(
    title,
    "Limited share copy",
    heading(title) +
      content +
      section(
        "omitted",
        "What this copy leaves out",
        paragraph(
          "No private labels, exact dates, local references, input hashes, percentages or comparison charts are included.",
        ),
      ) +
      section(
        "review-share",
        "Before sharing",
        paragraph(
          `The reporting threshold is ${threshold}. Have your organization review this copy before sharing. Comparing releases can still reveal information. This copy does not guarantee anonymity.`,
        ),
      ),
  );
}

export function renderHtmlReport(
  bundle: ResultEnvelope,
  shareThreshold: number | undefined,
): string {
  const report = bundle.payload.report;
  if (shareThreshold !== undefined) return shareLetter(report, shareThreshold);
  const status = displayDisposition(bundle.disposition);
  let body: string;
  let sample = false;
  if (report.basis === "point-in-time-model") {
    return reportDocument(
      "Cutoff assessment",
      assessmentClassification(report),
      assessmentLetter(report, status) + reproduce(bundle),
    );
  } else if (report.basis === "provider-algorithm-totals") {
    sample = report.inventorySource === "synthetic";
    body = totalsLetter(report, status);
  } else if (report.basis === "declared-evidence") {
    body =
      heading("Environment audit") +
      auditLead(report) +
      status +
      navigation([
        ["findings", "Inspect findings and coverage"],
        ["reproduce", "How to reproduce this report"],
      ]) +
      auditDetails(report, "findings");
  } else {
    sample = report.sourceClass === "synthetic";
    const scenario =
      report.kind === "simulation" ? report.scenario : report.grid;
    const roster =
      report.kind === "simulation" && "population" in report
        ? "Included accounts per run"
        : "Modeled accounts per run";
    body =
      heading(
        report.kind === "simulation"
          ? "Modeled sign-in and recovery outcomes"
          : "Compare modeled rollout strategies",
      ) +
      facts(
        [
          ["Scenario", scenario],
          ["Scope", report.scope.join(", ")],
          ["Records as of", utcLabel(bundle.payload.provenance.evidenceCut)],
          ["Start", utcLabel(report.start)],
          ["End (excluded)", utcLabel(report.endExclusive)],
          [roster, report.accounts],
        ],
        "context",
      ) +
      paragraph(
        "A forecast does not verify sign-in for an individual or establish outcomes for real users.",
      ) +
      status +
      navigation([
        [
          "timeline",
          report.kind === "simulation"
            ? "Inspect access at each observation"
            : "Inspect the experiment results",
        ],
        ["reproduce", "How to reproduce this report"],
      ]) +
      (report.kind === "simulation"
        ? simulationDetails(report, "timeline")
        : experimentDetails(report, "timeline"));
  }
  return reportDocument(
    "Saved report",
    sample
      ? "Confidential · Local report · Synthetic sample"
      : "Confidential · Local report",
    body + reproduce(bundle),
  );
}
