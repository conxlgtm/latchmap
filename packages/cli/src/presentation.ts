import type { InventoryData } from "@latchmap/adapters/account-model";
import type { IndexedInventory } from "@latchmap/adapters/indexed-inventory";
import {
  type DecodedDocument,
  inventoryTables,
  normalizeInventory,
  payloadDigest,
  summarizeMarginals,
  summarizeProviderTotals,
  validationFacts,
  type ValidationSummary,
} from "@latchmap/adapters/contracts";
import { CliFault } from "./fault.ts";

type Gate = Exclude<
  Extract<DecodedDocument, { kind: "gate" }>,
  { target: "saved-report" }
>;
type Validation = Extract<DecodedDocument, { kind: "validation" }>;

function withFacts<
  K extends DecodedDocument["kind"],
  S extends ValidationSummary,
>(gate: Gate | undefined, inputKind: K, summary: S) {
  const { disposition, notice, conditions } = validationFacts(
    summary,
    gate?.conditions ?? [],
  );
  return {
    kind: "validation",
    schemaVersion: "1.0",
    disposition,
    inputKind,
    notice,
    summary,
    conditions,
  } as const;
}

function accountPathCoverage({
  accounts,
}: InventoryData): InventoryData["snapshot"]["coverage"]["accounts"] {
  let unknown = false;
  for (const { coverage } of accounts) {
    if (coverage === "inherit") continue;
    if (
      coverage.credentials === "partial" ||
      coverage.alternatives === "partial" ||
      coverage.recovery === "partial"
    )
      return "partial";
    unknown ||=
      coverage.credentials === "unknown" ||
      coverage.alternatives === "unknown" ||
      coverage.recovery === "unknown";
  }
  return unknown ? "unknown" : "complete";
}

function validation(
  document: DecodedDocument,
  gate: Gate | undefined,
): Validation {
  switch (document.kind) {
    case "inventory":
      return withFacts(gate, document.kind, {
        basis: "inventory",
        asOf: document.snapshot.asOf,
        declaredScopes: document.snapshot.scope.length,
        declaredAccountUniverse: document.snapshot.accountUniverse,
        declaredCoverage: document.snapshot.coverage,
        accountPathCoverage: accountPathCoverage(document),
        rows: {
          accounts: document.accounts.length,
          credentials: document.credentials.length,
          methods: document.methods.length,
          evidence: document.evidence.length,
          sessions: document.sessions.length,
        },
        semanticDigest: normalizeInventory(document).digest(),
      });
    case "inventory-manifest":
      return withFacts(gate, document.kind, {
        basis: "manifest-declarations",
        declaredScopes: document.snapshot.scope.length,
        declaredFileCount: Object.keys(document.files).length,
        declaredAccountUniverse: document.snapshot.accountUniverse,
        declaredCoverage: document.snapshot.coverage,
      });
    case "receipt":
      return withFacts(gate, document.kind, {
        basis: "document-structure",
        inputArtifacts: document.inputs.length,
        outputArtifacts: document.outputs.length,
      });
    case "gate":
      return withFacts(gate, document.kind, {
        basis: "document-structure",
        ...("target" in document ? { target: document.target } : {}),
        conditionCount: document.conditions.length,
      });
    case "scenario":
    case "scenario-grid":
    case "population":
    case "environment":
    case "lab-result":
    case "rule-configuration":
      return withFacts(gate, document.kind, {
        basis: "document-structure",
        semanticDigest: payloadDigest(
          document.kind === "rule-configuration" ? "rules" : document.kind,
          document,
        ),
      });
    case "cohort-marginals":
      return withFacts(gate, document.kind, summarizeMarginals(document));
    case "provider-totals":
      return withFacts(gate, document.kind, summarizeProviderTotals(document));
    case "result":
      if (gate !== undefined)
        throw new CliFault(2, "RESULT_GATE_UNAVAILABLE", "/gate");
      return withFacts(undefined, document.kind, {
        basis: "saved-result",
        command: document.payload.report.command,
        payloadDigest: document.payloadDigest,
        savedEvidence: document.disposition.evidence,
      });
    case "comparison":
    case "check-result":
      if (gate !== undefined)
        throw new CliFault(2, "RESULT_GATE_UNAVAILABLE", "/gate");
      return withFacts(undefined, document.kind, {
        basis: "document-structure",
        semanticDigest: document.payloadDigest,
      });
    case "limits":
    case "registry":
    case "capabilities":
    case "policy":
    case "policy-history-anchor":
    case "validation":
      return withFacts(gate, document.kind, { basis: "document-structure" });
  }
}

