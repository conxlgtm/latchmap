import {
  ContractError,
  normalizeInventory,
  normalizeUtc,
  payloadDigest,
  policyDigests,
  type InventoryData,
} from "@latchmap/adapters/contracts";
import { withIndexedLocalInventory } from "@latchmap/adapters/indexed-inventory";
import {
  AuditEvaluationError,
  type AuditInput,
  createInventoryAuditAccumulator,
  runAudit,
} from "@latchmap/auditor/audit";
import type { AuditEnvironment } from "@latchmap/core/audit-input";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import type {
  CompiledPolicy,
  HistoryAnchor,
} from "@latchmap/core/policy-types";
import { compilePolicy } from "@latchmap/policy/compile";
import {
  inspectAuditSources,
  type SelectedAuditSource,
} from "./audit-source.ts";
import { readScopedDocument, type ObserveInput } from "./document-input.ts";
import { CliFault } from "./fault.ts";
import { readInventory, type InventoryLimits } from "./inventory-input.ts";
import type { AuditFileReport } from "./public-result.ts";

export interface AuditEvidenceFiles {
  readonly capabilities: string | undefined;
  readonly rules: string | undefined;
  readonly referenceTime: string | undefined;
  readonly sources: readonly SelectedAuditSource[];
}

interface AuditFiles extends AuditEvidenceFiles {
  readonly environment: string;
  readonly inventory: string | undefined;
  readonly policy: string | undefined;
  readonly historyAnchor: string | undefined;
  readonly out: string | undefined;
}

interface AuditInventoryResult {
  readonly facts: NonNullable<AuditInput["inventory"]>;
  readonly readiness: NonNullable<AuditInput["readiness"]>;
  readonly digest: string;
}

type AuditInventoryHeader = Pick<
  InventoryData["snapshot"],
  "asOf" | "accountUniverse" | "coverage"
> & {
  readonly scope: readonly string[];
};

function inventoryFacts(
  snapshot: AuditInventoryHeader,
  included: number,
  scope: { readonly rp: string; readonly asOf: string },
) {
  if (
    snapshot.scope.length !== 1 ||
    snapshot.scope[0] !== scope.rp ||
    snapshot.asOf !== scope.asOf
  )
    throw new CliFault(
      2,
      "AUDIT_INVENTORY_SCOPE_MISMATCH",
      "/inventory/snapshot",
    );
  const declared = snapshot.accountUniverse;
  return {
    rp: scope.rp,
    asOf: snapshot.asOf,
    included,
    declared,
    omitted: declared === null ? null : declared - included,
    coverage: snapshot.coverage.accounts,
  };
}

export function beginInventoryAudit(
  snapshot: AuditInventoryHeader,
  included: number,
  environment: AuditEnvironment,
  policy: CompiledPolicy | undefined,
  useProposedCutoff = false,
) {
  const facts = inventoryFacts(snapshot, included, environment);
  const accumulator = createInventoryAuditAccumulator({
    environment,
    inventory: facts,
    sessionCoverage: snapshot.coverage.sessions,
    useProposedCutoff,
    ...(policy === undefined ? {} : { policy }),
  });
  return { facts, accumulator };
}

async function readAuditInventory(
  files: AuditFiles,
  environment: AuditEnvironment,
  policy: CompiledPolicy | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  if (files.inventory === undefined) return undefined;
  const indexed = await withIndexedLocalInventory(
    files.inventory,
    limits,
    signal,
    async (data) => {
      const { facts, accumulator } = beginInventoryAudit(
        data.facts.snapshot,
        data.facts.observedAccounts,
        environment,
        policy,
      );
      const evidence = data.evidenceFor(environment.rp);
      for await (const bundle of data.accounts())
        accumulator.count(bundle, evidence);
      return {
        facts,
        readiness: accumulator.finish(),
        digest: await data.digest(),
      };
    },
    files.out,
  );
  if (indexed !== undefined) return indexed.value;
  const data = await readInventory(
    files.inventory,
    limits,
    signal,
    observe && { onBytes: (bytes) => observe("inventory", bytes) },
  );
  const { facts, accumulator } = beginInventoryAudit(
    data.snapshot,
    data.accounts.length,
    environment,
    policy,
  );
  const digest = normalizeInventory(data).digest();
  const graph = takeAccountBundles(data);
  const evidence = new Map<string, (typeof graph.evidence)[number]>();
  for (const row of graph.evidence)
    if (row.scope.rp === environment.rp) evidence.set(row.id, row);
  for (const bundle of graph.accounts) accumulator.count(bundle, evidence);
  return { facts, readiness: accumulator.finish(), digest };
}

