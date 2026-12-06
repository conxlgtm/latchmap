import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { InventoryLimitError } from "@latchmap/adapters/account-model";
import {
  ContractError,
  decodeDocument,
  payloadDigest,
  policyDigests,
  type DecodedDocument,
  type ScenarioDocument,
} from "@latchmap/adapters/contracts";
import { LocalFileFault, readLocalFile } from "@latchmap/adapters/local-files";
import type { HistoryAnchor } from "@latchmap/core/policy-types";
import { compilePolicy } from "@latchmap/policy/compile";
import {
  ScenarioGridError,
  simulateExperiment,
} from "@latchmap/simulator/experiment";
import {
  checkTotalsScenario,
  materializePopulation,
  simulate,
  simulateInventory,
  type SimulationInput,
} from "@latchmap/simulator/simulate";
import type { SimulationResult } from "@latchmap/simulator/public-result";
import { decodeLocalDocument } from "./document-input.ts";
import { CliFault } from "./fault.ts";
import { readInventory, type InventoryLimits } from "./inventory-input.ts";
import {
  providerTotalsFacts,
  renderProviderTotals,
  reviewFrozenEvidence,
} from "./provider-workflow.ts";
import type {
  ProviderEvidenceRequest,
  ProviderTotalsSimulation,
  SimulationFileReport,
  SimulationInputArtifact,
  SimulationInputReceipt,
} from "./public-result.ts";

interface Source {
  readonly path: string;
  readonly inventory: string | undefined;
  readonly historyAnchor: string | undefined;
}

type CapabilityReference = ScenarioDocument["capabilities"];
const maxArtifacts = 1_024;
const maxDocumentBytes = 64 * 1024 * 1024;

function disposition(
  evidence: SimulationFileReport["disposition"]["evidence"],
) {
  return {
    execution: "complete",
    evidence,
    decision: "unevaluated",
    gate: "not-requested",
  } as const;
}

type BoundModel = Omit<
  SimulationInput,
  "population" | "materializedPopulation" | "traceAccount"
>;

function incompleteHistory({ policy, scenario }: BoundModel): boolean {
  return (
    policy.continuity !== "verified" &&
    policy.document.incidents.some(
      ({ effective }) => effective < scenario.endExclusive,
    )
  );
}

const modelInputErrors = new Set([
  "SIMULATION_ARTIFACT_MISMATCH",
  "SIMULATION_SCOPE_MISMATCH",
  "CAPABILITY_DIGEST_MISMATCH",
  "SIMULATION_DEADLINE_NOT_ENFORCED",
  "SIMULATION_INCIDENT_NOT_ENFORCED",
  "SIMULATION_FROZEN_REQUIRED",
]);
const modelResourceErrors = new Set([
  "SIMULATION_ACCOUNT_LIMIT",
  "SIMULATION_EVENT_LIMIT",
  "SIMULATION_TIME_LIMIT",
  "SIMULATION_VIEW_LIMIT",
  "SIMULATION_LINEAGE_LIMIT",
  "SIMULATION_ACCOUNT_CHILD_LIMIT",
  "PENDING_EVENT_LIMIT",
  "SCENARIO_GRID_TIME_LIMIT",
  "SIMULATION_ROW_LIMIT",
  "POPULATION_MATERIALIZATION_LIMIT",
]);

function checkedModel<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof ScenarioGridError) {
      const resource =
        error.code === "SCENARIO_GRID_ACCOUNT_LIMIT" ||
        error.code === "SCENARIO_GRID_EVENT_LIMIT";
      throw new CliFault(resource ? 3 : 2, error.code, error.path);
    }
    if (error instanceof TypeError) {
      if (modelInputErrors.has(error.message))
        throw new CliFault(2, error.message, "/scenario");
      if (error.message.startsWith("EXPANDED_POPULATION_MISMATCH:"))
        throw new CliFault(2, "EXPANDED_POPULATION_MISMATCH", "/inventory");
    }
    if (error instanceof RangeError && modelResourceErrors.has(error.message))
      throw new CliFault(3, error.message, "/limits");
    throw error;
  }
}