export function renderValidation(
  document: DecodedDocument,
  gate: Gate | undefined,
  format: "terminal" | "json",
  color: boolean,
) {
  return formatValidation(validation(document, gate), format, color);
}

export async function renderIndexedValidation(
  input: IndexedInventory,
  gate: Gate | undefined,
  format: "terminal" | "json",
  color: boolean,
) {
  const { snapshot } = input.facts;
  return formatValidation(
    withFacts(gate, "inventory", {
      basis: "inventory",
      asOf: snapshot.asOf,
      declaredScopes: snapshot.scope.length,
      declaredAccountUniverse: snapshot.accountUniverse,
      declaredCoverage: snapshot.coverage,
      accountPathCoverage: input.accountPathCoverage,
      rows: input.counts,
      semanticDigest: await input.digest(),
    }),
    format,
    color,
  );
}

function formatValidation(
  result: Validation,
  format: "terminal" | "json",
  color: boolean,
) {
  const { disposition, summary } = result;
  const failedGate = result.disposition.gate === "fail";
  if (format === "json")
    return { text: `${JSON.stringify(result)}\n`, failedGate };
  const lines = [
    color ? `\x1b[1m${result.notice}\x1b[0m` : result.notice,
    `Document: ${result.inputKind}`,
    `Execution: ${disposition.execution}. Evidence: ${disposition.evidence}. Decision: ${disposition.decision}. Gate: ${disposition.gate}.`,
  ];
  if (summary.basis === "inventory") {
    lines.push(
      `Snapshot: ${summary.asOf}. Scopes: ${summary.declaredScopes}. Declared account universe: ${summary.declaredAccountUniverse ?? "unknown"}.`,
      `Account path coverage: ${summary.accountPathCoverage}.`,
    );
    for (const table of inventoryTables)
      lines.push(
        `${table}: ${summary.rows[table]} rows, ${summary.declaredCoverage[table]} declared coverage.`,
      );
    lines.push(`Semantic SHA-256: ${summary.semanticDigest}`);
  } else if (summary.basis === "manifest-declarations") {
    lines.push(
      `Declared scopes: ${summary.declaredScopes}. Declared files: ${summary.declaredFileCount}. Declared account universe: ${summary.declaredAccountUniverse ?? "unknown"}.`,
    );
    for (const [table, coverage] of Object.entries(summary.declaredCoverage))
      lines.push(`Declared coverage (${table}): ${coverage}`);
  } else if (summary.basis === "marginal-bounds") {
    lines.push(`Reported population: ${summary.input.population}.`);
    for (const { id, accounts } of summary.input.marginals)
      lines.push(`${id}: ${accounts}`);
    for (const { left, right, min, max, relation } of summary.pairs)
      lines.push(`${left} / ${right}: overlap ${min} to ${max} (${relation}).`);
  } else if (summary.basis === "provider-totals") {
    lines.push(
      `Reported credentials: ${summary.credentialRows}.`,
      `Declared account universe: ${summary.input.accountUniverse ?? "unknown"}.`,
    );
    for (const { alg, credentials } of summary.input.algorithms) {
      const group = alg === null ? "Unresolved algorithm" : `Algorithm ${alg}`;
      lines.push(`${group}: ${credentials} credentials.`);
    }
    lines.push(`Semantic SHA-256: ${summary.semanticDigest}`);
  } else if (summary.basis === "saved-result") {
    lines.push(
      summary.savedEvidence === "not-applicable"
        ? "Saved evidence: not applicable to this modeled run."
        : `Saved evidence: ${summary.savedEvidence}.`,
    );
    lines.push(
      `Saved command: ${summary.command}. Payload SHA-256: ${summary.payloadDigest}`,
    );
  } else if ("semanticDigest" in summary) {
    lines.push(`Semantic SHA-256: ${summary.semanticDigest}`);
  } else if ("inputArtifacts" in summary) {
    lines.push(
      `Input artifacts: ${summary.inputArtifacts}. Output artifacts: ${summary.outputArtifacts}.`,
    );
  } else if ("conditionCount" in summary) {
    lines.push(`Gate conditions: ${summary.conditionCount}`);
  }
  for (const { metric, verdict, reason } of result.conditions)
    lines.push(`${metric}: ${verdict} (${reason})`);
  return { text: `${lines.join("\n")}\n`, failedGate };
}
