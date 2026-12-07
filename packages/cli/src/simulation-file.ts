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
import { withIndexedLocalLineInventory } from "@latchmap/adapters/indexed-inventory";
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
  simulateIndexedSynthetic,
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
import type { ObserveInput } from "./document-input.ts";
import type {
  AssessmentForecast,
  AssessmentForecastMismatch,
  AssessmentForecastScope,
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
    throw modelFault(error);
  }
}

function modelFault(error: unknown): unknown {
  if (error instanceof ScenarioGridError) {
    const resource =
      error.code === "SCENARIO_GRID_ACCOUNT_LIMIT" ||
      error.code === "SCENARIO_GRID_EVENT_LIMIT";
    return new CliFault(resource ? 3 : 2, error.code, error.path);
  }
  if (error instanceof TypeError) {
    if (modelInputErrors.has(error.message))
      return new CliFault(2, error.message, "/scenario");
    if (error.message.startsWith("EXPANDED_POPULATION_MISMATCH:"))
      return new CliFault(2, "EXPANDED_POPULATION_MISMATCH", "/inventory");
  }
  if (error instanceof RangeError && modelResourceErrors.has(error.message))
    return new CliFault(3, error.message, "/limits");
  return error;
}

async function loadSimulationFile(
  path: string,
  out: string | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  const root = dirname(path);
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
      observe?.(
        at === "" ? "scenario" : at.slice(1).replaceAll("/", "-"),
        bytes,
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

  const input = await read(path, "", "scenario");
  if (input.kind !== "scenario" && input.kind !== "scenario-grid")
    throw new CliFault(2, "EXPECTED_SCENARIO", "/kind");

  async function readAnchor(name: string | undefined) {
    if (name === undefined) return undefined;
    const document = await read(name, "/history-anchor");
    if (document.kind !== "policy-history-anchor")
      throw new CliFault(2, "EXPECTED_HISTORY_ANCHOR", "/history-anchor/kind");
    return document;
  }

  return { input, root, reserve, read, readAnchor, bindModel, bindSynthetic };
}

type SimulationFile = Awaited<ReturnType<typeof loadSimulationFile>>;

export async function runSimulationFile(
  source: Source,
  out: string | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
): Promise<SimulationFileReport | ProviderTotalsSimulation> {
  const file = await loadSimulationFile(
    source.path,
    out,
    limits,
    signal,
    observe,
  );
  const { input, root, reserve, read, readAnchor, bindModel, bindSynthetic } =
    file;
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

  const anchor = await readAnchor(source.historyAnchor);
  const kind = input.population.kind;
  if (kind === undefined) {
    const synthetic = await bindSynthetic(input, "", anchor);
    const inventory = source.inventory;
    let report: SimulationResult;
    let overrides: SimulationInputArtifact[] = [];
    if (inventory === undefined) {
      report = checkedModel(() => simulate(synthetic, signal));
    } else {
      reserve(inventory);
      const digest = createHash("sha256");
      const onBytes = (bytes: Uint8Array) => {
        digest.update(bytes);
      };
      try {
        if (/\.(?:ndjson|jsonl)$/iu.test(inventory)) {
          const { value } = await withIndexedLocalLineInventory(
            inventory,
            limits,
            signal,
            async (indexed) => {
              const { result } = await simulateIndexedSynthetic(
                synthetic,
                indexed,
                signal,
              );
              return result;
            },
            {
              onBytes,
              onHeader({ snapshot }) {
                if (
                  snapshot.sourceClass !== "synthetic" ||
                  snapshot.scope.length !== 1 ||
                  snapshot.scope[0] !== synthetic.population.rp ||
                  snapshot.asOf !== synthetic.population.asOf
                )
                  throw new TypeError("EXPANDED_POPULATION_MISMATCH: snapshot");
              },
            },
          );
          report = value;
        } else {
          const rows = await readInventory(inventory, limits, signal, {
            onBytes,
          });
          const materializedPopulation = materializePopulation(
            synthetic.population,
            synthetic.populationDigest,
            rows,
          );
          report = simulate({ ...synthetic, materializedPopulation }, signal);
        }
      } catch (error) {
        if (error instanceof InventoryLimitError) throw error;
        if (error instanceof ContractError)
          throw new ContractError(error.code, `/inventory${error.path}`);
        throw modelFault(error);
      }
      overrides = [
        { role: "expanded-inventory", sha256: digest.digest("hex") },
      ];
    }
    return describeSimulation(synthetic, report, "not-applicable", {
      population:
        inventory === undefined ? "lazy-synthetic" : "expanded-synthetic",
      historyAnchor:
        anchor === undefined ? "not-supplied" : "verified-operator-input",
      overrides,
    });
  }
  if (source.inventory !== undefined)
    throw new CliFault(
      2,
      "SIMULATION_PROVIDER_OVERRIDE_UNSUPPORTED",
      "/inventory",
    );
  if (kind === "inventory")
    return runFrozenInventory(file, input, anchor, signal);

  const document = await read(
    join(root, input.population.file),
    "/population",
    kind,
  );
  if (document.kind !== "provider-totals")
    throw new CliFault(
      2,
      "SIMULATION_POPULATION_KIND_MISMATCH",
      "/population/kind",
    );
  const digest = input.population.digest;
  const facts = providerTotalsFacts(document);
  if (facts.inputDigest !== digest)
    throw new CliFault(2, "SIMULATION_ARTIFACT_MISMATCH", "/population/digest");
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

async function runFrozenInventory(
  { root, read, bindModel }: SimulationFile,
  input: ScenarioDocument,
  anchor: HistoryAnchor | undefined,
  signal: AbortSignal,
) {
  const document = await read(
    join(root, input.population.file),
    "/population",
    "inventory",
  );
  if (document.kind !== "inventory")
    throw new CliFault(
      2,
      "SIMULATION_POPULATION_KIND_MISMATCH",
      "/population/kind",
    );
  const { snapshot } = document;
  const rp = snapshot.scope[0];
  if (rp === undefined || snapshot.scope.length !== 1)
    throw new CliFault(
      2,
      "SIMULATION_SCOPE_MISMATCH",
      "/population/snapshot/scope",
    );
  const bound = await bindModel(
    input,
    "",
    input.population.digest,
    { rp, asOf: snapshot.asOf },
    anchor,
  );
  const report = checkedModel(() =>
    simulateInventory({ ...bound, inventory: document }, signal),
  );
  const review = reviewFrozenEvidence(document, report);
  return describeSimulation(
    bound,
    report,
    review.partial ? "partial" : "complete",
    {
      population: "frozen-inventory",
      historyAnchor:
        anchor === undefined ? "not-supplied" : "verified-operator-input",
      overrides: [],
    },
    review.providerRequests,
  );
}

function describeSimulation(
  model: BoundModel,
  report: SimulationResult,
  evidence: SimulationFileReport["disposition"]["evidence"],
  inputReceipt: SimulationInputReceipt,
  providerRequests?: readonly ProviderEvidenceRequest[],
): Extract<SimulationFileReport, { kind: "simulation" }> {
  const input = model.scenario;
  return {
    ...report,
    command: "simulate",
    disposition: disposition(incompleteHistory(model) ? "partial" : evidence),
    ...(providerRequests?.length ? { providerRequests } : {}),
    inputReceipt,
    assumptions: {
      calibration:
        inputReceipt.population === "frozen-inventory"
          ? "frozen-snapshot"
          : "illustrative",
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

function frozenProfile(
  profile: ScenarioDocument["defaultProfile"]["profile"],
): boolean {
  return (
    profile.activity.kind === "never" &&
    profile.enrollment.mode === "disabled" &&
    profile.recovery.mode === "disabled" &&
    profile.independentDirectBps === 0
  );
}

function forecastMismatches(
  input: ScenarioDocument,
  scope: AssessmentForecastScope,
): AssessmentForecastMismatch[] {
  if (input.population.kind !== "inventory") return ["scenario-form"];

  const reasons: AssessmentForecastMismatch[] = [];
  // Reject modeled behavior before the resolver opens any references.
  if (
    !frozenProfile(input.defaultProfile.profile) ||
    input.strata.some(({ profile }) => !frozenProfile(profile)) ||
    input.outages.length !== 0 ||
    input.capacity !== undefined ||
    input.strategy.kind === "phased" ||
    input.strategy.kind === "opportunistic"
  )
    reasons.push("scenario-form");
  if (input.scope.length !== 1 || input.scope[0] !== scope.rp)
    reasons.push("scope");
  if (input.snapshot !== scope.asOf || input.start !== scope.asOf)
    reasons.push("snapshot-time");
  if (input.population.digest !== scope.inventoryDigest)
    reasons.push("inventory-digest");
  if (input.policy.digest !== scope.policyDigest) reasons.push("policy-digest");
  if (
    scope.capabilitiesDigest !== null &&
    input.capabilities.digest !== scope.capabilitiesDigest
  )
    reasons.push("capabilities-digest");
  if (
    input.limits.replicates !== 1 ||
    input.limits.maxExecutedEvents > 62_500_000 ||
    input.limits.maxWallSeconds > 900
  )
    reasons.push("variant-budget");
  return reasons;
}

export async function runAssessmentForecast(
  source: {
    readonly path: string;
    readonly historyAnchor: HistoryAnchor | undefined;
    readonly out: string | undefined;
  },
  scope: AssessmentForecastScope,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
): Promise<AssessmentForecast> {
  const file = await loadSimulationFile(
    source.path,
    source.out,
    limits,
    signal,
    observe,
  );
  const { input } = file;
  const reasons =
    input.kind === "scenario-grid"
      ? (["scenario-form"] as const)
      : forecastMismatches(input, scope);
  if (input.kind === "scenario" && reasons.length === 0) {
    const report = await runFrozenInventory(
      file,
      input,
      source.historyAnchor,
      signal,
    );
    return {
      status: "linked",
      scenario: report.scenario,
      scenarioDigest: report.scenarioDigest,
      report,
    };
  }
  return {
    status: "unmatched",
    scenario: input.id,
    scenarioDigest: payloadDigest(input.kind, input),
    reasons,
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
