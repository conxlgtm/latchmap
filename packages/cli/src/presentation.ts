import type { DecodedDocument } from "@latchmap/adapters/contracts";

type Gate = Extract<DecodedDocument, { kind: "gate" }>;
type Manifest = Extract<DecodedDocument, { kind: "inventory-manifest" }>;
type Coverage = Manifest["snapshot"]["coverage"]["accounts"] | "not-applicable";
type Metric = Gate["conditions"][number]["metric"];

function tableCoverage(manifest: Manifest) {
  const levels = Object.values(manifest.snapshot.coverage);
  if (levels.includes("partial")) return "partial";
  if (levels.includes("unknown")) return "unknown";
  return "complete";
}

function measurement(
  coverage: Coverage,
  accountUniverse: number | null,
  metric: Metric,
) {
  if (coverage === "not-applicable")
    return { actual: "not-applicable", reason: "not-applicable" } as const;
  switch (metric) {
    case "known-account-universe":
      return accountUniverse === null
        ? ({ actual: "unknown", reason: "unknown-account-universe" } as const)
        : ({ actual: true, reason: "known-account-universe" } as const);
    case "complete-coverage":
      if (coverage === "unknown")
        return { actual: "unknown", reason: "unknown-coverage" } as const;
      return coverage === "partial"
        ? ({ actual: false, reason: "partial-coverage" } as const)
        : ({ actual: true, reason: "complete-coverage" } as const);
  }
}

function summarize(document: DecodedDocument) {
  switch (document.kind) {
    case "inventory-manifest":
      return {
        basis: "manifest-declarations",
        declaredScopes: document.snapshot.scope.length,
        declaredFileCount: Object.keys(document.files).length,
        declaredAccountUniverse: document.snapshot.accountUniverse,
        declaredCoverage: document.snapshot.coverage,
      } as const;
    case "receipt":
      return {
        basis: "document-structure",
        inputArtifacts: document.inputs.length,
        outputArtifacts: document.outputs.length,
      } as const;
    case "gate":
      return {
        basis: "document-structure",
        conditionCount: document.conditions.length,
      } as const;
    case "limits":
      return { basis: "document-structure" } as const;
  }
}

export function renderValidation(
  document: DecodedDocument,
  gate: Gate | undefined,
  format: "terminal" | "json",
  color: boolean,
) {
  const manifest =
    document.kind === "inventory-manifest" ? document : undefined;
  const coverage = manifest ? tableCoverage(manifest) : "not-applicable";
  const evidence = !manifest
    ? "not-applicable"
    : manifest.snapshot.accountUniverse !== null && coverage === "complete"
      ? "complete"
      : "partial";
  const conditions = (gate?.conditions ?? []).map((condition) => {
    const observation = measurement(
      coverage,
      manifest?.snapshot.accountUniverse ?? null,
      condition.metric,
    );
    return {
      ...condition,
      ...observation,
      verdict: observation.actual === condition.expected ? "pass" : "fail",
    } as const;
  });
  const notice = !manifest
    ? "Document structure only. Evidence and readiness were not assessed."
    : `${evidence === "partial" ? "Incomplete evidence. " : ""}Manifest declarations only. No table files were opened. Readiness was not assessed.`;
  const result = {
    kind: "validation",
    schemaVersion: "1.0",
    disposition: {
      execution: "complete",
      evidence,
      decision: "unevaluated",
      gate: !gate
        ? "not-requested"
        : conditions.some((condition) => condition.verdict === "fail")
          ? "fail"
          : "pass",
    },
    inputKind: document.kind,
    notice,
    summary: summarize(document),
    conditions,
  } as const;
  const failedGate = result.disposition.gate === "fail";
  if (format === "json")
    return { text: `${JSON.stringify(result)}\n`, failedGate };
  const { disposition, summary } = result;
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
  } else if (summary.inputArtifacts !== undefined) {
    lines.push(
      `Input artifacts: ${summary.inputArtifacts}. Output artifacts: ${summary.outputArtifacts}.`,
    );
  } else if (summary.conditionCount !== undefined) {
    lines.push(`Gate conditions: ${summary.conditionCount}`);
  }
  for (const { metric, verdict, reason } of result.conditions)
    lines.push(`${metric}: ${verdict} (${reason})`);
  return { text: `${lines.join("\n")}\n`, failedGate };
}
