import type { ResultEnvelope } from "@latchmap/adapters/contracts";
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
    description: ({ buckets: { T, O } }: AssessmentView) =>
      `${T} have a verified target passkey. Another ${O} have a different eligible direct method.`,
    more: ["direct", "Why these accounts can sign in"],
  },
  {
    label: "Needs account recovery",
    count: (view: AssessmentView) => view.buckets.R,
    description: () =>
      "An approved recovery route remains. Eligibility does not show completed recovery.",
    more: ["recovery", "Why these accounts need recovery"],
  },
  {
    label: "No eligible method in these records",
    count: (view: AssessmentView) => view.buckets.N,
    description: () =>
      "The records rule out eligible direct sign-in and recovery in scope.",
    more: ["no-method", "Why no method qualifies"],
  },
  {
    label: "Not enough information",
    count: (view: AssessmentView) => view.buckets.U,
    description: () => "The records leave a sign-in or recovery question open.",
    more: ["unknown", "What the records cannot tell us"],
  },
] as const;

function link([id, label]: Link, from?: string) {
  return `<a${from === undefined ? "" : ` id="${escape(from)}"`} href="#${escape(id)}">${escape(label)}</a>`;
}

function navigation(links: readonly Link[]) {
  return `<nav aria-label="Report sections"><ul>${links.map((item) => `<li>${link(item)}</li>`).join("")}</ul></nav>`;
}

function heading(eyebrow: string, title: string) {
  return `<p class="eyebrow">${escape(eyebrow)}</p><h1>${escape(title)}</h1>`;
}

function evidenceDate(at: string | null) {
  return at === null ? "Not dated" : utcLabel(at);
}

function accountCount(count: number) {
  return `${count} ${count === 1 ? "account" : "accounts"}`;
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
    "How to read this result",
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
      (evidence === "partial"
        ? paragraph("Evidence is incomplete. Unknown does not mean zero.")
        : "") +
      paragraph(
        "This result does not establish live readiness or authorize a policy change.",
      ),
  );
}

function assessmentCards({ retireNow }: Assessment) {
  let out = '<ul class="outcomes" role="list">';
  for (const { label, count, description, more } of outcomes)
    out += `<li class="outcome"><span class="outcome-count">${count(retireNow)}</span><div><p><strong>${label}</strong></p><p class="support">${escape(description(retireNow))}</p>${link(more, `outcome-${more[0]}`)}</div></li>`;
  return `${out}</ul>`;
}

function assessmentNext(report: Assessment) {
  const blocker = report.integration?.highestPriorityBlocker;
  const action = report.nextActions[0];
  const message =
    blocker?.next ??
    (report.loss.certain > 0
      ? "Confirm a qualifying sign-in path for the accounts that would lose direct access. Then repeat the assessment."
      : (action?.action ??
        "Check the saved evidence against your local cutoff criteria before acting."));
  const title =
    blocker?.kind === "audit-finding"
      ? `${blocker.rule} / ${blocker.condition}`
      : report.loss.certain > 0
        ? "Resolve confirmed direct sign-in loss first"
        : "Review the evidence";
  return section(
    "next",
    "What to check next",
    `<div class="callout"><p><strong>${escape(title)}</strong></p>${paragraph(message)}</div>` +
      (report.nextActions.length
        ? list(
            report.nextActions.map(
              ({ accounts, action }) => `${accountCount(accounts)}: ${action}`,
            ),
          )
        : ""),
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
        paragraph(
          `Confirmed direct access lost: ${accountCount(loss.certain)}. Possible additional loss: up to ${accountCount(loss.possible)}. No eligible direct sign-in before refusal: ${accountCount(loss.alreadyWithoutDirect)}.`,
        ),
    ) +
    section(
      "direct",
      "Who has another way in?",
      paragraph(
        `${T} have a verified target passkey. Another ${O} have a different eligible direct method. A stored passkey is not sign-in proof.`,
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
        backToOutcome("direct", "Back to the direct sign-in outcome"),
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
      ["Snapshot age at selected reference time (ms)", report.snapshotAgeMs],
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
  const { scope, cutoff, asOf, retireNow, population } = report;
  const title =
    cutoff.kind === "planned" && cutoff.at !== null
      ? "Who can still sign in after the cutoff?"
      : "Who can still sign in if this method stops working?";
  const header = facts(
    [
      ["Scope", scope.rp],
      ["Records as of", utcLabel(asOf)],
      ["Cutoff", evidenceDate(cutoff.at)],
    ],
    "context",
  );
  const lead = `<p class="headline"><strong>${retireNow.direct.yes}</strong><span>of ${population.included} included accounts can still sign in.</span></p><p class="support">The preview applies refusal to these records. It is not a forecast of access on the cutoff date.</p>`;
  const nav = navigation([
    ["next", "What to check next"],
    ["outcomes", "Compare outcomes"],
    ["evidence", "Evidence"],
    ["reproduce", "How to reproduce this report"],
  ]);
  return (
    header +
    heading("Policy preview", title) +
    lead +
    assessmentCards(report) +
    nav +
    assessmentNext(report) +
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
    header +
    heading(
      "Limited records · Provider totals only",
      "Account impact is not available.",
    ) +
    paragraph(
      "The provider supplied per-algorithm totals, not which accounts hold those credentials. Direct sign-in and recovery outcomes are unavailable. Credential rows are not accounts.",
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
    section(
      "provider-requests",
      "What to request from the provider",
      list(report.providerRequests.map(({ question }) => question)),
    ) +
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
    heading("Limited share copy · Review before sharing", title) +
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
    sample = report.inventorySource === "synthetic";
    body = assessmentLetter(report, status);
  } else if (report.basis === "provider-algorithm-totals") {
    sample = report.inventorySource === "synthetic";
    body = totalsLetter(report, status);
  } else if (report.basis === "declared-evidence") {
    body =
      facts(
        [
          ["Scope", report.rp],
          ["Environment", report.environment],
          ["Evidence cut", utcLabel(report.asOf)],
        ],
        "context",
      ) +
      heading("Declared environment evidence", "Environment audit") +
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
      heading(
        "Forecast under stated assumptions",
        "Modeled sign-in and recovery outcomes",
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
      ? "Confidential · Local report / Sample data"
      : "Confidential · Local report",
    body + reproduce(bundle),
  );
}