export async function runSimulationFile(
  source: Source,
  out: string | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
): Promise<SimulationFileReport | ProviderTotalsSimulation> {
  const root = dirname(source.path);
  const documents = new Map<string, DecodedDocument>();
  let remaining = maxDocumentBytes;
  function reserve(name: string) {
    if (out !== undefined && relative(name, out) === "")
      throw new CliFault(2, "output-exists");
  }
  async function read(
    name: string,
    at: string,
    mode?: "scenario" | "inventory" | "provider-totals",
  ) {
    reserve(name);
    const cached = documents.get(name);
    if (cached) return cached;
    if (documents.size >= maxArtifacts || remaining <= 0)
      throw new CliFault(3, "SIMULATION_INPUT_BUDGET", at);
    try {
      const documentBytes = Math.min(limits.maxInputBytes, remaining);
      const inventoryBytes = Math.min(limits.maxInventoryBytes, remaining);
      const bytes = await readLocalFile(
        name,
        mode === "inventory" ? inventoryBytes : documentBytes,
        signal,
        { ownerOnly: mode === "inventory" || mode === "provider-totals" },
      );
      remaining -= bytes.byteLength;
      const document =
        mode === "inventory"
          ? decodeDocument(bytes, {
              ...limits,
              maxBytes: documentBytes,
              maxInventoryBytes: inventoryBytes,
            })
          : decodeLocalDocument(bytes, name, limits, mode === "scenario");
      documents.set(name, document);
      return document;
    } catch (error) {
      if (error instanceof ContractError)
        throw new ContractError(error.code, `${at}${error.path}`);
      if (error instanceof LocalFileFault)
        throw new CliFault(error.exitCode, error.code, at);
      throw error;
    }
  }
  async function capability(reference: CapabilityReference, at: string) {
    const document = await read(join(root, reference.file), at);
    if (document.kind !== "capabilities" && document.kind !== "registry")
      throw new CliFault(2, "SIMULATION_ARTIFACT_MISMATCH", at);
    const digest = payloadDigest(document.kind, document);
    if (document.kind !== reference.kind || digest !== reference.digest)
      throw new CliFault(2, "SIMULATION_ARTIFACT_MISMATCH", `${at}/digest`);
    return {
      kind: document.kind,
      digest,
      entries:
        document.kind === "registry" ? document.capabilities : document.entries,
    };
  }
  async function bindModel(
    scenario: ScenarioDocument,
    at: string,
    populationDigest: string,
    population: { readonly rp: string; readonly asOf: string },
    anchor?: HistoryAnchor,
  ): Promise<BoundModel> {
    const policyDoc = await read(
      join(root, scenario.policy.file),
      `${at}/policy`,
    );
    if (policyDoc.kind !== "policy")
      throw new CliFault(2, "EXPECTED_POLICY", `${at}/policy/kind`);
    const policy = compilePolicy(policyDoc, policyDigests, anchor);
    if (policy.policyDigest !== scenario.policy.digest)
      throw new CliFault(
        2,
        "SIMULATION_ARTIFACT_MISMATCH",
        `${at}/policy/digest`,
      );
    if (anchor !== undefined && policy.continuity !== "verified")
      throw new CliFault(2, "SIMULATION_ANCHOR_MISMATCH", "/history-anchor");
    if (
      scenario.scope.length !== 1 ||
      scenario.scope[0] !== population.rp ||
      policy.document.rp !== population.rp ||
      scenario.snapshot !== population.asOf
    )
      throw new CliFault(2, "SIMULATION_SCOPE_MISMATCH", `${at}/scope`);
    const initial = await capability(
      scenario.capabilities,
      `${at}/capabilities`,
    );
    const assets = new Map([[initial.digest, initial]]);
    for (const [i, change] of scenario.capabilityChanges.entries()) {
      const asset = await capability(
        change.capabilities,
        `${at}/capabilityChanges/${i}/capabilities`,
      );
      assets.set(asset.digest, asset);
    }
    return {
      scenario,
      scenarioDigest: payloadDigest("scenario", scenario),
      populationDigest,
      policy,
      capabilities: [...assets.values()],
    };
  }

  async function bindSynthetic(
    scenario: ScenarioDocument,
    at: string,
    anchor?: HistoryAnchor,
  ): Promise<SimulationInput> {
    if (scenario.population.kind !== undefined)
      throw new CliFault(
        2,
        "SIMULATION_PROVIDER_GRID_UNSUPPORTED",
        `${at}/population/kind`,
      );
    const population = await read(
      join(root, scenario.population.file),
      `${at}/population`,
    );
    if (population.kind !== "population")
      throw new CliFault(2, "EXPECTED_POPULATION", `${at}/population/kind`);
    const populationDigest = payloadDigest("population", population);
    if (populationDigest !== scenario.population.digest)
      throw new CliFault(
        2,
        "SIMULATION_ARTIFACT_MISMATCH",
        `${at}/population/digest`,
      );
    return {
      ...(await bindModel(scenario, at, populationDigest, population, anchor)),
      population,
    };
  }

  const input = await read(source.path, "", "scenario");
  if (input.kind === "scenario-grid") {
    if (source.historyAnchor !== undefined || source.inventory !== undefined)
      throw new CliFault(
        2,
        "SIMULATION_GRID_OVERRIDE_UNSUPPORTED",
        "/scenario",
      );
    const resolved = new Map<string, SimulationInput>();
    for (const [i, setting] of input.settings.entries()) {
      for (const arm of ["control", "variant"] as const) {
        const reference = setting[arm];
        if (reference === undefined) continue;
        const at = `/settings/${i}/${arm}`;
        const existing = resolved.get(reference.file);
        if (existing) {
          if (existing.scenarioDigest !== reference.digest)
            throw new CliFault(
              2,
              "SIMULATION_ARTIFACT_MISMATCH",
              `${at}/digest`,
            );
          continue;
        }
        const scenario = await read(join(root, reference.file), at, "scenario");
        if (scenario.kind !== "scenario")
          throw new CliFault(2, "EXPECTED_SCENARIO", `${at}/kind`);
        if (payloadDigest("scenario", scenario) !== reference.digest)
          throw new CliFault(2, "SIMULATION_ARTIFACT_MISMATCH", `${at}/digest`);
        resolved.set(reference.file, await bindSynthetic(scenario, at));
      }
    }
    const experiment = checkedModel(() =>
      simulateExperiment(input, resolved, signal),
    );
    let partial = experiment.runs.missing > 0;
    for (const scenario of resolved.values())
      partial ||= incompleteHistory(scenario);
    return {
      ...experiment,
      command: "simulate",
      disposition: disposition(partial ? "partial" : "not-applicable"),
    };
  }
  if (input.kind !== "scenario")
    throw new CliFault(2, "EXPECTED_SCENARIO", "/kind");

  const overrides: SimulationInputArtifact[] = [];
  let anchor: HistoryAnchor | undefined;
  if (source.historyAnchor !== undefined) {
    const document = await read(source.historyAnchor, "/history-anchor");
    if (document.kind !== "policy-history-anchor")
      throw new CliFault(2, "EXPECTED_HISTORY_ANCHOR", "/history-anchor/kind");
    anchor = document;
  }
  const kind = input.population.kind;
  let model: BoundModel;
  let report: SimulationResult;
  let population: SimulationInputReceipt["population"];
  let evidence: SimulationFileReport["disposition"]["evidence"];
  let providerRequests: readonly ProviderEvidenceRequest[] = [];
  if (kind === undefined) {
    let synthetic = await bindSynthetic(input, "", anchor);
    if (source.inventory !== undefined) {
      reserve(source.inventory);
      const digest = createHash("sha256");
      try {
        const inventory = await readInventory(
          source.inventory,
          limits,
          signal,
          {
            onBytes: (bytes) => {
              digest.update(bytes);
            },
          },
        );
        synthetic = {
          ...synthetic,
          materializedPopulation: checkedModel(() =>
            materializePopulation(
              synthetic.population,
              synthetic.populationDigest,
              inventory,
            ),
          ),
        };
      } catch (error) {
        if (error instanceof InventoryLimitError) throw error;
        if (error instanceof ContractError)
          throw new ContractError(error.code, `/inventory${error.path}`);
        throw error;
      }
      overrides.push({
        role: "expanded-inventory",
        sha256: digest.digest("hex"),
      });
    }
    model = synthetic;
    report = checkedModel(() => simulate(synthetic, signal));
    population =
      synthetic.materializedPopulation === undefined
        ? "lazy-synthetic"
        : "expanded-synthetic";
    evidence = "not-applicable";
  } else {
    if (source.inventory !== undefined)
      throw new CliFault(
        2,
        "SIMULATION_PROVIDER_OVERRIDE_UNSUPPORTED",
        "/inventory",
      );
    const document = await read(
      join(root, input.population.file),
      "/population",
      kind,
    );
    const digest = input.population.digest;
    if (kind === "provider-totals" && document.kind === "provider-totals") {
      const facts = providerTotalsFacts(document);
      if (facts.inputDigest !== digest)
        throw new CliFault(
          2,
          "SIMULATION_ARTIFACT_MISMATCH",
          "/population/digest",
        );
      const bound = await bindModel(input, "", digest, document, anchor);
      checkedModel(() =>
        checkTotalsScenario(
          { ...bound, rp: document.rp, asOf: document.asOf },
          signal,
        ),
      );
      return {
        ...facts,
        command: "simulate",
        scenario: input.id,
        scenarioDigest: bound.scenarioDigest,
        strategy: input.strategy.kind,
        policy: {
          digest: bound.policy.policyDigest,
          branch: bound.policy.branch,
          continuity: bound.policy.continuity,
        },
        start: input.start,
        endExclusive: input.endExclusive,
        requestedObservations: input.observe,
        replicates: null,
      };
    }
    if (kind !== "inventory" || document.kind !== "inventory")
      throw new CliFault(
        2,
        "SIMULATION_POPULATION_KIND_MISMATCH",
        "/population/kind",
      );
    const { snapshot } = document;
    const [rp, ...otherScopes] = snapshot.scope;
    if (rp === undefined || otherScopes.length !== 0)
      throw new CliFault(
        2,
        "SIMULATION_SCOPE_MISMATCH",
        "/population/snapshot/scope",
      );
    const bound = await bindModel(
      input,
      "",
      digest,
      { rp, asOf: snapshot.asOf },
      anchor,
    );
    model = bound;
    report = checkedModel(() =>
      simulateInventory({ ...bound, inventory: document }, signal),
    );
    population = "frozen-inventory";
    const review = reviewFrozenEvidence(document, report);
    providerRequests = review.providerRequests;
    evidence = review.partial ? "partial" : "complete";
  }
  const inputReceipt: SimulationInputReceipt = {
    population,
    historyAnchor:
      anchor === undefined ? "not-supplied" : "verified-operator-input",
    overrides,
  };
  return {
    ...report,
    command: "simulate",
    disposition: disposition(incompleteHistory(model) ? "partial" : evidence),
    ...(providerRequests.length > 0 ? { providerRequests } : {}),
    inputReceipt,
    assumptions: {
      calibration: kind === undefined ? "illustrative" : "frozen-snapshot",
      strategy: input.strategy,
      defaultProfile: input.defaultProfile,
      strata: input.strata,
      retry: input.retry,
      rollout: input.rollout,
      outages: input.outages,
      preWindow: input.preWindow,
      observe: input.observe,
      granularity: input.granularity,
      limits: input.limits,
      capabilities: {
        initial: input.capabilities.digest,
        changes: input.capabilityChanges.map(({ at, capabilities }) => ({
          at,
          digest: capabilities.digest,
        })),
      },
      ...(input.capacity === undefined ? {} : { capacity: input.capacity }),
    },
  };
}

