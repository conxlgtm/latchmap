import { createHash } from "node:crypto";
import { extname } from "node:path";
import {
  ContractError,
  normalizeInventory,
  normalizeUtc,
  payloadDigest,
  policyDigests,
  type InventoryData,
} from "@latchmap/adapters/contracts";
import { withIndexedLocalInventory } from "@latchmap/adapters/indexed-inventory";
import { LocalFileFault, readLocalFile } from "@latchmap/adapters/local-files";
import { AuditEvaluationError, runAudit } from "@latchmap/auditor/audit";
import type { AuditSourceSelection } from "@latchmap/core/audit-input";
import { compilePolicy } from "@latchmap/policy/compile";
import { readDocument } from "./document-input.ts";
import { CliFault } from "./fault.ts";
import { readInventory, type InventoryLimits } from "./inventory-input.ts";
import type { AuditFileReport, AuditSourceReceipt } from "./public-result.ts";

export interface SelectedAuditSource {
  readonly id: string;
  readonly path: string;
}

interface AuditFiles {
  readonly environment: string;
  readonly inventory: string | undefined;
  readonly policy: string | undefined;
  readonly capabilities: string | undefined;
  readonly rules: string | undefined;
  readonly referenceTime: string | undefined;
  readonly sources: readonly SelectedAuditSource[];
  readonly out: string | undefined;
}

const sourceExtensions: Readonly<
  Record<AuditSourceSelection["language"], readonly string[]>
> = {
  typescript: [".ts", ".mts", ".cts", ".tsx"],
  javascript: [".js", ".mjs", ".cjs", ".jsx"],
  postgresql: [".sql"],
};
const maxSourceBytes = 16 * 1024 * 1024;

