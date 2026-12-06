import {
  decodeDocument,
  decodeScenarioYaml,
} from "@latchmap/adapters/contracts";
import { readLocalFile } from "@latchmap/adapters/local-files";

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