export function renderSimulationFile(
  report: SimulationFileReport | ProviderTotalsSimulation,
  format: "terminal" | "json",
  color: boolean,
) {
  if (report.kind === "result")
    return renderProviderTotals(report, format, color);
  if (format === "json") return `${JSON.stringify(report)}\n`;
  const frozen =
    report.kind === "simulation" && report.population !== undefined;
  const heading = frozen
    ? "Frozen inventory projection. No new evidence or behavior is assumed."
    : "Synthetic model. Not a forecast for real users.";
  const lines = [
    color ? `\x1b[1m${heading}\x1b[0m` : heading,
    `Scope: ${report.scope.join(", ")}. Accounts: ${report.accounts}.`,
    `Window: ${report.start} to ${report.endExclusive} (exclusive).`,
  ];
  if (frozen && report.population)
    lines.push(
      `Declared accounts: ${report.population.declared ?? "unknown"}. Omitted: ${report.population.omitted ?? "unknown"}.`,
    );
  if (report.disposition.evidence === "partial")
    lines.push(
      frozen
        ? "Incomplete: review snapshot coverage, unavailable outcomes, or incident history."
        : "Incomplete: review missing runs or unverified incident history.",
    );
  if (report.kind === "simulation-experiment") {
    lines.push(
      `Grid: ${report.grid}. Completed runs: ${report.runs.completed} of ${report.runs.requested}.`,
    );
    for (const row of report.settings) {
      const target = row.controlSummary.buckets.T;
      lines.push(
        `${row.id}: control verified targets ${target ? `${target.min} to ${target.max}` : "unknown"}.`,
      );
    }
  } else {
    lines.push(
      `Scenario: ${report.scenario}. Seed: ${report.seed}. Policy history: ${report.policy.continuity}.`,
    );
    for (const { replicate, views } of report.replicates) {
      const last = views.at(-1);
      if (!last) throw new Error("SIMULATION_HORIZON_MISSING");
      const { T, O, R, N, U } = last.buckets;
      lines.push(
        `${last.at}, replicate ${replicate}: ${T} verified target, ${O} other direct, ${R} recovery only, ${N} no path, ${U} unresolved.`,
      );
    }
    for (const { question } of report.providerRequests ?? [])
      lines.push(`  ${question}`);
  }
  return `${lines.join("\n")}\n`;
}
