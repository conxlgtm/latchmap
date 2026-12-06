import { createHash, type Hash } from "node:crypto";
import { cpuUsage, resourceUsage } from "node:process";
import {
  ContractError,
  normalizeUtc,
  resultPayloadDigest,
  validateResultEnvelope,
  type ResultEnvelope,
  type ResultRecipe,
} from "@latchmap/adapters/contracts";
import manifest from "../package.json" with { type: "json" };
import type { parseArguments } from "./arguments.ts";
import { CliFault } from "./fault.ts";
import type { InventoryLimits } from "./inventory-input.ts";
import type { AggregateReport, AuditFileReport } from "./public-result.ts";

declare const __LATCHMAP_BUILD_ID__: string;

type BundleOptions = Extract<
  ReturnType<typeof parseArguments>,
  { kind: "assess" | "audit" | "simulate" }
>;
type Argument = ResultRecipe["arguments"][number];
type InputFlag = Extract<Argument, { kind: "input" }>["flag"];

function recipe(options: BundleOptions): ResultRecipe {
  const args: Argument[] = [];
  function input(
    flag: InputFlag,
    name: string | undefined,
    placeholder = flag.slice(2),
  ) {
    if (name !== undefined) args.push({ kind: "input", flag, placeholder });
  }
  function auditSources(files: {
    readonly sources: readonly { readonly id: string }[];
  }) {
    for (const [index, { id }] of files.sources.entries())
      args.push({
        kind: "source",
        flag: "--source",
        id,
        placeholder: `source-${index + 1}`,
      });
  }
  if (options.kind === "assess") {
    const { source, integration, referenceTime } = options;
    if (source.kind === "example")
      args.push({ kind: "option", flag: "--example", value: source.name });
    else {
      input(
        source.kind === "inventory" ? "--inventory" : "--provider-totals",
        source.path,
      );
      if (source.kind === "inventory" && source.rp !== undefined)
        args.push({ kind: "option", flag: "--rp", value: source.rp });
    }
    input("--policy", options.policy);
    input("--history-anchor", options.historyAnchor);
    if (referenceTime !== undefined)
      args.push({
        kind: "option",
        flag: "--reference-time",
        value: normalizeUtc(referenceTime),
      });
    if (integration) {
      input("--environment", integration.environment);
      input("--rules", integration.rules);
      input("--capabilities", integration.capabilities);
      auditSources(integration);
      for (const [index, path] of integration.variants.entries())
        input("--variant", path, `variant-${index + 1}`);
      for (const [index, path] of integration.testEvidence.entries())
        input("--test-evidence", path, `test-evidence-${index + 1}`);
    }
  } else if (options.kind === "audit") {
    input("--environment", options.environment);
    input("--inventory", options.inventory);
    input("--policy", options.policy);
    input("--history-anchor", options.historyAnchor);
    input("--rules", options.rules);
    input("--capabilities", options.capabilities);
    auditSources(options);
    if (options.referenceTime !== undefined)
      args.push({
        kind: "option",
        flag: "--reference-time",
        value: normalizeUtc(options.referenceTime),
      });
  } else if (options.source.kind === "example") {
    args.push({
      kind: "option",
      flag: "--example",
      value: options.source.name,
    });
  } else {
    input("--scenario", options.source.path);
    input("--history-anchor", options.source.historyAnchor);
    input("--inventory", options.source.inventory);
  }
  input("--limits", options.limits);
  args.push({ kind: "option", flag: "--bundle", value: null });
  if (options.out !== undefined)
    args.push({ kind: "output", flag: "--out", placeholder: "report" });
  return { version: "1.0", command: options.kind, arguments: args };
}

