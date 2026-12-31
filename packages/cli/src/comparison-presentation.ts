import type { ReportFacts } from "@latchmap/adapters/contracts";
import type { CheckResult, ComparisonDocument } from "./public-result.ts";
import {
  facts,
  list,
  paragraph,
  reportDocument,
  section,
  table,
  utcLabel,
  type ReportCell,
} from "./report-html-markup.ts";

type Format = "terminal" | "json";
type Comparison = ComparisonDocument["payload"];
type Finding = Comparison["findings"][number];
type Condition = CheckResult["payload"]["conditions"][number];
type InputFamily = ReportFacts["family"];
type MetricRow = readonly [
  label: string,
  before: ReportCell,
  after: ReportCell,
  delta: ReportCell,
];

const comparisonNames: Record<
  Exclude<Comparison["comparability"]["kind"], "changed-population">,
  string
> = {
  "same-population": "Same population",
  "paired-strategies": "Matched strategy replicates",
  "same-scope-audit": "Same audit scope",
  incompatible: "Strict comparison unavailable",
};

function availability(value: ReportCell) {
  return value ?? "Not available";
}
function signed(value: number | null) {
  return value !== null && value > 0 ? `+${value}` : value;
}
function range(
  value: Comparison["before"]["results"]["currentDirect"],
): ReportCell {
  return value === null
    ? null
    : value.min === value.max
      ? value.min
      : `${value.min} to ${value.max}`;
}
function shifts(
  value: NonNullable<Comparison["deltas"]>["currentDirect"] | undefined,
): ReportCell {
  return !value
    ? null
    : value.lower === value.upper
      ? signed(value.lower)
      : `Min ${signed(value.lower)}; max ${signed(value.upper)}`;
}

function comparisonOverview({
  before,
  after,
}: Comparison): readonly MetricRow[] {
  return [
    ["Scope", before.scope, after.scope, null],
    ["Evidence cut", utcLabel(before.asOf), utcLabel(after.asOf), null],
    ["Report basis", before.family, after.family, null],
    [
      "Strategy",
      before.simulation?.strategy ?? null,
      after.simulation?.strategy ?? null,
      null,
    ],
    ["Evidence", before.evidence, after.evidence, null],
    [
      "Evaluation time",
      utcLabel(before.evaluatesAt),
      utcLabel(after.evaluatesAt),
      null,
    ],
    ["Included accounts", before.roster.included, after.roster.included, null],
    ["Declared accounts", before.roster.declared, after.roster.declared, null],
    ["Omitted accounts", before.roster.omitted, after.roster.omitted, null],
    ["Roster coverage", before.roster.coverage, after.roster.coverage, null],
  ];
}

function comparisonMetrics({ before, after, deltas }: Comparison): MetricRow[] {
  const a = before.results;
  const b = after.results;
  const rows: MetricRow[] = [
    [
      "Current confirmed direct sign-in",
      range(a.currentDirect),
      range(b.currentDirect),
      shifts(deltas?.currentDirect),
    ],
    [
      "Evaluated confirmed direct sign-in",
      range(a.evaluatedDirect),
      range(b.evaluatedDirect),
      shifts(deltas?.evaluatedDirect),
    ],
    [
      "Unresolved accounts",
      a.unresolvedAccounts,
      b.unresolvedAccounts,
      signed(deltas?.unresolvedAccounts ?? null),
    ],
    [
      "Direct loss upper bound (accounts)",
      a.directLossUpper,
      b.directLossUpper,
      signed(deltas?.directLossUpper ?? null),
    ],
    [
      "Direct loss denominator (accounts)",
      a.directLossDenominator,
      b.directLossDenominator,
      null,
    ],
    [
      "Credential rows (not accounts)",
      a.credentialRows,
      b.credentialRows,
      signed(deltas?.credentialRows ?? null),
    ],
    [
      "Modeled recovery attempts",
      a.recoveryAttempts,
      b.recoveryAttempts,
      signed(deltas?.recoveryAttempts ?? null),
    ],
    [
      "Peak daily recovery attempts",
      a.recoveryPeakAttempts,
      b.recoveryPeakAttempts,
      signed(deltas?.recoveryPeakAttempts ?? null),
    ],
    [
      "Recovery queue at forecast end (cases)",
      a.recoveryBacklog,
      b.recoveryBacklog,
      signed(deltas?.recoveryBacklog ?? null),
    ],
  ];
  if (a.outcomes !== null || b.outcomes !== null)
    for (const [key, label] of [
      ["T", "Verified target"],
      ["O", "Other direct method"],
      ["R", "Recovery only"],
      ["N", "No eligible method"],
      ["U", "Not enough evidence"],
    ] as const)
      rows.push([
        label,
        a.outcomes?.[key] ?? null,
        b.outcomes?.[key] ?? null,
        signed(deltas?.outcomes?.[key] ?? null),
      ]);
  return rows.filter(
    ([, prior, candidate]) => prior !== null || candidate !== null,
  );
}

