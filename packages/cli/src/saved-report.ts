import {
  decodeDocument,
  type ResultEnvelope,
  type ResultRecipe,
} from "@latchmap/adapters/contracts";
import { readLocalFile } from "@latchmap/adapters/local-files";
import { CliFault } from "./fault.ts";
import type { InventoryLimits } from "./inventory-input.ts";

export async function readSavedArtifact(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
) {
  const bytes = await readLocalFile(name, limits.maxOutputBytes, signal, {
    ownerOnly: true,
  });
  const result = decodeDocument(bytes, {
    maxBytes: limits.maxInputBytes,
    maxInventoryBytes: limits.maxInventoryBytes,
    maxResultBytes: limits.maxOutputBytes,
    maxDepth: limits.maxDepth,
  });
  if (
    result.kind !== "result" &&
    result.kind !== "comparison" &&
    result.kind !== "check-result"
  )
    throw new CliFault(2, "EXPECTED_RESULT_BUNDLE", "/kind");
  return result;
}

export function displayRecipe({
  command,
  arguments: args,
}: ResultRecipe): string {
  const parts = ["latchmap", command];
  for (const arg of args) {
    switch (arg.kind) {
      case "input":
      case "output":
        parts.push(arg.flag, `'<${arg.placeholder}>'`);
        break;
      case "source":
        parts.push(arg.flag, `'${arg.id}=<${arg.placeholder}>'`);
        break;
      case "option":
        if (arg.flag === "--rp" && arg.value.startsWith("-"))
          parts.push(`${arg.flag}=${arg.value}`);
        else {
          parts.push(arg.flag);
          if (arg.value !== null) parts.push(arg.value);
        }
        break;
    }
  }
  return parts.join(" ");
}

export function renderSavedReport(
  bundle: ResultEnvelope,
  format: "terminal" | "json",
  color: boolean,
  detail: boolean,
): string {
  if (format === "json") return `${JSON.stringify(bundle)}\n`;
  const {
    disposition,
    payload: { report, provenance },
  } = bundle;
  const title = `Saved ${report.command} report`;
  const lines = [
    color ? `\x1b[1m${title}\x1b[0m` : title,
    `Evidence cut: ${provenance.evidenceCut}.`,
    `Execution: ${disposition.execution}; evidence: ${disposition.evidence}; decision: ${disposition.decision}; gate: ${disposition.gate}.`,
  ];
  if (disposition.evidence === "partial")
    lines.push("Incomplete evidence. Unknown does not mean zero.");
  if (report.kind === "simulation") {
    lines.push(
      `Scope: ${report.scope.join(", ")}.`,
      `Modeled ${report.strategy}; ${report.replicates.length} replicates.`,
      `${report.start} to ${report.endExclusive} (end excluded).`,
      "population" in report
        ? `${report.accounts} included accounts per replicate; declared roster: ${report.population.declared ?? "unknown"}.`
        : `${report.accounts} modeled accounts per replicate. No organizational roster was supplied.`,
    );
    let min = Infinity;
    let max = 0;
    let unknownMin = Infinity;
    let unknownMax = 0;
    for (const run of report.replicates) {
      const at = run.views.at(-1);
      if (!at) continue;
      min = Math.min(min, at.direct.yes);
      max = Math.max(max, at.direct.yes);
      unknownMin = Math.min(unknownMin, at.direct.unknown);
      unknownMax = Math.max(unknownMax, at.direct.unknown);
      if (detail)
        lines.push(
          `Replicate ${run.replicate}: ${at.at} (${at.phase}); direct ${at.direct.yes}/${report.accounts}, unknown ${at.direct.unknown}.`,
        );
    }
    if (Number.isFinite(min))
      lines.push(
        `Final recorded direct access: ${range(min, max)} of ${report.accounts}; unknown ${range(unknownMin, unknownMax)} (range across replicates).`,
      );
    lines.push("Modeled outcomes do not establish live readiness.");
  } else if (report.kind === "simulation-experiment") {
    lines.push(
      `Scope: ${report.scope.join(", ")}.`,
      `Modeled grid: ${report.grid}.`,
      `${report.runs.completed}/${report.runs.requested} runs complete; ${report.runs.missing} missing; ${report.accounts} accounts per run.`,
      `${report.start} to ${report.endExclusive} (end excluded).`,
    );
    if (detail)
      for (const setting of report.settings)
        lines.push(
          `${setting.id}: ${setting.controlSummary.completed}/${setting.controlSummary.requested} controls complete; paired: ${setting.pairedSummary?.paired ?? "not requested"}.`,
        );
  } else if (report.basis === "provider-algorithm-totals") {
    lines.push(
      `Scope: ${report.scope.rp}.`,
      `${report.credentials.rows} recorded credential rows.`,
      `Declared accounts: ${report.population.declared ?? "unknown"}.`,
      "Direct and recovery outcomes are unavailable. Credential rows are not accounts.",
    );
  } else if (report.basis === "point-in-time-model") {
    const { population, current, retireNow, loss, integration } = report;
    lines.push(
      `Scope: ${report.scope.rp}. Proposed refusal: ${report.cutoff.at ?? "not dated"}.`,
      `Accounts included: ${population.included}; declared ${population.declared ?? "unknown"}; omitted ${population.omitted ?? "unknown"}.`,
      `Direct access: ${current.direct.yes} to ${retireNow.direct.yes} of ${population.included}.`,
      `Confirmed direct losses: ${loss.certain}; additional possible losses: ${loss.possible}.`,
      `Unknown direct: ${current.direct.unknown} before, ${retireNow.direct.unknown} after.`,
      `After refusal: ${retireNow.buckets.R} recovery-only, ${retireNow.buckets.N} no eligible method, ${retireNow.buckets.U} unresolved.`,
      "Eligible recovery is not completed recovery.",
    );
    if (integration) {
      lines.push("Observed lab tests: untested.");
      const blocker = integration.highestPriorityBlocker;
      if (blocker)
        lines.push(
          `Blocker: ${blocker.kind === "audit-finding" ? `${blocker.rule}/${blocker.condition}` : blocker.kind}.`,
        );
    }
    if (detail) {
      for (const reason of retireNow.reasons)
        lines.push(
          `${reason.code}: ${reason.accounts} accounts (${reason.status}).`,
        );
      for (const action of report.nextActions)
        lines.push(`${action.group}: ${action.accounts} accounts.`);
    }
  } else {
    const { evaluated, applicableOrUnresolved } = report.coverage.global;
    const confirmed = report.outcomes.filter(
      ({ status }) => status === "confirmed-finding",
    );
    const potential = report.outcomes.filter(
      ({ status }) => status === "potential-finding",
    );
    lines.push(
      `Scope: ${report.rp}. Environment: ${report.environment}.`,
      `${evaluated}/${applicableOrUnresolved} applicable or unresolved checks evaluated.`,
      `${confirmed.length} confirmed, ${potential.length} potential findings.`,
    );
    for (const finding of detail ? report.outcomes : confirmed.slice(0, 3)) {
      const impact = finding.impact;
      lines.push(
        `${finding.rule}/${finding.condition}: ${finding.status}${impact ? `; ${impact.affected}/${impact.denominator} ${impact.unit}, ${impact.unknown} unknown` : ""}.`,
      );
    }
  }
  if (detail)
    lines.push(
      `Payload SHA-256: ${bundle.payloadDigest}`,
      `Reproduce (replace placeholders): ${displayRecipe(bundle.receipt.recipe)}`,
    );
  return `${lines.join("\n")}\n`;
}

function range(min: number, max: number) {
  return min === max ? String(min) : `${min} to ${max}`;
}