export async function readAuditEnvironment(
  name: string,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  const environment = await readScopedDocument(
    name,
    "/environment",
    limits,
    signal,
    observe,
  );
  if (environment.kind !== "environment")
    throw new CliFault(2, "EXPECTED_ENVIRONMENT", "/environment/kind");
  return environment;
}

export async function readPolicyHistoryAnchor(
  name: string | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  if (name === undefined) return undefined;
  const historyAnchor = await readScopedDocument(
    name,
    "/history-anchor",
    limits,
    signal,
    observe,
  );
  if (historyAnchor.kind !== "policy-history-anchor")
    throw new CliFault(2, "EXPECTED_HISTORY_ANCHOR", "/history-anchor/kind");
  return historyAnchor;
}

export async function readAuditDocuments(
  files: AuditEvidenceFiles,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  const configuration =
    files.rules === undefined
      ? undefined
      : await readScopedDocument(
          files.rules,
          "/rules",
          limits,
          signal,
          observe,
        );
  if (
    configuration !== undefined &&
    configuration.kind !== "rule-configuration"
  )
    throw new CliFault(2, "EXPECTED_RULE_CONFIGURATION", "/rules/kind");
  if (files.referenceTime === undefined && configuration?.waivers.length)
    throw new CliFault(2, "AUDIT_REFERENCE_TIME_REQUIRED", "/reference-time");
  let referenceTime: string | undefined;
  if (files.referenceTime !== undefined) {
    try {
      referenceTime = normalizeUtc(files.referenceTime);
    } catch (error) {
      if (error instanceof ContractError)
        throw new ContractError(error.code, "/reference-time");
      throw error;
    }
  }

  const capabilityDocument =
    files.capabilities === undefined
      ? undefined
      : await readScopedDocument(
          files.capabilities,
          "/capabilities",
          limits,
          signal,
          observe,
        );
  if (
    capabilityDocument !== undefined &&
    capabilityDocument.kind !== "capabilities" &&
    capabilityDocument.kind !== "registry"
  )
    throw new CliFault(2, "EXPECTED_AUDIT_CAPABILITIES", "/capabilities/kind");
  return { configuration, capabilityDocument, referenceTime };
}

export async function prepareAuditEvaluator(
  selectedSources: readonly SelectedAuditSource[],
  binding: {
    readonly environment: AuditEnvironment;
    readonly policy: CompiledPolicy | undefined;
    readonly historyAnchor: HistoryAnchor | undefined;
  },
  {
    configuration,
    capabilityDocument,
    referenceTime,
  }: Awaited<ReturnType<typeof readAuditDocuments>>,
  limits: InventoryLimits,
  signal: AbortSignal,
) {
  const { environment, policy, historyAnchor } = binding;
  const gateAt = referenceTime ?? environment.asOf;
  if (gateAt < environment.asOf)
    throw new CliFault(
      2,
      "AUDIT_REFERENCE_BEFORE_ENVIRONMENT",
      "/reference-time",
    );
  const capabilities =
    capabilityDocument?.kind === "registry"
      ? capabilityDocument.capabilities
      : capabilityDocument?.entries;
  const sources = await inspectAuditSources(
    environment,
    selectedSources,
    limits.maxInputBytes,
    signal,
  );
  return (inventory: AuditInventoryResult | undefined): AuditFileReport => {
    const report = evaluateAudit({
      environment:
        sources.facts.length === 0
          ? environment
          : { ...environment, facts: [...environment.facts, ...sources.facts] },
      sourceReviews: sources.reviews,
      gateAt,
      ...(configuration === undefined ? {} : { configuration }),
      ...(inventory === undefined
        ? {}
        : { inventory: inventory.facts, readiness: inventory.readiness }),
      ...(policy === undefined ? {} : { policy }),
      ...(capabilities === undefined ? {} : { capabilities }),
    });
    return {
      ...report,
      disposition:
        sources.receipts.length === 0
          ? report.disposition
          : { ...report.disposition, evidence: "partial" },
      inputDigests: {
        environment: payloadDigest("environment", environment),
        inventory: inventory?.digest ?? null,
        policy: policy?.policyDigest ?? null,
        historyAnchor:
          historyAnchor === undefined
            ? null
            : payloadDigest("policy", historyAnchor),
        capabilities:
          capabilityDocument === undefined
            ? null
            : payloadDigest(capabilityDocument.kind, capabilityDocument),
        rules:
          configuration === undefined
            ? null
            : payloadDigest("rules", configuration),
      },
      sources: sources.receipts,
    };
  };
}