function checkIdentity(finding: Finding) {
  const item =
    finding.after ??
    finding.before ??
    finding.afterWaiver ??
    finding.beforeWaiver;
  if (item === null) throw new TypeError("A finding change must name a check");
  return `${item.rule}/${item.revision}/${item.component ?? "scope"}/${item.condition}`;
}

function findingState(item: Finding, side: "before" | "after") {
  const status = item[side];
  const waiver = side === "before" ? item.beforeWaiver : item.afterWaiver;
  if (waiver)
    return `Expired ${utcLabel(waiver.expiresAt)}. Waiver ${waiver.id}. Scope ${waiver.rp}/${waiver.environment}. Owner ${waiver.owner}; issue ${waiver.issue}.`;
  return status ? `${status.status} (${status.severity})` : "No matching check";
}

function changedInputLabel({ before }: Comparison): string {
  return before.family === "assessment"
    ? "Inventory changed"
    : "Population input changed";
}

function comparisonLimits(payload: Comparison): string[] {
  const { reasons } = payload.comparability;
  return reasons.map((reason) =>
    reason === "population-changed" ? changedInputLabel(payload) : reason,
  );
}

function comparisonCountNotice({ comparability }: Comparison): string {
  if (comparability.accounts)
    return "Count differences do not identify individual changes.";
  if (comparability.reasons.includes("population-changed"))
    return "Read the totals side by side. The reports cannot establish whether the same accounts are present.";
  return "Side-by-side account counts do not establish a regression.";
}

function comparisonNotice(payload: Comparison): string {
  const { kind, findings } = payload.comparability;
  const name =
    kind === "changed-population"
      ? changedInputLabel(payload)
      : comparisonNames[kind];
  const findingNotice = findings
    ? "Findings can be compared under this audit scope."
    : "A missing or unevaluated check is not a fixed finding.";
  return `${name}. ${comparisonCountNotice(payload)} ${findingNotice}`;
}

export function renderComparison(
  doc: ComparisonDocument,
  format: Format,
  detail = false,
): string {
  if (format === "json") return `${JSON.stringify(doc)}\n`;
  const payload = doc.payload;
  const lines = ["Saved comparison", "What changed"];
  if (payload.changedInputs.length === 0)
    lines.push("No semantic input changes recorded.");
  for (const { role, before, after } of payload.changedInputs)
    lines.push(
      detail
        ? `${role}: ${before ?? "not supplied"} → ${after ?? "not supplied"}`
        : `${role}: changed`,
    );
  lines.push(comparisonNotice(payload));
  if (payload.comparability.reasons.length)
    lines.push(`Limits: ${comparisonLimits(payload).join(", ")}.`);
  for (const [label, before, after, delta] of [
    ...comparisonOverview(payload),
    ...comparisonMetrics(payload),
  ])
    lines.push(
      `${label}: before ${availability(before)}; after ${availability(after)}${delta === null ? "" : `; difference ${delta}`}.`,
    );
  if (payload.findings.length) {
    lines.push("Audit findings");
    for (const item of payload.findings)
      lines.push(
        `${item.change}: ${checkIdentity(item)}; before ${findingState(item, "before")}; after ${findingState(item, "after")}.`,
      );
  }
  if (detail && payload.deltas?.replicates)
    for (const { replicate, direct, unresolved } of payload.deltas.replicates)
      lines.push(
        `Replicate ${replicate}: direct ${signed(direct)}; unresolved ${signed(unresolved)}.`,
      );
  if (detail)
    lines.push(
      `Baseline result SHA-256: ${payload.before.digest}`,
      `Baseline gate SHA-256: ${payload.baselineDigest}`,
      `Candidate SHA-256: ${payload.after.digest}`,
      `Comparison SHA-256: ${doc.payloadDigest}`,
    );
  return `${lines.join("\n")}\n`;
}