function inventoryFacts(
  snapshot: InventoryData["snapshot"],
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

async function readAuditInventory(
  files: AuditFiles,
  scope: Parameters<typeof inventoryFacts>[2],
  limits: InventoryLimits,
  signal: AbortSignal,
) {
  if (files.inventory === undefined) return undefined;
  const indexed = await withIndexedLocalInventory(
    files.inventory,
    limits,
    signal,
    async (data) => ({
      facts: inventoryFacts(
        data.facts.snapshot,
        data.facts.observedAccounts,
        scope,
      ),
      digest: await data.digest(),
    }),
    files.out,
  );
  if (indexed !== undefined) return indexed.value;
  const data = await readInventory(files.inventory, limits, signal);
  return {
    facts: inventoryFacts(data.snapshot, data.accounts.length, scope),
    digest: normalizeInventory(data).digest(),
  };
}

async function bindSources(
  declarations: readonly AuditSourceSelection[],
  requested: readonly SelectedAuditSource[],
  limits: InventoryLimits,
  signal: AbortSignal,
): Promise<AuditSourceReceipt[]> {
  const files = new Map(requested.map(({ id, path }) => [id, path]));
  if (
    requested.some(({ id }) => !declarations.some((source) => source.id === id))
  )
    throw new CliFault(2, "UNDECLARED_AUDIT_SOURCE", "/source");
  let remaining = maxSourceBytes;
  const receipts: AuditSourceReceipt[] = [];
  const processed = new Map<
    string,
    { readonly bytes: number; readonly sha256: string }
  >();
  for (const declaration of declarations) {
    const path = files.get(declaration.id);
    if (path === undefined) {
      receipts.push({ ...declaration, state: "not-selected" });
      continue;
    }
    if (!sourceExtensions[declaration.language].includes(extname(path)))
      throw new CliFault(2, "AUDIT_SOURCE_LANGUAGE_MISMATCH", "/source");
    let artifact = processed.get(path);
    if (artifact === undefined) {
      if (remaining === 0)
        throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
      try {
        const bytes = await readLocalFile(
          path,
          Math.min(remaining, limits.maxInputBytes),
          signal,
          { ownerOnly: true },
        );
        remaining -= bytes.byteLength;
        artifact = {
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
        processed.set(path, artifact);
      } catch (error) {
        if (error instanceof LocalFileFault)
          throw new CliFault(error.exitCode, error.code, "/source");
        throw error;
      }
    }
    receipts.push({
      ...declaration,
      state: "selected-not-inspected",
      ...artifact,
    });
  }
  return receipts;
}

export async function runAuditFile(
  files: AuditFiles,
  limits: InventoryLimits,
  signal: AbortSignal,
): Promise<AuditFileReport> {
  async function read(name: string, role: string) {
    try {
      return await readDocument(name, limits, signal);
    } catch (error) {
      if (error instanceof ContractError)
        throw new ContractError(error.code, `/${role}${error.path}`);
      if (error instanceof LocalFileFault)
        throw new CliFault(error.exitCode, error.code, `/${role}`);
      throw error;
    }
  }
  const environment = await read(files.environment, "environment");
  if (environment.kind !== "environment")
    throw new CliFault(2, "EXPECTED_ENVIRONMENT", "/environment/kind");
  const configuration =
    files.rules === undefined ? undefined : await read(files.rules, "rules");
  if (
    configuration !== undefined &&
    configuration.kind !== "rule-configuration"
  )
    throw new CliFault(2, "EXPECTED_RULE_CONFIGURATION", "/rules/kind");
  if (files.referenceTime === undefined && configuration?.waivers.length)
    throw new CliFault(2, "AUDIT_REFERENCE_TIME_REQUIRED", "/reference-time");
  const gateAt =
    files.referenceTime === undefined
      ? environment.asOf
      : normalizeUtc(files.referenceTime);
  if (gateAt < environment.asOf)
    throw new CliFault(
      2,
      "AUDIT_REFERENCE_BEFORE_ENVIRONMENT",
      "/reference-time",
    );

  const policyDocument =
    files.policy === undefined ? undefined : await read(files.policy, "policy");
  if (policyDocument !== undefined && policyDocument.kind !== "policy")
    throw new CliFault(2, "EXPECTED_POLICY", "/policy/kind");
  if (policyDocument !== undefined && policyDocument.rp !== environment.rp)
    throw new CliFault(2, "AUDIT_POLICY_SCOPE_MISMATCH", "/policy/rp");
  const policy =
    policyDocument === undefined
      ? undefined
      : compilePolicy(policyDocument, policyDigests);
  const capabilityDocument =
    files.capabilities === undefined
      ? undefined
      : await read(files.capabilities, "capabilities");
  if (
    capabilityDocument !== undefined &&
    capabilityDocument.kind !== "capabilities" &&
    capabilityDocument.kind !== "registry"
  )
    throw new CliFault(2, "EXPECTED_AUDIT_CAPABILITIES", "/capabilities/kind");
  const capabilities =
    capabilityDocument?.kind === "registry"
      ? capabilityDocument.capabilities
      : capabilityDocument?.entries;
  const inventory = await readAuditInventory(
    files,
    environment,
    limits,
    signal,
  );
  const sources = await bindSources(
    environment.sources,
    files.sources,
    limits,
    signal,
  );
  const report = evaluateAudit({
    environment,
    gateAt,
    ...(configuration === undefined ? {} : { configuration }),
    ...(inventory === undefined ? {} : { inventory: inventory.facts }),
    ...(policy === undefined ? {} : { policy }),
    ...(capabilities === undefined ? {} : { capabilities }),
  });
  return {
    ...report,
    disposition:
      sources.length === 0
        ? report.disposition
        : { ...report.disposition, evidence: "partial" },
    inputDigests: {
      environment: payloadDigest("environment", environment),
      inventory: inventory?.digest ?? null,
      policy: policy?.policyDigest ?? null,
      capabilities:
        capabilityDocument === undefined
          ? null
          : payloadDigest(capabilityDocument.kind, capabilityDocument),
      rules:
        configuration === undefined
          ? null
          : payloadDigest("rules", configuration),
    },
    sources,
  };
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
      `  ${outcome.limitation}`,
    );
    if (outcome.missingReasons.length > 0)
      lines.push(`  Missing evidence: ${outcome.missingReasons.join(", ")}.`);
    if (outcome.waiver) lines.push(`  Waiver: ${outcome.waiver.state}.`);
  }
  if (report.sources.length !== 0)
    lines.push("Declared source files were not inspected for source patterns.");
  return `${lines.join("\n")}\n`;
}
