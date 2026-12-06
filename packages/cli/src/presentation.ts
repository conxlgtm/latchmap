import {
  type DecodedDocument,
  payloadDigest,
  summarizeMarginals,
  validationFacts,
  type ValidationSummary,
} from "@latchmap/adapters/contracts";

type Gate = Extract<DecodedDocument, { kind: "gate" }>;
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

function validation(
  document: DecodedDocument,
  gate: Gate | undefined,
): Validation {
  switch (document.kind) {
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
        conditionCount: document.conditions.length,
      });
    case "scenario":
    case "scenario-grid":
    case "population":
      return withFacts(gate, document.kind, {
        basis: "document-structure",
        semanticDigest: payloadDigest(document.kind, document),
      });
    case "cohort-marginals":
      return withFacts(gate, document.kind, summarizeMarginals(document));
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
  const result = validation(document, gate);
  const { disposition, summary } = result;
  const failedGate = result.disposition.gate === "fail";
  if (format === "json")
    return { text: `${JSON.stringify(result)}\n`, failedGate };
  const lines = [
    color ? `\x1b[1m${result.notice}\x1b[0m` : result.notice,
    `Document: ${result.inputKind}`,
    `Execution: ${disposition.execution}. Evidence: ${disposition.evidence}. Decision: ${disposition.decision}. Gate: ${disposition.gate}.`,
  ];
  if (summary.basis === "manifest-declarations") {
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