function comparisonHeadline(payload: Comparison): string {
  const { kind, accounts, findings } = payload.comparability;
  if (kind === "paired-strategies")
    return "Modeled outcomes can be compared across matched runs";
  if (accounts) return "Outcome counts can be compared for the same population";
  if (findings) return "Audit findings can be compared within the same scope";
  if (kind === "same-scope-audit")
    return "The audit scope matches, but strict comparison is unavailable";
  if (kind === "changed-population")
    return `${changedInputLabel(payload)}. Strict comparison is unavailable.`;
  return "Strict comparison is unavailable";
}

function comparisonHtml(doc: ComparisonDocument) {
  const { payload } = doc;
  const changes = payload.changedInputs.length
    ? table(
        "Changed semantic inputs",
        ["Input role", "Before SHA-256", "After SHA-256"],
        payload.changedInputs.map(({ role, before, after }) => [
          role,
          before ?? "Not supplied",
          after ?? "Not supplied",
        ]),
      )
    : paragraph("No semantic input changes recorded.");
  const readValues = (rows: Iterable<MetricRow>) =>
    Array.from(
      rows,
      ([label, before, after]): readonly [string, ReportCell, ReportCell] => [
        label,
        before,
        after,
      ],
    );
  const summary = table(
    "Scope and population before and after",
    ["Scope or population measure", "Before", "After"],
    readValues(comparisonOverview(payload)),
  );
  const rows = comparisonMetrics(payload);
  const counts = rows.length
    ? payload.comparability.accounts
      ? table(
          "Comparable account and workload metrics",
          ["Measure", "Before", "After", "Difference"],
          rows.map(([label, before, after, delta]) => [
            label,
            availability(before),
            availability(after),
            availability(delta),
          ]),
          [1, 2, 3],
        )
      : table(
          "Reported counts, not a matched-population difference",
          ["Measure", "Before", "After"],
          readValues(rows),
          [1, 2],
        )
    : paragraph("These results do not supply comparable account outcomes.");
  const deltaRows = payload.deltas?.replicates;
  const paired = deltaRows
    ? section(
        "replicates",
        "Matched replicate counts",
        paragraph(
          "Differences use the same observation grid and draws. They are not paired account transitions.",
        ) +
          table(
            "Aggregate differences by replicate",
            ["Replicate", "Direct sign-in difference", "Unresolved difference"],
            deltaRows.map(({ replicate, direct, unresolved }) => [
              replicate,
              signed(direct),
              signed(unresolved),
            ]),
            [1, 2],
          ),
      )
    : "";
  const findings = payload.findings.length
    ? section(
        "finding-changes",
        "Audit findings",
        table(
          "Finding status before and after",
          ["Rule and condition", "Change", "Before", "After"],
          payload.findings.map((item) => [
            checkIdentity(item),
            item.change,
            findingState(item, "before"),
            findingState(item, "after"),
          ]),
        ),
      )
    : "";
  const reproduce = section(
    "compare-reproduce",
    "How to reproduce this comparison",
    facts([
      ["Baseline result SHA-256", payload.before.digest],
      ["Baseline gate SHA-256", payload.baselineDigest],
      ["Candidate result SHA-256", payload.after.digest],
      ["Comparison SHA-256", doc.payloadDigest],
    ]) +
      "<pre><code>latchmap compare --before &apos;&lt;baseline&gt;&apos; --after &apos;&lt;candidate&gt;&apos; --out &apos;&lt;comparison&gt;&apos;</code></pre>",
  );
  const outcomes =
    section("outcome-counts", "Reported outcomes", counts) + paired;
  return (
    `<h1>${comparisonHeadline(payload)}</h1>` +
    paragraph(comparisonCountNotice(payload)) +
    (payload.comparability.findings
      ? payload.comparability.accounts
        ? paragraph("Findings can be compared under this audit scope.")
        : ""
      : paragraph("A missing or unevaluated check is not a fixed finding.")) +
    section(
      "changed",
      "What changed",
      changes +
        (payload.comparability.reasons.length
          ? list(comparisonLimits(payload))
          : ""),
    ) +
    (payload.comparability.findings && !payload.comparability.accounts
      ? findings + outcomes
      : outcomes + findings) +
    section("scope", "Scope and population", summary) +
    reproduce
  );
}

