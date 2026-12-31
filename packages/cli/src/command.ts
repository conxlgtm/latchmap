import { isAbsolute, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { InventoryLimitError } from "@latchmap/adapters/account-model";
import {
  canonicalInventoryLines,
  checkFacts,
  compareFacts,
  ContractError,
  defaultLimits,
  normalizeInventory,
  normalizeUtc,
  payloadDigest,
  policyDigests,
  projectReportFacts,
} from "@latchmap/adapters/contracts";
import {
  InventoryInputError,
  withIndexedLocalInventory,
} from "@latchmap/adapters/indexed-inventory";
import {
  LocalFileFault,
  readLocalFile,
  publishFile,
  publishLines,
  publishLinesFrom,
} from "@latchmap/adapters/local-files";
import {
  assess,
  assessmentPolicyPreview,
  AssessmentError,
  createAssessmentAccumulator,
  explainAccount,
  explainAccountBundle,
} from "@latchmap/auditor/assess";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import { policyInstant } from "@latchmap/core/policy-history";
import type { HistoryAnchor } from "@latchmap/core/policy-types";
import { compilePolicy } from "@latchmap/policy/compile";
import {
  populationRecords,
  populationSnapshot,
} from "@latchmap/simulator/generate";
import manifest from "../package.json" with { type: "json" };
import { parseArguments } from "./arguments.ts";
import { exampleAssessment } from "./assessment-example.ts";
import {
  requireAssessmentScope,
  runIntegratedAssessment,
} from "./assessment-file.ts";
import {
  assessmentReport,
  renderAssessment,
} from "./assessment-presentation.ts";
import {
  readPolicyHistoryAnchor,
  renderAudit,
  runAuditFile,
} from "./audit-file.ts";
import { copyExamples } from "./copy-examples.ts";
import {
  decodeLocalDocument,
  readDocument,
  type ObserveInput,
} from "./document-input.ts";
import { runDoctor } from "./doctor-input.ts";
import { renderDoctor } from "./doctor-terminal.ts";
import { CliFault } from "./fault.ts";
import { help } from "./help.ts";
import { readInventory, readValidationInput } from "./inventory-input.ts";
import { renderIndexedValidation, renderValidation } from "./presentation.ts";
import {
  providerTotalsFacts,
  renderProviderTotals,
} from "./provider-workflow.ts";
import {
  renderHtmlAssessmentSummary,
  renderHtmlReport,
} from "./report-html.ts";
import type {
  AggregateReport,
  PrivateAssessmentExplanation,
} from "./public-result.ts";
import { beginResultCapture } from "./result-capture.ts";
import { readSavedArtifact, renderSavedReport } from "./saved-report.ts";
import {
  renderComparison,
  renderReportCheck,
  renderReviewHtml,
} from "./comparison-presentation.ts";
import { runSimulationExample } from "./simulation-example.ts";
import { renderSimulationFile, runSimulationFile } from "./simulation-file.ts";

type Source =
  | "arguments"
  | "limits"
  | "gate"
  | "input"
  | "before"
  | "after"
  | "policy"
  | "output";
interface CommandResult {
  exitCode: 0 | 1 | 2 | 3 | 130;
  stdout: string;
  stderr: string;
}

const guidance: Record<string, string> = {
  DOCTOR_SOURCE:
    "Select up to 64 owner-only copies with distinct safe aliases, e.g. --source auth=auth.ts.",
  DOCTOR_PROFILE: "Choose generic, better-auth, supabase or keycloak.",
  DOCTOR_EXAMPLE:
    "Run a synthetic example alone. Select files separately to check a requirement.",
  DOCTOR_DETAIL: "Use --detail with --format terminal.",
  DOCTOR_REQUIREMENT:
    "Use each supported structural ID once. See latchmap doctor --help.",
  DOCTOR_GATE_SOURCE:
    "Select a source to check, e.g. --source db=auth.sql --require event-link.",
  DOCTOR_SETTINGS_REQUIRED:
    "Pair --settings with --profile supabase or --profile keycloak only.",
  DOCTOR_DUPLICATE:
    "Supply each file only once across sources, settings and limits.",
  DOCTOR_EXTENSION:
    "Select a JS or TS server file, or a .sql file with PostgreSQL table declarations.",
  DOCTOR_OPERATOR_SQL:
    "Add only schema SQL to an operator profile. Inspect server code separately.",
  DOCTOR_SETTINGS:
    "Use a strict doctor-settings 1.0 summary with all keys. Use null for unknowns. Omit raw exports.",
  DOCTOR_PROFILE_MISMATCH: "Use the profile named in the settings summary.",
  DOCTOR_DEPTH: "Reduce the settings depth or check the selected depth limit.",
  DOCTOR_ENCODING: "Choose a valid UTF-8 source copy.",
  DOCTOR_DDL:
    "Select schema-only PostgreSQL CREATE TABLE statements. Remove data statements and rows.",
  DOCTOR_PRIVATE:
    "Use a fresh owner-only copy in a private directory. Leave the original unchanged.",
  INVALID_ARGUMENTS:
    "Use latchmap --help for the supported commands and options.",
  REPORT_INPUT_REQUIRED: "Supply an owner-only saved result with --input.",
  COMPARISON_INPUT_REQUIRED:
    "Supply both --before and --after with owner-only bundles.",
  CHECK_INPUT_REQUIRED:
    "Supply --input with an owner-only saved result or comparison.",
  CHECK_GATE_REQUIRED: "Supply --gate with a saved-report gate document.",
  EXPECTED_REPORT_GATE:
    "Set the gate target to saved-report and define the required conditions.",
  EXPECTED_COVERAGE_GATE:
    "Use an input coverage gate with validate. Use check for saved reports.",
  CHECK_INPUT_KIND:
    "Use an original saved result or comparison, not a previous check.",
  SHARE_RESULT_REQUIRED:
    "Create a share copy from an original saved result, not a comparison or check.",
  REPORT_SUMMARY_FORMAT:
    "Use --summary with --format html, without --share or --detail.",
  REPORT_SUMMARY_INPUT:
    "Use an account assessment saved with --bundle, or omit --summary for the full report.",
  BUNDLE_JSON_REQUIRED: "Use --bundle with JSON, not a terminal format.",
  EXPECTED_RESULT_BUNDLE:
    "Save the aggregate result with --bundle, then use that file.",
  INVALID_GENERATED_RESULT:
    "The installed CLI produced inconsistent result data. No report was saved.",
  RESULT_GATE_UNAVAILABLE:
    "Remove --gate. Input coverage gates do not evaluate saved results.",
  AUDIT_ENVIRONMENT_REQUIRED: "Supply a local --environment manifest.",
  EXPECTED_ENVIRONMENT: "Use an environment document for --environment.",
  EXPECTED_RULE_CONFIGURATION: "Use a rule-configuration document for --rules.",
  EXPECTED_AUDIT_CAPABILITIES: "Use a capabilities or registry document.",
  INVALID_AUDIT_SOURCE:
    "Use --source ALIAS=PATH once for each declared source alias.",
  UNDECLARED_AUDIT_SOURCE:
    "Select an alias from the environment's sources list.",
  AUDIT_SOURCE_LANGUAGE_MISMATCH:
    "Choose a file with the extension for the declared language.",
  AUDIT_SOURCE_LIMIT:
    "Select fewer or smaller source files, with less nesting.",
  AUDIT_SOURCE_BINDING_FAILED:
    "Check the selected source's field and component declarations.",
  AUDIT_SOURCE_FACT_COLLISION:
    "Use fact aliases that do not conflict with the generated scan evidence.",
  AUDIT_REFERENCE_TIME_REQUIRED:
    "Supply an explicit UTC --reference-time when using waivers.",
  AUDIT_REFERENCE_BEFORE_ENVIRONMENT:
    "Use a reference time at or after the environment snapshot.",
  AUDIT_EVALUATION_FAILED:
    "Check the installed rule version and the evidence for this rule. No audit was produced.",
  AUDIT_POLICY_SCOPE_MISMATCH:
    "Use a policy for the environment's relying party.",
  AUDIT_INVENTORY_SCOPE_MISMATCH:
    "Use a single-RP inventory for the environment's relying party and snapshot time.",
  "scratch-in-input-directory":
    "Set TMPDIR to a private directory outside the CSV input.",
  NORMALIZE_INPUT_REQUIRED: "Supply --input with a private inventory file.",
  NORMALIZE_OUTPUT_REQUIRED: "Supply --out with a new .ndjson or .jsonl path.",
  EXAMPLES_OUTPUT_REQUIRED: "Supply --out with a new local directory.",
  EXAMPLES_DATA_INVALID:
    "Check or reinstall the approved package. Its bundled examples are missing or do not match their checksums.",
  ASSESSMENT_INPUT_REQUIRED:
    "Supply an owner-only --inventory, explicit --provider-totals, or --example. See latchmap assess --help.",
  ASSESSMENT_POLICY_REQUIRED:
    "Supply --policy with the local policy for the inventory's relying party. See latchmap assess --help.",
  ASSESSMENT_ENVIRONMENT_REQUIRED:
    "Add --environment with a local manifest for audit or test evidence.",
  INVALID_ASSESSMENT_ATTACHMENTS:
    "Use an inventory assessment without --explain-account and distinct local attachments.",
  EXPECTED_LAB_RESULT:
    "Use a versioned synthetic lab-result document for --test-evidence.",
  SIMULATION_SOURCE_REQUIRED:
    "Supply --scenario with a local scenario, or select a bundled --example. See latchmap simulate --help.",
  SIMULATION_JSON_REQUIRED:
    "Use --format json or omit --format. Simulation examples do not render terminal tables.",
  EXPECTED_SCENARIO: "Use a supported scenario or a JSON scenario grid.",
  EXPECTED_PROVIDER_TOTALS: "Use a provider-totals document at this location.",
  SIMULATION_POPULATION_KIND_MISMATCH:
    "The population file must match its declared kind. Use an explicit inventory or provider-totals reference for partial inputs.",
  SIMULATION_FROZEN_REQUIRED:
    "Use a frozen provider scenario with no assumed sign-in, enrollment, or recovery events. See latchmap simulate --help.",
  SIMULATION_PROVIDER_GRID_UNSUPPORTED:
    "Run the frozen provider scenario on its own, not through a synthetic grid.",
  SIMULATION_PROVIDER_OVERRIDE_UNSUPPORTED:
    "A frozen provider scenario already names its input. Omit --inventory.",
  EXPECTED_HISTORY_ANCHOR:
    "Supply an operator-approved policy history anchor document.",
  AUDIT_ANCHOR_REQUIRES_POLICY:
    "Supply the policy to compare with this history anchor.",
  SIMULATION_ANCHOR_MISMATCH:
    "Supply the expected head and policy digest for this RP, or omit the anchor.",
  SIMULATION_GRID_OVERRIDE_UNSUPPORTED:
    "Use history or inventory overrides with a single scenario, not a grid.",
  SIMULATION_ARTIFACT_MISMATCH:
    "Use the declared artifact kind and its normalized digest.",
  CAPABILITY_DIGEST_MISMATCH:
    "Use the capability evidence named and bound in the scenario.",
  SIMULATION_SCOPE_MISMATCH:
    "Match the relying party and observation time of the scope, population and policy.",
  SIMULATION_DEADLINE_NOT_ENFORCED:
    "Use a policy that refuses the named sources starting at the declared cutoff.",
  SIMULATION_INCIDENT_NOT_ENFORCED:
    "Use a matching incident for a named source at the incident time.",
  SIMULATION_INPUT_BUDGET:
    "Reduce the number and size of referenced input documents.",
  SIMULATION_ACCOUNT_LIMIT:
    "Reduce the modeled population or raise the scenario account limit.",
  SIMULATION_EVENT_LIMIT:
    "Reduce the account or observation workload, or use a supported event limit.",
  SIMULATION_TIME_LIMIT:
    "Reduce the modeled workload, or use a supported wall-time limit.",
  SIMULATION_VIEW_LIMIT: "Request fewer observations or replicates.",
  SIMULATION_LINEAGE_LIMIT:
    "Reduce the synthetic enrollment lineage depth or population.",
  SIMULATION_ACCOUNT_CHILD_LIMIT: "Reduce the modeled records per account.",
  SIMULATION_ROW_LIMIT: "Use a smaller mapped inventory for this projection.",
  PENDING_EVENT_LIMIT:
    "Reduce overlapping modeled attempts or use a supported pending-event limit.",
  SCENARIO_GRID_ARTIFACT_MISMATCH:
    "Use the scenario and normalized digest named by the grid.",
  SCENARIO_GRID_SINGLE_REPLICATE_REQUIRED:
    "Use one replicate and no account trace per grid arm.",
  SCENARIO_GRID_BASELINE_MISMATCH:
    "Match the population, scope, window, algorithms and goal across settings.",
  SCENARIO_GRID_INCOMPATIBLE_PAIR:
    "Match return slots, return rates and baseline alternative rates within each pair.",
  SCENARIO_GRID_ACCOUNT_LIMIT:
    "Reduce the accounts, arms or seeds in the grid.",
  SCENARIO_GRID_EVENT_LIMIT:
    "Lower the declared event ceilings or reduce the arms or seeds.",
  SCENARIO_GRID_TIME_LIMIT:
    "Reduce the grid workload or use a supported wall-time limit.",
  POPULATION_MATERIALIZATION_LIMIT:
    "Use the lazy population or a smaller equivalent expanded inventory.",
  EXPANDED_POPULATION_MISMATCH:
    "Use the same synthetic identities, scope, and normalized facts as the scenario population.",
  SOURCE_ONLY_LAB: `The lab is source-only. Follow the lab instructions in the checkout that built this CLI (${manifest.version}). For a published release, use the matching tagged source checkout.`,
  EXPECTED_GATE: "Use a gate document for --gate.",
  EXPECTED_LIMITS: "Use a limits document for --limits.",
  EXPECTED_POLICY: "Use a local policy document for --policy.",
  EXPECTED_POPULATION:
    "Use a bounded synthetic population document for --population.",
  ASSESSMENT_SCOPE_MISMATCH:
    "Use the same relying party alias in the snapshot, policy, and --rp when required.",
  ASSESSMENT_SINGLE_RP:
    "Use an inventory with exactly one declared relying party.",
  REFERENCE_BEFORE_SNAPSHOT: "Use a reference time at or after the snapshot.",
  AMBIGUOUS_RETIREMENT_SET:
    "Put a dated refusal of at least one listed source in the first revision after the snapshot.",
  INCOMPATIBLE_PLANNED_POLICY:
    "Use a next revision that changes sign-in and recovery only by refusing the listed source algorithms. Use a supported simulation for other changes.",
  UNKNOWN_ACCOUNT:
    "Use a recorded account and its explicit relying party alias.",
  "non-private-input": "Use an owner-only local file.",
  "non-private-input-directory": "Use an owner-only local CSV directory.",
  "missing-bundle-file":
    "Supply the manifest or the table named at this location.",
  "invalid-path": "Use an explicit local path without links or traversal.",
  "output-in-input-directory":
    "Choose a new output path outside the CSV input directory.",
  "unsafe-directory": "Use a private directory owned by the current user.",
  "output-exists": "Choose a new unused output path.",
  "input-byte-limit": "Reduce the file size or use a supported input limit.",
  "input-record-limit":
    "Reduce the bytes on this line or use a supported record limit.",
  "unterminated-record":
    "Supply a complete finished inventory ending with a newline.",
  "output-byte-limit":
    "Use a supported output limit large enough for the full result.",
  "output-record-limit":
    "Use a supported record limit large enough for every complete line.",
  "generation-time-limit":
    "Reduce the synthetic population to fit the generation deadline.",
  "input-changed": "Use a stable local copy of the input.",
  "unsupported-filesystem":
    "Use a local filesystem that supports safe publication.",
  "file-io": "Check the file, directory, permissions, and available storage.",
  "stream-write": "Check the output stream and available storage.",
  interrupted: "Run the command again when ready.",
};

export function failure(error: unknown, source: Source): CommandResult {
  let code = "execution-failure";
  let path = "";
  let fix = "Check the installation and available resources.";
  let exitCode: 2 | 3 | 130 = 3;
  if (error instanceof ContractError) {
    ({ code, path, message: fix } = error);
    exitCode =
      error instanceof InventoryLimitError ||
      code === "MAX_DEPTH" ||
      code === "INPUT_TOO_LARGE" ||
      code === "POPULATION_RESOURCE_LIMIT"
        ? 3
        : 2;
    if (
      source === "policy" &&
      code === "DUPLICATE_REFERENCE" &&
      (path.startsWith("/sources/") || path.startsWith("/targets/"))
    )
      fix = "List each algorithm only once in this policy list.";
  } else if (
    (error instanceof CliFault || error instanceof LocalFileFault) &&
    Object.hasOwn(guidance, error.code)
  ) {
    code = error.code;
    exitCode = error.exitCode;
    path = error.path;
    if (
      path === "" &&
      (code === "EXPECTED_GATE" ||
        code === "EXPECTED_LIMITS" ||
        code === "EXPECTED_POLICY" ||
        code === "EXPECTED_POPULATION")
    )
      path = "/kind";
    if (code === "ASSESSMENT_POLICY_REQUIRED") path = "/policy";
    fix = guidance[code] ?? fix;
  } else if (
    error instanceof AssessmentError &&
    Object.hasOwn(guidance, error.code)
  ) {
    code = error.code;
    exitCode = 2;
    fix = guidance[code] ?? fix;
  }
  const diagnostic = {
    disposition: {
      execution: "failed",
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "not-evaluated",
    },
    source,
    code,
    path,
    fix,
    ...(error instanceof InventoryInputError
      ? {
          diagnostics: {
            count: error.issues.length,
            stopped: error.stopped,
            issues: error.issues.map(({ code, path, message }) => ({
              code,
              path,
              fix: message,
            })),
          },
        }
      : {}),
  };
  return { exitCode, stdout: "", stderr: `${JSON.stringify(diagnostic)}\n` };
}

function checkSignal(signal: AbortSignal) {
  if (signal.aborted) throw new CliFault(130, "interrupted");
}

async function readLimits(
  name: string | undefined,
  signal: AbortSignal,
  ownerOnly: boolean,
  observe?: ObserveInput,
) {
  if (name === undefined) return defaultLimits;
  const document = await readDocument(
    name,
    defaultLimits,
    signal,
    false,
    observe && ((bytes) => observe("limits", bytes)),
    { ownerOnly },
  );
  if (document.kind !== "limits") throw new CliFault(2, "EXPECTED_LIMITS");
  return document;
}

async function readAssessmentPolicy(
  name: string,
  limits: Parameters<typeof readDocument>[1],
  signal: AbortSignal,
  historyAnchor?: HistoryAnchor,
  observe?: ObserveInput,
) {
  const document = await readDocument(
    name,
    limits,
    signal,
    false,
    observe && ((bytes) => observe("policy", bytes)),
  );
  if (document.kind !== "policy") throw new CliFault(2, "EXPECTED_POLICY");
  return compilePolicy(document, policyDigests, historyAnchor);
}

function snapshotAge(asOf: string, referenceTime: string | undefined) {
  if (referenceTime === undefined) return null;
  const age = policyInstant(normalizeUtc(referenceTime)) - policyInstant(asOf);
  if (age < 0) throw new CliFault(2, "REFERENCE_BEFORE_SNAPSHOT");
  return age;
}

async function completeText(
  text: string,
  maxBytes: number,
  signal: AbortSignal,
  out: string | undefined,
  failedGate = false,
): Promise<CommandResult> {
  if (Buffer.byteLength(text) > maxBytes)
    throw new CliFault(3, "output-byte-limit");
  // Give pending SIGINT events a turn after synchronous decoding.
  await setImmediate();
  checkSignal(signal);
  if (out !== undefined) await publishFile(out, Buffer.from(text), signal);
  return {
    exitCode: failedGate ? 1 : 0,
    stdout: out === undefined ? text : "",
    stderr: "",
  };
}

export async function runCommand(
  argv: readonly string[],
  signal: AbortSignal,
  tty = false,
  columns = 80,
): Promise<CommandResult> {
  let source: Source = "arguments";
  try {
    checkSignal(signal);
    const options = parseArguments(argv, tty);
    if (options.kind === "help" || options.kind === "version") {
      return {
        exitCode: 0,
        stdout:
          options.kind === "help"
            ? help(options.command)
            : `${manifest.version}\n`,
        stderr: "",
      };
    }
    if (options.kind === "examples") {
      source = "output";
      await copyExamples(options.out, signal);
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (options.out !== undefined) {
      source = "output";
      // Keep the input names reserved even if another process removes a file.
      const sources = [options.limits];
      switch (options.kind) {
        case "validate":
        case "check":
          sources.push(options.input, options.gate);
          break;
        case "compare":
          sources.push(options.before, options.after);
          break;
        case "report":
          sources.push(options.input);
          break;
        case "normalize":
          sources.push(options.input);
          break;
        case "generate":
          sources.push(options.population);
          break;
        case "assess":
          sources.push(options.policy, options.historyAnchor);
          if (options.integration) {
            const {
              environment,
              capabilities,
              rules,
              sources: selected,
              variants,
              testEvidence,
            } = options.integration;
            sources.push(
              environment,
              capabilities,
              rules,
              ...selected.map(({ path }) => path),
              ...variants,
              ...testEvidence,
            );
          }
          if (options.source.kind !== "example")
            sources.push(options.source.path);
          break;
        case "doctor":
          sources.push(options.settings, ...options.sources.map((s) => s.path));
          break;
        case "audit":
          sources.push(
            options.environment,
            options.inventory,
            options.policy,
            options.historyAnchor,
            options.capabilities,
            options.rules,
            ...options.sources.map(({ path }) => path),
          );
          break;
        case "simulate":
          // The scenario reader also reserves the files named by the scenario.
          break;
      }
      for (const name of sources) {
        if (name !== undefined && relative(name, options.out) === "")
          throw new CliFault(2, "output-exists");
      }
    }
    source = "limits";
    const capture =
      (options.kind === "assess" ||
        options.kind === "audit" ||
        options.kind === "simulate") &&
      options.bundle
        ? beginResultCapture(options)
        : undefined;
    const limits = await readLimits(
      options.limits,
      signal,
      options.kind === "doctor",
      capture?.raw,
    );
    if (options.kind === "doctor") {
      source = "input";
      const report = await runDoctor(options, limits, signal);
      source = "output";
      const text =
        options.format === "json"
          ? JSON.stringify(report) + "\n"
          : renderDoctor(report, {
              detail: options.detail,
              color: options.color,
              aliases: options.sources.map(({ id }) => id),
              columns: tty && options.out === undefined ? columns : 80,
            });
      return await completeText(
        text,
        limits.maxOutputBytes,
        signal,
        options.out,
        report.gate.status === "failed",
      );
    }
    if (options.kind === "normalize") {
      source = "input";
      const location = relative(options.input, options.out);
      if (
        !isAbsolute(location) &&
        location !== ".." &&
        !location.startsWith("../")
      )
        throw new CliFault(2, "output-in-input-directory");
      await publishLinesFrom(options.out, limits, signal, async (write) => {
        const indexed = await withIndexedLocalInventory(
          options.input,
          limits,
          signal,
          async (input) => {
            await write(input.lines());
          },
          options.out,
        );
        if (indexed === undefined) {
          const input = await readInventory(options.input, limits, signal);
          await write(normalizeInventory(input).lines());
        }
        source = "output";
      });
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (options.kind === "generate") {
      source = "input";
      const population = await readDocument(options.population, limits, signal);
      if (population.kind !== "population")
        throw new CliFault(2, "EXPECTED_POPULATION");
      source = "output";
      const deadline = AbortSignal.timeout(60 * 60 * 1000);
      const header = {
        kind: "inventory",
        schemaVersion: "1.0",
        snapshot: populationSnapshot(population),
      };
      const sourceDigest = payloadDigest("population", population);
      const lines = canonicalInventoryLines(
        header,
        populationRecords(population, sourceDigest),
      );
      try {
        await publishLines(
          options.out,
          lines,
          limits,
          AbortSignal.any([signal, deadline]),
        );
      } catch (error) {
        if (!signal.aborted && deadline.aborted)
          throw new CliFault(3, "generation-time-limit");
        throw error;
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (options.kind === "compare") {
      source = "before";
      const before = await readSavedArtifact(options.before, limits, signal);
      if (before.kind !== "result")
        throw new CliFault(2, "EXPECTED_RESULT_BUNDLE", "/before");
      source = "after";
      const after =
        options.before === options.after
          ? before
          : await readSavedArtifact(options.after, limits, signal);
      if (after.kind !== "result")
        throw new CliFault(2, "EXPECTED_RESULT_BUNDLE", "/after");
      const prior = projectReportFacts(before);
      const result = compareFacts(
        prior,
        after === before ? prior : projectReportFacts(after),
      );
      source = "output";
      return await completeText(
        renderComparison(result, options.format),
        limits.maxOutputBytes,
        signal,
        options.out,
      );
    }
    if (options.kind === "check") {
      source = "gate";
      const gate = await readDocument(options.gate, limits, signal);
      if (gate.kind !== "gate" || !("target" in gate))
        throw new CliFault(2, "EXPECTED_REPORT_GATE", "/gate");
      source = "input";
      const report = await readSavedArtifact(options.input, limits, signal);
      if (report.kind === "check-result")
        throw new CliFault(2, "CHECK_INPUT_KIND", "/input");
      const input =
        report.kind === "result"
          ? { kind: "result" as const, facts: projectReportFacts(report) }
          : report;
      const inputFamily =
        input.kind === "result"
          ? input.facts.family
          : input.payload.after.family;
      const checked = checkFacts(input, gate);
      source = "output";
      return await completeText(
        renderReportCheck(checked, options.format, false, inputFamily),
        limits.maxOutputBytes,
        signal,
        options.out,
        checked.disposition.gate === "fail",
      );
    }
    if (options.kind === "report") {
      source = "input";
      const bundle = await readSavedArtifact(options.input, limits, signal);
      if (
        options.format === "html" &&
        options.shareThreshold !== undefined &&
        bundle.kind !== "result"
      )
        throw new CliFault(2, "SHARE_RESULT_REQUIRED", "/share");
      if (options.format === "html" && options.summary) {
        if (
          bundle.kind !== "result" ||
          bundle.payload.report.basis !== "point-in-time-model"
        )
          throw new CliFault(2, "REPORT_SUMMARY_INPUT", "/input");
        source = "output";
        return await completeText(
          renderHtmlAssessmentSummary(
            bundle.payload.report,
            bundle.disposition,
          ),
          limits.maxOutputBytes,
          signal,
          options.out,
        );
      }
      source = "output";
      const text =
        bundle.kind !== "result"
          ? options.format === "html"
            ? renderReviewHtml(bundle)
            : bundle.kind === "comparison"
              ? renderComparison(bundle, options.format, options.detail)
              : renderReportCheck(bundle, options.format, options.detail)
          : options.format === "html"
            ? renderHtmlReport(bundle, options.shareThreshold)
            : renderSavedReport(
                bundle,
                options.format,
                options.color,
                options.detail,
              );
      return await completeText(
        text,
        limits.maxOutputBytes,
        signal,
        options.out,
      );
    }
    let text: string;
    let failedGate = false;
    const { format, color } = options;
    function emit<R extends AggregateReport>(
      report: R,
      render: (
        report: R,
        format: "json" | "terminal",
        color: boolean,
      ) => string,
    ) {
      return capture
        ? `${JSON.stringify(capture.finish(report, limits))}\n`
        : render(report, format, color);
    }
    if (options.kind === "validate") {
      source = "gate";
      const gate =
        options.gate === undefined
          ? undefined
          : await readDocument(options.gate, limits, signal);
      if (gate !== undefined && gate.kind !== "gate")
        throw new CliFault(2, "EXPECTED_GATE");
      if (gate !== undefined && "target" in gate)
        throw new CliFault(2, "EXPECTED_COVERAGE_GATE", "/gate");
      source = "input";
      const indexed = await withIndexedLocalInventory(
        options.input,
        limits,
        signal,
        (input) =>
          renderIndexedValidation(input, gate, options.format, options.color),
        options.out,
      );
      ({ text, failedGate } =
        indexed?.value ??
        renderValidation(
          await readValidationInput(options.input, limits, signal),
          gate,
          options.format,
          options.color,
        ));
      source = "output";
    } else if (options.kind === "audit") {
      source = "input";
      text = emit(
        await runAuditFile(options, limits, signal, capture?.raw),
        renderAudit,
      );
      source = "output";
    } else if (options.kind === "simulate") {
      source = "input";
      text =
        options.source.kind === "example"
          ? emit(
              runSimulationExample(options.source.name, limits, signal),
              (report) => `${JSON.stringify(report)}\n`,
            )
          : emit(
              await runSimulationFile(
                options.source,
                options.out,
                limits,
                signal,
                capture?.raw,
              ),
              renderSimulationFile,
            );
      source = "output";
    } else if (options.source.kind === "provider-totals") {
      source = "policy";
      const policy = await readAssessmentPolicy(
        options.policy,
        limits,
        signal,
        undefined,
        capture?.raw,
      );
      source = "input";
      const path = options.source.path;
      const bytes = await readLocalFile(path, limits.maxInputBytes, signal, {
        ownerOnly: true,
      });
      capture?.raw("provider-totals", bytes);
      const totals = decodeLocalDocument(bytes, path, limits, false);
      if (totals.kind !== "provider-totals")
        throw new CliFault(2, "EXPECTED_PROVIDER_TOTALS", "/kind");
      const preview = assessmentPolicyPreview(policy, {
        asOf: totals.asOf,
        scope: [totals.rp],
      });
      source = "arguments";
      const snapshotAgeMs = snapshotAge(totals.asOf, options.referenceTime);
      source = "output";
      text = emit(
        {
          ...providerTotalsFacts(totals),
          ...preview,
          command: "assess",
          snapshotAgeMs,
        },
        renderProviderTotals,
      );
    } else if (options.integration && options.source.kind === "inventory") {
      source = "policy";
      const historyAnchor = await readPolicyHistoryAnchor(
        options.historyAnchor,
        limits,
        signal,
        capture?.raw,
      );
      const policy = await readAssessmentPolicy(
        options.policy,
        limits,
        signal,
        historyAnchor,
        capture?.raw,
      );
      source = "input";
      const { result, snapshotAgeMs, integration } =
        await runIntegratedAssessment(
          {
            path: options.source.path,
            rp: options.source.rp,
            out: options.out,
            evidence: options.integration,
          },
          policy,
          historyAnchor,
          limits,
          signal,
          capture?.raw,
        );
      text = emit(
        assessmentReport(result, snapshotAgeMs, integration),
        renderAssessment,
      );
      source = "output";
    } else {
      source = "policy";
      const historyAnchor = await readPolicyHistoryAnchor(
        options.historyAnchor,
        limits,
        signal,
        capture?.raw,
      );
      const policy = await readAssessmentPolicy(
        options.policy,
        limits,
        signal,
        historyAnchor,
        capture?.raw,
      );
      source = "input";
      const trace = options.explain;
      function evaluate(input: Parameters<typeof assess>[0]) {
        return trace === undefined
          ? ({ kind: "assessment", result: assess(input) } as const)
          : ({
              kind: "explanation",
              explanation: explainAccount(input, trace.account),
            } as const);
      }
      let evaluation: ReturnType<typeof evaluate>;
      const inputSource = options.source;
      if (inputSource.kind === "example") {
        evaluation = evaluate(
          exampleAssessment(
            inputSource.name,
            policy,
            limits,
            capture?.semantics,
          ),
        );
      } else {
        const policyRp = policy.document.rp;
        const indexed = await withIndexedLocalInventory(
          inputSource.path,
          limits,
          signal,
          async (inventory): Promise<ReturnType<typeof evaluate>> => {
            requireAssessmentScope(
              inventory.facts.snapshot.scope,
              policyRp,
              inputSource.rp,
            );
            const input = { inventory: inventory.facts, policy };
            const evidence = inventory.evidenceFor(policyRp);
            if (trace !== undefined) {
              const account = await inventory.account(policyRp, trace.account);
              return {
                kind: "explanation",
                explanation: explainAccountBundle(input, account, evidence),
              };
            }
            const accumulator = createAssessmentAccumulator(input);
            for await (const bundle of inventory.accounts())
              accumulator.count(bundle, evidence);
            if (capture)
              capture.semantics("inventory", await inventory.digest());
            return { kind: "assessment", result: accumulator.finish() };
          },
          options.out,
        );
        if (indexed !== undefined) evaluation = indexed.value;
        else {
          const document = await readInventory(
            inputSource.path,
            limits,
            signal,
            capture && { onBytes: (bytes) => capture.raw("inventory", bytes) },
          );
          if (capture)
            capture.semantics(
              "inventory",
              normalizeInventory(document).digest(),
            );
          const inventory = takeAccountBundles(document);
          requireAssessmentScope(
            inventory.snapshot.scope,
            policyRp,
            inputSource.rp,
          );
          evaluation = evaluate({ inventory, policy });
        }
      }
      if (evaluation.kind === "explanation") {
        const { explanation } = evaluation;
        if (!explanation || explanation.rp !== trace?.rp)
          throw new CliFault(2, "UNKNOWN_ACCOUNT");
        const report: PrivateAssessmentExplanation = {
          kind: "result",
          schemaVersion: "1.0",
          command: "assess",
          basis: "private-account-explanation",
          ...explanation,
        };
        text = `${JSON.stringify(report)}\n`;
      } else {
        const { result } = evaluation;
        source = "arguments";
        const snapshotAgeMs = snapshotAge(result.asOf, options.referenceTime);
        text = emit(assessmentReport(result, snapshotAgeMs), renderAssessment);
      }
      source = "output";
    }
    return await completeText(
      text,
      limits.maxOutputBytes,
      signal,
      options.out,
      failedGate,
    );
  } catch (error) {
    return failure(
      signal.aborted ? new CliFault(130, "interrupted") : error,
      source,
    );
  }
}
