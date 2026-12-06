import { createHash } from "node:crypto";
import { extname } from "node:path";
import { LocalFileFault, readLocalFile } from "@latchmap/adapters/local-files";
import { inspectPostgres } from "@latchmap/adapters/source-postgresql";
import {
  SourceScanLimit,
  type SourceObservation,
  type SourceScan,
} from "@latchmap/adapters/source-scan";
import type {
  AuditSourceGap,
  AuditSourcePatternResult,
} from "@latchmap/auditor/public-result";
import {
  sourcePatterns,
  type AuditComponent,
  type AuditEnvironment,
  type AuditFact,
  type AuditSourcePattern,
  type AuditSourceSelection,
} from "@latchmap/core/audit-input";
import { CliFault } from "./fault.ts";
import type { AuditSourceReceipt } from "./public-result.ts";

export interface SelectedAuditSource {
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
const maxScanItems = 4096;
const decoder = new TextDecoder("utf-8", { fatal: true });

interface InspectedFile {
  readonly declaration: AuditSourceSelection;
  readonly component: AuditComponent;
  readonly bytes: number;
  readonly sha256: string;
  readonly patterns: readonly AuditSourcePattern[];
  readonly scan: SourceScan | null;
  readonly ambiguous: Set<SourceObservation>;
}

function scanFault(error: unknown): never {
  if (error instanceof LocalFileFault)
    throw new CliFault(error.exitCode, error.code, "/source");
  if (error instanceof SourceScanLimit)
    throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
  throw error;
}

async function inspect(
  declaration: AuditSourceSelection,
  component: AuditComponent,
  extension: string,
  bytes: Uint8Array,
): Promise<InspectedFile> {
  const patterns = sourcePatterns(declaration, component.operations);
  const artifact = {
    declaration,
    component,
    patterns,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    ambiguous: new Set<SourceObservation>(),
  };
  if (patterns.length === 0)
    return { ...artifact, scan: { observations: [], gaps: [] } };
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return { ...artifact, scan: null };
  }
  const input = {
    text,
    language: declaration.language,
    jsx: extension === ".tsx" || extension === ".jsx",
    patterns,
    fields: declaration.fields ?? [],
  };
  // Load the compiler only for a selected JS or TS file.
  const parse =
    declaration.language === "postgresql"
      ? inspectPostgres
      : (await import("@latchmap/adapters/source-typescript"))
          .inspectTypescript;
  return { ...artifact, scan: parse(input) };
}

function findAmbiguousColumns(files: ReadonlyMap<string, InspectedFile>): void {
  type Candidate = {
    file: InspectedFile;
    schema: string | undefined;
    observation: SourceObservation | null;
  };
  const columns = new Map<string, Candidate[]>();
  for (const file of files.values()) {
    if (!file.patterns.includes("postgres-column")) continue;
    const uncovered =
      !file.scan ||
      file.scan.gaps.some(({ pattern }) => pattern === "postgres-column");
    const observations = new Map<string, SourceObservation>();
    for (const item of file.scan?.observations ?? [])
      if (item.kind === "schema-limit" && item.pattern === "postgres-column")
        observations.set(item.field, item);
    for (const binding of file.declaration.fields ?? []) {
      if (binding.kind !== "column") continue;
      const observation = observations.get(binding.field) ?? null;
      if (!observation && !uncovered) continue;
      const key = `${file.component.id}:${binding.table}:${binding.column}`;
      const group = columns.get(key);
      const candidate = { file, schema: binding.schema, observation };
      if (group) group.push(candidate);
      else columns.set(key, [candidate]);
    }
  }
  // File order and the search path do not establish applied schema state.
  for (const group of columns.values()) {
    for (const { file, schema, observation } of group) {
      if (
        observation &&
        group.some(
          (other) =>
            other.file !== file &&
            (schema === undefined ||
              other.schema === undefined ||
              other.schema === schema),
        )
      )
        file.ambiguous.add(observation);
    }
  }
}

function toFact(
  id: string,
  asOf: string,
  { declaration, component, sha256 }: InspectedFile,
  observation: SourceObservation,
): AuditFact {
  const scope = {
    id,
    component: component.id,
    coverage: "complete",
    provenance: {
      source: declaration.id,
      kind: "static-source",
      version: component.version,
      at: asOf,
      artifactDigest: sha256,
      span: observation.span,
    },
  } as const;
  if (observation.kind === "configuration")
    return {
      ...scope,
      operation: "registration",
      kind: "configuration",
      key: observation.key,
      value:
        observation.key === "registration-offers"
          ? observation.value
          : observation.value.toSorted((a, b) => a - b),
    };
  const field = declaration.fields?.find(
    ({ field }) => field === observation.field,
  );
  if (!field) throw new CliFault(3, "AUDIT_SOURCE_BINDING_FAILED", "/source");
  return {
    ...scope,
    kind: "schema-limit",
    operation: field.operation,
    representation: field.representation,
    encoding: field.encoding,
    unit: observation.unit,
    field: field.field,
    boundary: "inclusive",
    constraint: observation.constraint,
    limit: observation.limit,
  };
}