export async function runAuditFile(
  files: AuditFiles,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
): Promise<AuditFileReport> {
  const environment = await readAuditEnvironment(
    files.environment,
    limits,
    signal,
    observe,
  );
  const policyDocument =
    files.policy === undefined
      ? undefined
      : await readScopedDocument(
          files.policy,
          "/policy",
          limits,
          signal,
          observe,
        );
  if (policyDocument !== undefined && policyDocument.kind !== "policy")
    throw new CliFault(2, "EXPECTED_POLICY", "/policy/kind");
  if (policyDocument !== undefined && policyDocument.rp !== environment.rp)
    throw new CliFault(2, "AUDIT_POLICY_SCOPE_MISMATCH", "/policy/rp");
  if (files.historyAnchor !== undefined && policyDocument === undefined)
    throw new CliFault(2, "AUDIT_ANCHOR_REQUIRES_POLICY", "/policy");
  const historyAnchor = await readPolicyHistoryAnchor(
    files.historyAnchor,
    limits,
    signal,
    observe,
  );
  const policy =
    policyDocument === undefined
      ? undefined
      : compilePolicy(policyDocument, policyDigests, historyAnchor);
  const documents = await readAuditDocuments(files, limits, signal, observe);
  const evaluate = await prepareAuditEvaluator(
    files.sources,
    { environment, policy, historyAnchor },
    documents,
    limits,
    signal,
  );
  return evaluate(
    await readAuditInventory(
      files,
      environment,
      policy,
      limits,
      signal,
      observe,
    ),
  );
}

function evaluateAudit(input: Parameters<typeof runAudit>[0]) {
  try {
    return runAudit(input);
  } catch (error) {
    if (error instanceof AuditEvaluationError)
      throw new CliFault(3, error.code, `/rules/${error.rule}`);
    throw error;
  }
}

export function renderAudit(
  report: AuditFileReport,
  format: "json" | "terminal",
  color: boolean,
): string {
  if (format === "json") return `${JSON.stringify(report)}\n`;
  const heading = "Offline evidence audit";
  const { evaluated, applicableOrUnresolved, excluded, notApplicable } =
    report.coverage.global;
  const lines = [
    color ? `\x1b[1m${heading}\x1b[0m` : heading,
    `Relying party: ${report.rp}. Environment: ${report.environment}. Snapshot: ${report.asOf}.`,
    `Evidence: ${report.disposition.evidence}. Decision: ${report.disposition.decision}.`,
    `Checks: ${evaluated} of ${applicableOrUnresolved} evaluated. Excluded: ${excluded}. Not applicable: ${notApplicable}.`,
    "This audit does not establish live readiness or authorize policy changes.",
  ];
  for (const outcome of report.outcomes) {
    lines.push(
      `${outcome.rule} / ${outcome.component ?? report.rp} / ${outcome.condition}: ${outcome.status}.`,
      `  ${outcome.confidence.reason}`,
    );
    if (outcome.missingReasons.length > 0)
      lines.push(`  Missing evidence: ${outcome.missingReasons.join(", ")}.`);
    if (outcome.impact)
      lines.push(
        `  ${outcome.impact.affected} of ${outcome.impact.denominator} ${outcome.impact.unit} affected; ${outcome.impact.unknown} unresolved.`,
      );
    if (
      outcome.status === "confirmed-finding" ||
      outcome.status === "potential-finding"
    )
      lines.push(`  Next: ${outcome.remediation}`);
    if (outcome.waiver) lines.push(`  Waiver: ${outcome.waiver.state}.`);
  }
  if (report.sources.length !== 0)
    lines.push(
      "Source inspection covers only named patterns in selected files.",
    );
  return `${lines.join("\n")}\n`;
}
