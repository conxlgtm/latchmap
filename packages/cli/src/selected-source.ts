import { readLocalFile } from "@latchmap/adapters/local-files";
import {
  auditSourceLanguages,
  type AuditSourceSelection,
} from "@latchmap/core/audit-input";
import { CliFault } from "./fault.ts";

export interface SelectedSource {
  readonly id: string;
  readonly path: string;
}

const sourceExtensions: Readonly<
  Record<AuditSourceSelection["language"], readonly string[]>
> = {
  typescript: [".ts", ".mts", ".cts", ".tsx"],
  javascript: [".js", ".mjs", ".cjs", ".jsx"],
  postgresql: [".sql"],
};
const maxSourceBytes = 16 * 1024 * 1024;
const maxFileBytes = 2 * 1024 * 1024;
const maxPathDepth = 32;

export const maxScanItems = 4096;

export function sourceLanguage(extension: string) {
  return auditSourceLanguages.find((language) =>
    sourceExtensions[language].includes(extension),
  );
}

export function scanInput(
  text: string,
  language: AuditSourceSelection["language"],
  extension: string,
) {
  return {
    text,
    language,
    jsx: extension === ".tsx" || extension === ".jsx",
    strictModule: extension === ".mjs" || extension === ".mts",
  };
}

export function checkDepth(path: string) {
  if (
    path.split("/").filter((segment) => segment !== "" && segment !== ".")
      .length > maxPathDepth
  )
    throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
}

/** Share a bounded byte allowance across the selected private inputs. */
export function sourceReader(
  maxInputBytes: number,
  signal: AbortSignal,
  aggregate = maxSourceBytes,
) {
  let remaining = Math.min(maxSourceBytes, aggregate);
  return async (path: string, ceiling = maxFileBytes) => {
    checkDepth(path);
    if (remaining <= 0) throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
    const content = await readLocalFile(
      path,
      Math.min(remaining, maxInputBytes, ceiling),
      signal,
      { ownerOnly: true },
    );
    remaining -= content.byteLength;
    return content;
  };
}