function valueLabel(value: Condition["actual"]): ReportCell {
  return value !== null && typeof value === "object"
    ? `${value.numerator}/${value.denominator}`
    : typeof value === "boolean"
      ? value
        ? "Yes"
        : "No"
      : value;
}

const checkReasons: Record<Condition["reason"], string> = {
  SATISFIED: "Meets the threshold.",
  THRESHOLD_NOT_MET: "Does not meet the threshold.",
  OBSERVATION_MISSING: "The report does not supply a required value.",
  ZERO_DENOMINATOR: "The denominator is zero; a rate is not available.",
  AUDIT_MISSING: "There is no linked audit for this scope.",
  INCOMPLETE_FINDING_COUNT: "Missing checks make the total unknown.",
  BASELINE_MISSING: "A comparison from the pinned baseline is required.",
  BASELINE_MISMATCH: "The baseline digest does not match the gate.",
  FINDINGS_NOT_COMPARABLE: "The audits do not support a strict comparison.",
  RULE_MISSING: "The required rule is absent.",
  RULE_EXCLUDED: "The required rule was excluded.",
  RULE_UNEVALUATED: "A required check was not evaluated.",
  RULE_NOT_APPLICABLE: "The required rule did not apply in this scope.",
  TEST_TARGET_UNDECLARED: "The report does not declare this test target.",
  TEST_OBSERVATION_MISSING:
    "The required test has no observed result. Synthetic samples do not count.",
};

function limitLabel(condition: Condition["requested"]) {
  const label =
    condition.operator === "lte"
      ? "At most"
      : condition.operator === "gte"
        ? "At least"
        : "Equal to";
  return `${label} ${valueLabel(condition.expected)}`;
}

function measuredLabel(condition: Condition) {
  return condition.lowerBound !== null
    ? `At least ${condition.lowerBound}`
    : (valueLabel(condition.actual) ?? "Not available");
}

const forecastEndMetrics: Partial<
  Record<Condition["requested"]["metric"], true>
> = {
  "direct-loss-upper": true,
  "direct-loss-rate-upper": true,
  "unknown-accounts": true,
  "unknown-rate": true,
};

function conditionLabel(
  { id, metric, ...scope }: Condition["requested"],
  inputFamily?: InputFamily,
) {
  const selected =
    "minimumSeverity" in scope
      ? `, severity ${scope.minimumSeverity} or higher`
      : "rule" in scope
        ? `, rule ${scope.rule}`
        : "target" in scope
          ? `, target ${scope.target}`
          : "";
  const horizon =
    forecastEndMetrics[metric] &&
    (inputFamily === "frozen-forecast" || inputFamily === "synthetic-forecast")
      ? ", at forecast end"
      : "";
  return `${id} (${metric}${selected}${horizon})`;
}

function savedForecastHorizon(
  conditions: readonly Condition[],
): string | undefined {
  return conditions.some(
    ({ requested }) => forecastEndMetrics[requested.metric],
  )
    ? "If the input was a forecast, direct-loss and unresolved-account checks apply at forecast end, not at the worst saved observation."
    : undefined;
}

function gateStatus(doc: CheckResult) {
  return doc.disposition.gate === "pass" ? "Passed" : "Failed";
}

