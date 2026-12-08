import {
  escape,
  facts,
  paragraph,
  section,
  table,
  utcLabel,
} from "./report-html-markup.ts";
import type { ReportCell, SavedAggregate } from "./report-html-markup.ts";

type Audit = Extract<SavedAggregate, { basis: "declared-evidence" }>;
type Outcome = Audit["outcomes"][number];
type Evidence = Outcome["evidence"][number];
type Waiver = Audit["expiredWaivers"][number];
type EvidenceRow = readonly [ReportCell, ReportCell, ReportCell];

const severityRank = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
const statusLabel: Record<Outcome["status"], string> = {
  pass: "Pass",
  "confirmed-finding": "Confirmed finding",
  "potential-finding": "Potential finding",
  "not-evaluated": "Not evaluated",
  "not-applicable": "Not applicable",
};

function checkLabel(
  item: Pick<Outcome, "rule" | "component" | "rp" | "condition">,
): string {
  return `${item.rule} / ${item.component ?? item.rp} / ${item.condition}`;
}

function impactLabel(impact: NonNullable<Outcome["impact"]>): string {
  return `${impact.affected} of ${impact.denominator} ${impact.unit} affected. Impact unknown for ${impact.unknown} ${impact.unit}.`;
}

export function auditLead(report: Audit): string {
  let top: Outcome | undefined;
  for (const item of report.outcomes) {
    if (item.status !== "confirmed-finding") continue;
    if (
      !top ||
      severityRank[item.severity] > severityRank[top.severity] ||
      (item.severity === top.severity &&
        top.waiver?.state === "active" &&
        item.waiver?.state !== "active")
    )
      top = item;
  }

  const scope = paragraph(
    `${report.rp} in ${report.environment}, as of ${utcLabel(report.asOf)}. This audit does not establish live readiness or authorize changes.`,
  );
  const { evaluated, applicableOrUnresolved } = report.coverage.global;
  const coverage = paragraph(
    `The audit evaluated ${evaluated} of ${applicableOrUnresolved} applicable or unresolved checks. Unevaluated checks do not count as passes.`,
  );
  if (!top)
    return "<p><strong>No confirmed finding.</strong></p>" + coverage + scope;
  return (
    `<p><strong>Top confirmed finding: ${escape(checkLabel(top))} (${escape(top.severity)}).</strong> ${escape(top.confidence.reason)}</p>` +
    (top.impact ? paragraph(impactLabel(top.impact)) : "") +
    (top.waiver
      ? paragraph(
          top.waiver.state === "active"
            ? "An active waiver applies to this finding."
            : "The waiver for this finding expired.",
        )
      : "") +
    facts([
      ["Owner role", top.ownerRole],
      ["Next verification", top.retest],
    ]) +
    coverage +
    scope
  );
}

function sizeLabel(
  entry: Extract<
    Evidence,
    { kind: "schema-limit" | "size-observation" | "round-trip-observation" }
  >,
): string {
  return `${entry.component} / ${entry.operation} / ${entry.field}. ${entry.representation}, ${entry.encoding}, ${entry.unit}. ${entry.coverage} coverage. ${entry.provenance.kind} evidence${entry.provenance.version ? `, version ${entry.provenance.version}` : ""}.`;
}

function evidenceRow(entry: Evidence, asOf: string): EvidenceRow {
  switch (entry.kind) {
    case "schema-limit":
      return [
        `Schema limit / ${entry.id}`,
        `${sizeLabel(entry)} Limit: ${entry.limit ?? "Unknown"} (${entry.constraint ?? "constraint not recorded"}, ${entry.boundary} boundary).`,
        utcLabel(entry.provenance.at),
      ];
    case "size-observation":
      return [
        `Size observation / ${entry.id}`,
        `${sizeLabel(entry)} Length: ${entry.length ?? "Unknown"} (${entry.bound === "lower-bound" ? "lower bound" : "measured"}). Algorithm ID: ${entry.alg ?? "Unknown"}.${entry.specimen ? ` Specimen: ${entry.specimen}.` : ""}`,
        utcLabel(entry.provenance.at),
      ];
    case "round-trip-observation":
      return [
        `Round trip / ${entry.id}`,
        `${sizeLabel(entry)} Length before: ${entry.before ?? "Unknown"}. Length after: ${entry.after ?? "Unknown"}. Integrity: ${entry.integrity}. Leading zeros: ${entry.leadingZero}.${entry.specimen ? ` Specimen: ${entry.specimen}.` : ""}`,
        utcLabel(entry.provenance.at),
      ];
    case "source-pattern":
      return [
        "Static source pattern",
        `${entry.pattern}: ${entry.matches} matches, ${entry.uncovered} coverage gaps.`,
        "Not recorded",
      ];
    case "published-size":
      return [
        entry.id,
        `Published size for algorithm ID ${entry.alg}: ${entry.length} ${entry.unit} (${entry.representation}, ${entry.encoding}).`,
        "Not recorded",
      ];
    case "capability-target":
      return [
        `Capability target / ${entry.id}`,
        `Operation: ${entry.operation}. Lane: ${entry.lane}. Algorithm ID: ${entry.alg}. Requires ${entry.required} evidence no older than ${entry.maxAgeMs} ms.`,
        "Not an observation",
      ];
    case "policy-revision":
    case "policy-incident":
      return [
        `${entry.kind === "policy-revision" ? "Policy revision" : "Policy incident"} / ${entry.id}`,
        "Policy effective time",
        utcLabel(entry.effective),
      ];
    case "capability": {
      const age = Date.parse(asOf) - Date.parse(entry.at);
      const ageLabel =
        age < 0 ? "After the audit snapshot." : `Age at snapshot: ${age} ms.`;
      return [
        `Capability evidence / ${entry.id}`,
        `${entry.evidenceClass}. Source alias: ${entry.source}. Qualification: ${entry.qualification ?? "Unknown"}. ${ageLabel}`,
        utcLabel(entry.at),
      ];
    }
    case "inventory-table":
      return ["Imported inventory", entry.id, "See inventory snapshot"];
    case "configuration":
      return [
        `Configuration / ${entry.id}`,
        `${entry.provenance} evidence. ${entry.coverage} coverage.${entry.version ? ` Version: ${entry.version}.` : ""}`,
        utcLabel(entry.at),
      ];
  }
}