export function beginResultCapture(options: BundleOptions) {
  const wallStart = Date.now();
  const elapsedStart = performance.now();
  const cpuStart = cpuUsage();
  const rawInputs = new Map<string, Hash>();
  const extraRaw = new Map<string, string>();
  const semanticInputs = new Map<string, string>();
  function raw(role: string, bytes: Uint8Array): void {
    let hash = rawInputs.get(role);
    if (!hash) {
      hash = createHash("sha256");
      rawInputs.set(role, hash);
    }
    hash.update(bytes);
  }
  function semantics(role: string, sha256: string | null): void {
    if (sha256 !== null) semanticInputs.set(role, sha256);
  }
  function audit(report: AuditFileReport) {
    for (const [role, digest] of Object.entries(report.inputDigests))
      semantics(`audit-${role}`, digest);
    for (const source of report.sources)
      if (source.state === "inspected")
        extraRaw.set(`source-${source.id}`, source.sha256);
  }
  function finish(
    aggregate: AggregateReport,
    limits: InventoryLimits,
  ): ResultEnvelope {
    const { disposition: original, ...report } = aggregate;
    const disposition = {
      ...original,
      evidence:
        original.evidence === "not-applicable" ? "complete" : original.evidence,
    } as const;
    if (aggregate.kind === "simulation") {
      semantics("scenario", aggregate.scenarioDigest);
      semantics("population", aggregate.populationDigest);
      semantics("policy", aggregate.policy.digest);
      if ("inputReceipt" in aggregate) {
        semantics("capabilities", aggregate.assumptions.capabilities.initial);
        for (const override of aggregate.inputReceipt.overrides)
          extraRaw.set(override.role, override.sha256);
      }
    } else if (aggregate.kind === "simulation-experiment") {
      semantics("grid", aggregate.gridDigest);
      semantics("population", aggregate.populationDigest);
    } else if (aggregate.command === "audit") audit(aggregate);
    else {
      semantics(
        "policy",
        aggregate.command === "simulate"
          ? aggregate.policy.digest
          : aggregate.policy.current.digest,
      );
      if (aggregate.basis === "provider-algorithm-totals") {
        semantics("provider-totals", aggregate.inputDigest);
        if (aggregate.command === "simulate")
          semantics("scenario", aggregate.scenarioDigest);
      } else if (aggregate.integration) {
        const integration = aggregate.integration;
        semantics("inventory", integration.inventoryDigest);
        semantics("policy", integration.policyDigest);
        if (integration.audit.status === "linked")
          audit(integration.audit.report);
      }
    }
    const evidenceCut =
      aggregate.kind === "simulation"
        ? aggregate.analysis.snapshot
        : aggregate.kind === "simulation-experiment"
          ? aggregate.snapshot
          : aggregate.asOf;
    const { user, system } = cpuUsage(cpuStart);
    const { maxRSS } = resourceUsage();
    const payload = {
      provenance: {
        product: "latchmap",
        version: manifest.version,
        ordering: "canonical-v1",
        evidenceCut,
        semanticInputs: entries(semanticInputs),
        limits: { ...limits, kind: "limits", schemaVersion: "1.0" },
      },
      report,
    };
    for (const [role, hash] of rawInputs)
      extraRaw.set(role, hash.digest("hex"));
    const now = Date.now();
    const receipt = {
      version: "1.0",
      runtime: { name: "node", version: process.versions.node },
      os: process.platform,
      architecture: process.arch,
      buildId:
        typeof __LATCHMAP_BUILD_ID__ === "string"
          ? __LATCHMAP_BUILD_ID__
          : null,
      startedAt: new Date(wallStart).toISOString(),
      endedAt: new Date(now).toISOString(),
      resources: {
        elapsedMs: Math.round(performance.now() - elapsedStart),
        peakRssBytes: maxRSS * 1024,
        cpuUserMicros: user,
        cpuSystemMicros: system,
      },
      rawInputDigests: entries(extraRaw),
      rawInputCoverage: "measured-inputs-only",
      warnings: disposition.evidence === "partial" ? ["partial-coverage"] : [],
      recipe: recipe(options),
    };
    const candidate = {
      kind: "result",
      schemaVersion: "1.0",
      disposition,
      payload,
      payloadDigest: resultPayloadDigest(disposition, payload),
      receipt,
    };
    try {
      return validateResultEnvelope(candidate);
    } catch (error) {
      if (error instanceof ContractError)
        throw new CliFault(3, "INVALID_GENERATED_RESULT", error.path);
      throw error;
    }
  }
  return { raw, semantics, finish };
}

function entries(digests: ReadonlyMap<string, string>) {
  return Array.from(digests, ([role, sha256]) => ({ role, sha256 })).sort(
    (a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0),
  );
}
