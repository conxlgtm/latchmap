import { relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { loadAccountModel } from "@latchmap/adapters/account-model";
import {
  canonicalInventoryLines,
  ContractError,
  decodeDocument,
  decodeScenarioYaml,
  defaultLimits,
  normalizeUtc,
  payloadDigest,
  policyDigests,
} from "@latchmap/adapters/contracts";
import {
  LocalFileFault,
  publishFile,
  publishLines,
  readLocalFile,
} from "@latchmap/adapters/local-files";
import {
  assess,
  AssessmentError,
  explainAccount,
  type AssessmentInput,
} from "@latchmap/auditor/assess";
import { policyInstant } from "@latchmap/core/policy-history";
import { compilePolicy } from "@latchmap/policy/compile";
import {
  populationRecords,
  populationSnapshot,
} from "@latchmap/simulator/generate";
import manifest from "../package.json" with { type: "json" };
import { parseArguments } from "./arguments.ts";
import { exampleAssessment } from "./assessment-example.ts";
import { renderAssessment } from "./assessment-presentation.ts";
import { CliFault } from "./fault.ts";
import { help } from "./help.ts";
import { renderValidation } from "./presentation.ts";
import type { PrivateAssessmentExplanation } from "./public-result.ts";
import { runSimulationExample } from "./simulation-example.ts";

type Source = "arguments" | "limits" | "gate" | "input" | "policy" | "output";
interface CommandResult {
  exitCode: 0 | 1 | 2 | 3 | 130;
  stdout: string;
  stderr: string;
}

const guidance: Record<string, string> = {
  INVALID_ARGUMENTS:
    "Use latchmap --help for the supported commands and options.",
  ASSESSMENT_INPUT_REQUIRED:
    "Supply --inventory with an owner-only inventory, or select --example. See latchmap assess --help.",
  ASSESSMENT_POLICY_REQUIRED:
    "Supply --policy with the local policy for the inventory's relying party. See latchmap assess --help.",
  SIMULATION_EXAMPLE_REQUIRED:
    "Choose a bundled run with --example deadline or --example emergency.",
  SIMULATION_JSON_REQUIRED:
    "Use --format json or omit --format. Simulation examples do not render terminal tables.",
  SOURCE_ONLY_LAB: `The lab is source-only. Obtain the tagged source checkout matching version ${manifest.version} and follow its lab instructions.`,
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
    "Use a policy with a next revision that refuses a listed source at this snapshot.",
  UNKNOWN_ACCOUNT:
    "Use a recorded account and its explicit relying party alias.",
  "non-private-input": "Use an owner-only local file.",
  "invalid-path":
    "Use an explicit local regular file without links or traversal.",
  "unsafe-directory": "Use a private directory owned by the current user.",
  "output-exists": "Choose a new unused output path.",
  "input-byte-limit": "Reduce the file size or use a supported input limit.",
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
    if (
      code === "EXPECTED_GATE" ||
      code === "EXPECTED_LIMITS" ||
      code === "EXPECTED_POLICY" ||
      code === "EXPECTED_POPULATION"
    )
      path = "/kind";
    if (code === "ASSESSMENT_POLICY_REQUIRED") path = "/policy";
    if (code === "SIMULATION_EXAMPLE_REQUIRED") path = "/example";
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
  };
  return { exitCode, stdout: "", stderr: `${JSON.stringify(diagnostic)}\n` };
}

function checkSignal(signal: AbortSignal) {
  if (signal.aborted) throw new CliFault(130, "interrupted");
}

async function readDocument(
  name: string,
  limits: { maxInputBytes: number; maxDepth: number },
  signal: AbortSignal,
  input: "json" | "validation" = "json",
) {
  const bytes = await readLocalFile(name, limits.maxInputBytes, signal);
  checkSignal(signal);
  const options = {
    maxBytes: limits.maxInputBytes,
    maxDepth: limits.maxDepth,
  };
  return input === "validation" && /\.ya?ml$/iu.test(name)
    ? decodeScenarioYaml(bytes, options)
    : decodeDocument(bytes, options);
}