function patternResults({
  declaration,
  patterns,
  scan,
  ambiguous,
}: InspectedFile): AuditSourcePatternResult[] {
  return patterns.map((pattern) => {
    if (!scan)
      return {
        pattern,
        status: "uncovered",
        matches: 0,
        gaps: [{ reason: "invalid-utf8", span: null }],
      };
    const gaps: AuditSourceGap[] = [];
    if (
      (pattern === "length-guard" || pattern === "postgres-column") &&
      (declaration.fields?.length ?? 0) === 0
    )
      gaps.push({ reason: "unbound-field", span: null });
    for (const gap of scan.gaps)
      if (gap.pattern === pattern)
        gaps.push({ reason: gap.reason, span: gap.span });
    let matches = 0;
    for (const observation of scan.observations) {
      if (observation.pattern !== pattern) continue;
      if (ambiguous.has(observation))
        gaps.push({ reason: "ambiguous-order", span: observation.span });
      else matches++;
    }
    return {
      pattern,
      status:
        gaps.length > 0 ? "uncovered" : matches > 0 ? "matched" : "no-match",
      matches,
      gaps,
    };
  });
}

export async function inspectAuditSources(
  environment: AuditEnvironment,
  requested: readonly SelectedAuditSource[],
  maxInputBytes: number,
  signal: AbortSignal,
) {
  const declarations = new Map(
    environment.sources.map((source) => [source.id, source]),
  );
  if (requested.some(({ id }) => !declarations.has(id)))
    throw new CliFault(2, "UNDECLARED_AUDIT_SOURCE", "/source");
  const paths = new Map(requested.map(({ id, path }) => [id, path]));
  const components = new Map(
    environment.components.map((component) => [component.id, component]),
  );
  const files = new Map<string, InspectedFile>();
  let remaining = maxSourceBytes;
  let scanItems = 0;
  for (const declaration of declarations.values()) {
    const path = paths.get(declaration.id);
    if (path === undefined) continue;
    const component = components.get(declaration.component);
    if (!component)
      throw new CliFault(3, "AUDIT_SOURCE_BINDING_FAILED", "/source");
    const extension = extname(path);
    if (!sourceExtensions[declaration.language].includes(extension))
      throw new CliFault(2, "AUDIT_SOURCE_LANGUAGE_MISMATCH", "/source");
    if (
      path.split("/").filter((segment) => segment !== "" && segment !== ".")
        .length > maxPathDepth
    )
      throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
    if (remaining === 0) throw new CliFault(3, "AUDIT_SOURCE_LIMIT", "/source");
    try {
      const content = await readLocalFile(
        path,
        Math.min(remaining, maxInputBytes, maxFileBytes),
        signal,
        { ownerOnly: true },
      );
      remaining -= content.byteLength;
      const file = await inspect(declaration, component, extension, content);
      scanItems +=
        (file.scan?.observations.length ?? 0) +
        (file.scan?.gaps.length ?? file.patterns.length);
      if (scanItems > maxScanItems) throw new SourceScanLimit();
      files.set(declaration.id, file);
    } catch (error) {
      scanFault(error);
    }
  }
  findAmbiguousColumns(files);
  const ids = new Set(environment.facts.map(({ id }) => id));
  const facts: AuditFact[] = [];
  const reviews = new Map<string, AuditSourcePatternResult[]>();
  const receipts: AuditSourceReceipt[] = [];
  for (const { id, component, language } of declarations.values()) {
    const file = files.get(id);
    if (!file) {
      receipts.push({ id, component, language, state: "not-selected" });
      continue;
    }
    const prefix = createHash("sha256").update(id).digest("hex").slice(0, 24);
    for (const [index, observation] of (
      file.scan?.observations ?? []
    ).entries()) {
      if (file.ambiguous.has(observation)) continue;
      const factId = `scan-${prefix}-${index + 1}`;
      if (ids.has(factId))
        throw new CliFault(2, "AUDIT_SOURCE_FACT_COLLISION", "/facts");
      ids.add(factId);
      facts.push(toFact(factId, environment.asOf, file, observation));
    }
    const patterns = patternResults(file);
    reviews.set(id, patterns);
    receipts.push({
      id,
      component,
      language,
      state: "inspected",
      bytes: file.bytes,
      sha256: file.sha256,
      patterns,
    });
  }
  return { facts, reviews, receipts };
}
