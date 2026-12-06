import {
  decodeDocument,
  ContractError,
  decodeScenarioYaml,
} from "@latchmap/adapters/contracts";
import { LocalFileFault, readLocalFile } from "@latchmap/adapters/local-files";
import { CliFault } from "./fault.ts";

export interface DocumentLimits {
  readonly maxInputBytes: number;
  readonly maxDepth: number;
}

export function decodeLocalDocument(
  bytes: Uint8Array,
  name: string,
  limits: DocumentLimits,
  allowScenarioYaml: boolean,
) {
  const options = { maxBytes: limits.maxInputBytes, maxDepth: limits.maxDepth };
  return allowScenarioYaml && /\.ya?ml$/iu.test(name)
    ? decodeScenarioYaml(bytes, options)
    : decodeDocument(bytes, options);
}

export async function readDocument(
  name: string,
  limits: DocumentLimits,
  signal: AbortSignal,
  allowScenarioYaml = false,
) {
  const bytes = await readLocalFile(name, limits.maxInputBytes, signal);
  signal.throwIfAborted();
  return decodeLocalDocument(bytes, name, limits, allowScenarioYaml);
}

export async function readScopedDocument(
  name: string,
  path: string,
  limits: DocumentLimits,
  signal: AbortSignal,
) {
  try {
    return await readDocument(name, limits, signal);
  } catch (error) {
    if (error instanceof ContractError)
      throw new ContractError(error.code, `${path}${error.path}`);
    if (error instanceof LocalFileFault)
      throw new CliFault(error.exitCode, error.code, path);
    throw error;
  }
}