async function readLimits(name: string | undefined, signal: AbortSignal) {
  if (name === undefined) return defaultLimits;
  const document = await readDocument(name, defaultLimits, signal);
  if (document.kind !== "limits") throw new CliFault(2, "EXPECTED_LIMITS");
  return document;
}

export async function runCommand(
  argv: readonly string[],
  signal: AbortSignal,
  tty = false,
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
    if (options.out !== undefined) {
      source = "output";
      // Keep the input names reserved even if another process removes a file.
      const sources =
        options.kind === "validate"
          ? [options.input, options.limits, options.gate]
          : options.kind === "generate"
            ? [options.population, options.limits]
            : options.kind === "simulate"
              ? [options.limits]
              : [
                  options.policy,
                  options.limits,
                  options.source.kind === "inventory"
                    ? options.source.path
                    : undefined,
                ];
      for (const name of sources) {
        if (name !== undefined && relative(name, options.out) === "")
          throw new CliFault(2, "output-exists");
      }
    }
    source = "limits";
    const limits = await readLimits(options.limits, signal);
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
    let text: string;
    let failedGate = false;
    if (options.kind === "validate") {
      source = "gate";
      const gate =
        options.gate === undefined
          ? undefined
          : await readDocument(options.gate, limits, signal);
      if (gate !== undefined && gate.kind !== "gate")
        throw new CliFault(2, "EXPECTED_GATE");
      source = "input";
      const document = await readDocument(
        options.input,
        limits,
        signal,
        "validation",
      );
      source = "output";
      ({ text, failedGate } = renderValidation(
        document,
        gate,
        options.format,
        options.color,
      ));
    } else if (options.kind === "simulate") {
      source = "input";
      text = `${JSON.stringify(runSimulationExample(options.example, limits, signal))}\n`;
    } else {
      source = "policy";
      const document = await readDocument(options.policy, limits, signal);
      if (document.kind !== "policy") throw new CliFault(2, "EXPECTED_POLICY");
      const policy = compilePolicy(document, policyDigests);
      source = "input";
      let input: AssessmentInput;
      if (options.source.kind === "example") {
        input = exampleAssessment(options.source.name, policy, limits);
      } else {
        const bytes = await readLocalFile(
          options.source.path,
          limits.maxInventoryBytes,
          signal,
          { ownerOnly: true },
        );
        checkSignal(signal);
        const inventory = loadAccountModel(bytes, {
          maxBytes: limits.maxInventoryBytes,
          maxDepth: limits.maxDepth,
        });
        const scopes = inventory.snapshot.scope;
        if (scopes.length !== 1) throw new CliFault(2, "ASSESSMENT_SINGLE_RP");
        if (
          scopes[0] !== policy.document.rp ||
          (options.source.rp !== undefined &&
            options.source.rp !== policy.document.rp)
        )
          throw new AssessmentError("ASSESSMENT_SCOPE_MISMATCH");
        input = { inventory, policy };
      }
      if (options.explain) {
        const explanation = explainAccount(input, options.explain.account);
        if (!explanation || explanation.rp !== options.explain.rp)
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
        const result = assess(input);
        let snapshotAgeMs: number | null = null;
        if (options.referenceTime !== undefined) {
          source = "arguments";
          snapshotAgeMs =
            policyInstant(normalizeUtc(options.referenceTime)) -
            policyInstant(result.asOf);
          if (snapshotAgeMs < 0)
            throw new CliFault(2, "REFERENCE_BEFORE_SNAPSHOT");
        }
        text = renderAssessment(
          result,
          options.format,
          options.color,
          snapshotAgeMs,
        );
      }
      source = "output";
    }
    if (Buffer.byteLength(text) > limits.maxOutputBytes)
      throw new CliFault(3, "output-byte-limit");
    // Give pending SIGINT events a turn after synchronous decoding.
    await setImmediate();
    checkSignal(signal);
    if (options.out !== undefined)
      await publishFile(options.out, Buffer.from(text), signal);
    return {
      exitCode: failedGate ? 1 : 0,
      stdout: options.out === undefined ? text : "",
      stderr: "",
    };
  } catch (error) {
    return failure(
      signal.aborted ? new CliFault(130, "interrupted") : error,
      source,
    );
  }
}