function gateHeading({ disposition }: CheckResult) {
  if (
    disposition.gate === "pass" &&
    disposition.decision === "insufficient-evidence"
  )
    return "Gate passed with insufficient evidence";
  return undefined;
}

export function renderReportCheck(
  doc: CheckResult,
  format: Format,
  detail = false,
  inputFamily?: InputFamily,
): string {
  if (format === "json") return `${JSON.stringify(doc)}\n`;
  const { payload, disposition } = doc;
  const lines = [
    gateHeading(doc) ?? "Requested checks",
    `Run: ${disposition.execution}; evidence: ${disposition.evidence}; decision: ${disposition.decision}; gate: ${gateStatus(doc)}.`,
  ];
  if (payload.expectedBaselineDigest !== null)
    lines.push(
      `Expected baseline SHA-256: ${payload.expectedBaselineDigest}`,
      `Actual baseline SHA-256: ${payload.baselineDigest ?? "not supplied"}`,
    );
  if (payload.baselineReason !== null)
    lines.push(checkReasons[payload.baselineReason]);
  if (payload.safetyBlockers > 0)
    lines.push(`Non-waivable critical findings: ${payload.safetyBlockers}.`);
  for (const condition of payload.conditions)
    lines.push(
      `${conditionLabel(condition.requested, inputFamily)}: ${condition.status}; measured ${measuredLabel(condition)}; ${limitLabel(condition.requested)}. ${condition.reason}: ${checkReasons[condition.reason]}`,
    );
  const horizon =
    inputFamily === undefined
      ? savedForecastHorizon(payload.conditions)
      : undefined;
  if (horizon !== undefined) lines.push(horizon);
  lines.push(
    "A gate does not authorize a cutoff. It does not verify untested environments.",
  );
  if (detail)
    lines.push(
      `Input SHA-256: ${payload.inputDigest}`,
      `Gate SHA-256: ${payload.gateDigest}`,
      `Check SHA-256: ${doc.payloadDigest}`,
    );
  return `${lines.join("\n")}\n`;
}

function checkHtml(doc: CheckResult) {
  const { payload, disposition } = doc;
  const horizon = savedForecastHorizon(payload.conditions);
  return (
    `<h1>${gateHeading(doc) ?? `Gate result: ${gateStatus(doc)}`}</h1>` +
    (payload.safetyBlockers === 0
      ? ""
      : paragraph(
          payload.safetyBlockers === 1
            ? "One confirmed critical finding blocks this gate. It cannot be waived."
            : `${payload.safetyBlockers} confirmed critical findings block this gate. They cannot be waived.`,
        )) +
    (payload.baselineReason === null
      ? ""
      : paragraph(checkReasons[payload.baselineReason])) +
    paragraph(
      "A gate does not authorize a cutoff. It does not verify untested environments.",
    ) +
    facts([
      ["Run", "Completed"],
      ["Evidence", disposition.evidence],
      ["Decision", disposition.decision],
    ]) +
    table(
      "Required conditions",
      ["Condition", "Measured", "Limit", "Verdict and reason"],
      payload.conditions.map((condition) => [
        conditionLabel(condition.requested),
        measuredLabel(condition),
        limitLabel(condition.requested),
        `${condition.status}: ${checkReasons[condition.reason]}`,
      ]),
    ) +
    (horizon === undefined ? "" : paragraph(horizon)) +
    section(
      "check-inputs",
      "Input and gate identity",
      facts([
        ["Input type", payload.inputKind],
        ["Input SHA-256", payload.inputDigest],
        [
          "Expected baseline SHA-256",
          payload.expectedBaselineDigest ?? "Not requested",
        ],
        ["Actual baseline SHA-256", payload.baselineDigest ?? "Not supplied"],
        ["Gate SHA-256", payload.gateDigest],
      ]),
    )
  );
}

export function renderReviewHtml(
  doc: ComparisonDocument | CheckResult,
): string {
  const title =
    doc.kind === "comparison" ? "Compare sign-in evidence" : "Requested checks";
  return reportDocument(
    title,
    "Confidential · Local report",
    doc.kind === "comparison" ? comparisonHtml(doc) : checkHtml(doc),
    "comparison",
  );
}
