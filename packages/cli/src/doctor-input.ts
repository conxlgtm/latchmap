import { extname, resolve } from "node:path";
import {
  ContractError,
  doctorResultSchema,
  doctorSettingsSchema,
  parseStrictJson,
} from "@latchmap/adapters/contracts";
import { LocalFileFault } from "@latchmap/adapters/local-files";
import { inspectDoctorPostgres } from "@latchmap/adapters/source-postgresql";
import {
  DoctorDataStatement,
  SourceScanLimit,
} from "@latchmap/adapters/source-scan";
import { diagnose } from "@latchmap/auditor/doctor";
import type { DoctorObservation } from "@latchmap/core/doctor-input";
import { doctorExamples } from "../../../examples/doctor.ts";
import type { parseArguments } from "./arguments.ts";
import { CliFault } from "./fault.ts";
import {
  checkDepth,
  maxScanItems,
  scanInput,
  sourceLanguage,
  sourceReader,
  type SelectedSource,
} from "./selected-source.ts";

/** Resolve names lexically. Only the protected reader may open a file. */
export function validateSelection(
  sources: SelectedSource[],
  settings?: string,
  limits?: string,
) {
  const paths = new Set<string>();
  for (const path of [limits, settings, ...sources.map((s) => s.path)]) {
    if (path === undefined) continue;
    checkDepth(path);
    const key = resolve(path);
    if (paths.has(key)) throw new CliFault(2, "DOCTOR_DUPLICATE", "/source");
    paths.add(key);
  }
  return sources
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id, path }) => {
      const extension = extname(path);
      const language = sourceLanguage(extension);
      if (!language) throw new CliFault(2, "DOCTOR_EXTENSION", "/source");
      if (settings && language !== "postgresql")
        throw new CliFault(2, "DOCTOR_OPERATOR_SQL", "/source");
      return { id, path, extension, language };
    });
}

function readSettings(bytes: Uint8Array, maxDepth: number) {
  try {
    const raw = parseStrictJson(bytes, {
      maxDepth,
      onUnsafeInteger() {
        throw new CliFault(2, "DOCTOR_SETTINGS", "/settings");
      },
    });
    const parsed = doctorSettingsSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  } catch (error) {
    if (error instanceof ContractError && error.code === "MAX_DEPTH")
      throw new CliFault(3, "DOCTOR_DEPTH", "/settings");
  }
  // Neither parser errors nor unknown property names belong in a diagnostic.
  throw new CliFault(2, "DOCTOR_SETTINGS", "/settings");
}

type Options = Extract<ReturnType<typeof parseArguments>, { kind: "doctor" }>;
interface Limits {
  maxInputBytes: number;
  maxInventoryBytes: number;
  maxDepth: number;
}

/** Feed examples through the same parsers and budgets as operator selections. */
export async function runDoctor(
  options: Options,
  limits: Limits,
  signal: AbortSignal,
) {
  const { example, profile, required } = options;
  const readSource = sourceReader(
    limits.maxInputBytes,
    signal,
    limits.maxInventoryBytes,
  );
  async function read(path: string, ceiling?: number) {
    try {
      return await readSource(path, ceiling);
    } catch (error) {
      if (error instanceof LocalFileFault && error.code === "non-private-input")
        throw new CliFault(
          2,
          "DOCTOR_PRIVATE",
          path === options.settings ? "/settings" : "/source",
        );
      throw error;
    }
  }
  const settings = options.settings
    ? readSettings(await read(options.settings, 16 * 1024), limits.maxDepth)
    : undefined;
  if (settings && settings.profile !== profile)
    throw new CliFault(2, "DOCTOR_PROFILE_MISMATCH", "/settings");
  const observations: (DoctorObservation & { alias: string })[] = [];
  const files =
    example === null
      ? options.sources
      : ([
          {
            id: "auth",
            extension: ".ts",
            language: "typescript",
            text: doctorExamples[example].ts,
          },
          {
            id: "db",
            extension: ".sql",
            language: "postgresql",
            text: doctorExamples[example].sql,
          },
        ] as const);
  let mutations = 0;
  let remaining = limits.maxInventoryBytes;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const file of files) {
    if (signal.aborted) throw new CliFault(130, "interrupted");
    const bytes =
      "text" in file ? Buffer.from(file.text) : await read(file.path);
    remaining -= bytes.length;
    if (remaining < 0 || bytes.length > limits.maxInputBytes)
      throw new CliFault(3, "input-byte-limit", "/source");
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      throw new CliFault(2, "DOCTOR_ENCODING", "/source");
    }
    const input = {
      ...scanInput(text, file.language, file.extension),
      patterns: [],
      fields: [],
    };
    try {
      const findings =
        file.language === "postgresql"
          ? inspectDoctorPostgres(input, () => {
              if (++mutations > 1024) throw new SourceScanLimit();
            })
          : (
              await import("@latchmap/adapters/source-typescript")
            ).inspectDoctorTypescript(input);
      if (observations.length + findings.length > maxScanItems)
        throw new SourceScanLimit();
      for (const finding of findings)
        observations.push({ ...finding, alias: file.id });
    } catch (error) {
      if (error instanceof DoctorDataStatement)
        throw new CliFault(2, "DOCTOR_DDL", "/source");
      if (error instanceof SourceScanLimit)
        throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
      throw error;
    }
  }
  const result = diagnose({
    observations,
    settings,
    example,
    profile,
    required,
    hasServer: files.some((f) => f.language !== "postgresql"),
    hasSchema: files.some((f) => f.language === "postgresql"),
  });
  if (!doctorResultSchema.safeParse(result).success)
    throw new CliFault(3, "INVALID_GENERATED_RESULT");
  return result;
}
