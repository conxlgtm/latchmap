import { relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  ContractError,
  decodeDocument,
  defaultLimits,
} from "@latchmap/adapters/contracts";
import manifest from "../package.json" with { type: "json" };
import { parseArguments, usage } from "./arguments.ts";
import { CliFault } from "./fault.ts";
import { publishFile, readLocalFile } from "./files.ts";
import { renderValidation } from "./presentation.ts";

type Source = "arguments" | "limits" | "gate" | "input" | "output";
interface CommandResult {
  exitCode: 0 | 1 | 2 | 3 | 130;
  stdout: string;
  stderr: string;
}

const guidance: Record<string, string> = {
  INVALID_ARGUMENTS:
    "Use latchmap --help for the supported command and options.",
  SOURCE_ONLY_LAB: `The lab is source-only. Obtain the tagged source checkout matching version ${manifest.version} and follow its lab instructions.`,
  EXPECTED_GATE: "Use a gate document for --gate.",
  EXPECTED_LIMITS: "Use a limits document for --limits.",
  "invalid-path":
    "Use an explicit local regular file without links or traversal.",
  "unsafe-directory": "Use a private directory owned by the current user.",
  "output-exists": "Choose a new unused output path.",
  "input-byte-limit": "Reduce the file size or use a supported input limit.",
  "output-byte-limit":
    "Use a supported output limit large enough for the full result.",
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
    exitCode = code === "MAX_DEPTH" || code === "INPUT_TOO_LARGE" ? 3 : 2;
  } else if (error instanceof CliFault && Object.hasOwn(guidance, error.code)) {
    code = error.code;
    exitCode = error.exitCode;
    if (code === "EXPECTED_GATE" || code === "EXPECTED_LIMITS") path = "/kind";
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
) {
  const bytes = await readLocalFile(name, limits.maxInputBytes, signal);
  checkSignal(signal);
  return decodeDocument(bytes, {
    maxBytes: limits.maxInputBytes,
    maxDepth: limits.maxDepth,
  });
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
    if (options.kind !== "validate") {
      return {
        exitCode: 0,
        stdout: options.kind === "help" ? usage : `${manifest.version}\n`,
        stderr: "",
      };
    }
    if (options.out !== undefined) {
      source = "output";
      // Keep the input names reserved even if another process removes a file.
      for (const name of [options.input, options.limits, options.gate]) {
        if (name !== undefined && relative(name, options.out) === "")
          throw new CliFault(2, "output-exists");
      }
    }
    source = "limits";
    const limits = await readLimits(options.limits, signal);
    source = "gate";
    const gate =
      options.gate === undefined
        ? undefined
        : await readDocument(options.gate, limits, signal);
    if (gate !== undefined && gate.kind !== "gate")
      throw new CliFault(2, "EXPECTED_GATE");
    source = "input";
    const document = await readDocument(options.input, limits, signal);
    source = "output";
    const { text, failedGate } = renderValidation(
      document,
      gate,
      options.format,
      options.color,
    );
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