function checkDetails(item: Outcome, asOf: string): string {
  const label = checkLabel(item);
  const details: [string, ReportCell][] = [
    [
      "State",
      item.disposition === "excluded"
        ? "Not evaluated (excluded)"
        : statusLabel[item.status],
    ],
    ["Applicability", item.applicability],
    ["Rule revision", item.revision],
    ["Severity", item.severity],
    ["Evidence strength", item.confidence.level],
    ["Reason", item.confidence.reason],
    ["Scope limit", item.limitation],
  ];
  if (item.requiredFacts.length)
    details.push(["Required evidence", item.requiredFacts.join(", ")]);
  if (item.missingReasons.length)
    details.push(["Missing evidence", item.missingReasons.join(", ")]);
  if (item.impact) details.push(["Impact", impactLabel(item.impact)]);
  if (item.waiver)
    details.push(["Waiver", `${item.waiver.id} (${item.waiver.state})`]);
  if (item.status !== "pass" && item.disposition !== "excluded") {
    details.push(
      ["Owner role", item.ownerRole],
      ["Next action", item.remediation],
      ["Retest", item.retest],
    );
  }
  const evidence = item.evidence.length
    ? table(
        `Evidence for ${label}`,
        ["Evidence", "Scope and result", "Evidence date (UTC)"],
        item.evidence.map((entry) => evidenceRow(entry, asOf)),
      )
    : "";
  return `<article><h4>${escape(label)}</h4>${facts(details)}${evidence}</article>`;
}

function waiverTable(caption: string, waivers: readonly Waiver[]): string {
  return table(
    caption,
    ["Waiver", "Check and environment", "Owner", "Issue", "Expiry (UTC)"],
    waivers.map(
      (waiver) =>
        [
          waiver.id,
          `${checkLabel(waiver)} in ${waiver.environment}`,
          waiver.owner,
          waiver.issue,
          utcLabel(waiver.expiresAt),
        ] as const,
    ),
  );
}

export function auditDetails(report: Audit, id: string): string {
  const global = report.coverage.global;
  const counts = (item: typeof global) =>
    [
      item.evaluated,
      item.applicableOrUnresolved,
      item.excluded,
      item.notApplicable,
    ] as const;
  const coverage = table(
    "Audit check counts",
    [
      "Rule",
      "Evaluated",
      "Applicable or unresolved",
      "Excluded",
      "Not applicable",
    ],
    [
      ["All rules", ...counts(global)],
      ...Object.entries(report.coverage.byRule).map(
        ([rule, item]) => [rule, ...counts(item)] as const,
      ),
    ],
    [1, 2, 3, 4],
  );
  const population = report.population;
  const scope =
    facts([
      ["Audit snapshot", utcLabel(report.asOf)],
      ["Waivers checked at", utcLabel(report.gateAt)],
      ["Rule catalog version", report.catalogVersion],
    ]) +
    (population
      ? table(
          "Account inventory at the audit snapshot",
          [
            "Coverage",
            "Included accounts",
            "Declared accounts",
            "Omitted accounts",
          ],
          [
            [
              population.coverage,
              population.included,
              population.declared,
              population.omitted,
            ],
          ],
          [1, 2, 3],
        )
      : paragraph("No account inventory for this audit."));
  const active: Waiver[] = [];
  let checks = "";
  let gaps = "";
  const alternatives: EvidenceRow[] = [];
  for (const item of report.outcomes) {
    if (item.waiver?.state === "active") active.push(item.waiver);
    if (item.disposition === "not-applicable") {
      alternatives.push([
        checkLabel(item),
        item.confidence.reason,
        item.limitation,
      ]);
      continue;
    }
    const details = checkDetails(item, report.asOf);
    if (
      (item.rule === "CAP" || item.rule === "VER") &&
      item.status !== "pass" &&
      item.disposition !== "excluded"
    )
      gaps += details;
    else checks += details;
  }
  const sub = (suffix: string, title: string, content: string) =>
    section(`${id}-${suffix}`, title, content, "h3");
  return section(
    id,
    "Audit details",
    sub("coverage", "Check coverage", scope + coverage) +
      sub(
        "checks",
        "Technical findings and check results",
        checks || paragraph("No other check results."),
      ) +
      sub(
        "capabilities",
        "Capability gaps",
        gaps || paragraph("No capability gaps recorded in the checked scope."),
      ) +
      (alternatives.length
        ? sub(
            "alternatives",
            "Not applicable",
            table(
              "Checks that do not apply",
              ["Check", "Reason", "Scope limit"],
              alternatives,
            ),
          )
        : "") +
      sub(
        "waivers",
        "Waivers",
        (active.length
          ? waiverTable("Active waivers", active)
          : paragraph("No active waivers on findings.")) +
          (report.expiredWaivers.length
            ? waiverTable("Expired waivers", report.expiredWaivers)
            : paragraph("No expired waivers in scope.")),
      ),
  );
}
