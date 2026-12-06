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
const maxSqlMutations = 1024;
const maxScanItems = 4096;
const decoder = new TextDecoder("utf-8", { fatal: true });

interface SqlMutations {
  readonly tables: ReadonlyMap<
    string,
    ReadonlyMap<string | null, ReadonlySet<string | undefined>>
  >;
  readonly descendantColumns: ReadonlySet<string | null>;
  readonly unscoped: boolean;
}

interface InspectedFile {
  readonly declaration: AuditSourceSelection;
  readonly component: AuditComponent;
  readonly bytes: number;
  readonly sha256: string;
  readonly patterns: readonly AuditSourcePattern[];
  readonly scan: SourceScan | null;
  readonly sqlMutations?: SqlMutations;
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
    strictModule: extension === ".mjs" || extension === ".mts",
    patterns,
    fields: declaration.fields ?? [],
  };
  if (declaration.language === "postgresql") {
    const tables = new Map<
      string,
      Map<string | null, Set<string | undefined>>
    >();
    const descendantColumns = new Set<string | null>();
    let unscoped = false;
    let count = 0;
    const scan = inspectPostgres(input, (relation, column, descendants) => {
      if (!relation) {
        unscoped = true;
        return;
      }
      if (descendants) descendantColumns.add(column);
      let columns = tables.get(relation.table);
      if (!columns) {
        columns = new Map<string | null, Set<string | undefined>>();
        tables.set(relation.table, columns);
      }
      let schemas = columns.get(column);
      if (!schemas) {
        schemas = new Set<string | undefined>();
        columns.set(column, schemas);
      }
      if (schemas.has(relation.schema)) return;
      if (++count > maxSqlMutations) throw new SourceScanLimit();
      schemas.add(relation.schema);
    });
    return {
      ...artifact,
      scan,
      sqlMutations: { tables, descendantColumns, unscoped },
    };
  }
  // Load the compiler only for a selected JS or TS file.
  const { inspectTypescript } =
    await import("@latchmap/adapters/source-typescript");
  return { ...artifact, scan: inspectTypescript(input) };
}

function findAmbiguousColumns(files: ReadonlyMap<string, InspectedFile>): void {
  function matchesSchema(
    schemas: ReadonlySet<string | undefined> | undefined,
    schema: string | undefined,
  ) {
    return (
      schemas !== undefined &&
      (schema === undefined || schemas.has(undefined) || schemas.has(schema))
    );
  }
  for (const file of files.values()) {
    for (const observation of file.scan?.observations ?? []) {
      if (
        observation.kind !== "schema-limit" ||
        observation.pattern !== "postgres-column"
      )
        continue;
      const binding = file.declaration.fields?.find(
        ({ field }) => field === observation.field,
      );
      if (!binding || binding.kind !== "column") continue;
      for (const other of files.values()) {
        if (
          other === file ||
          other.component.id !== file.component.id ||
          other.declaration.language !== "postgresql"
        )
          continue;
        const otherMutations = other.sqlMutations;
        const columns = otherMutations?.tables.get(binding.table);
        // Unqualified names can refer to the same column under a search path.
        if (
          !other.scan ||
          otherMutations?.unscoped ||
          otherMutations?.descendantColumns.has(null) ||
          otherMutations?.descendantColumns.has(binding.column) ||
          matchesSchema(columns?.get(null), binding.schema) ||
          matchesSchema(columns?.get(binding.column), binding.schema)
        ) {
          file.ambiguous.add(observation);
          break;
        }
      }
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
