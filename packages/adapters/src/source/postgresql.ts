import type { AuditSourceSpan } from "@latchmap/core/audit-input";
import {
  type SourceGap,
  type SourceObservation,
  type SourceScan,
  type SourceScanInput,
  SourceScanLimit,
  sourceSpans,
} from "./scan.ts";

const pattern = "postgres-column";
const tokenLimit = 100_000;
const depthLimit = 128;
const outputLimit = 1024;
const maxVarcharWidth = 10_485_760;

interface Range {
  readonly start: number;
  readonly end: number;
}

type TokenKind = "word" | "identifier" | "integer" | "string" | "symbol";
interface Token extends Range {
  readonly kind: TokenKind;
  readonly value: string;
  readonly depth: number;
}

type Reason = SourceGap["reason"];
class SqlFault extends Error {
  readonly reason: "parse-error" | "unsupported-syntax";
  readonly range: Range;

  constructor(reason: SqlFault["reason"], range: Range) {
    super(reason);
    this.reason = reason;
    this.range = range;
  }
}

function letter(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code >= 128
  );
}

function digit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function whitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function word(token: Token | undefined, value: string): boolean {
  return token?.kind === "word" && token.value === value;
}

function symbol(token: Token | undefined, value: string): boolean {
  return token?.kind === "symbol" && token.value === value;
}

function quoted(
  text: string,
  start: number,
  quote: string,
  escape: boolean,
): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\" && (escape || quote === "'")) {
      if (escape) {
        i++;
        continue;
      }
      const first = i;
      while (text[i + 1] === "\\") i++;
      // A server setting can change whether this quote ends the string.
      if (text[i + 1] === quote && (i - first) % 2 === 0) {
        throw new SqlFault("unsupported-syntax", { start, end: i + 2 });
      }
    } else if (text[i] === quote) {
      if (text[i + 1] !== quote) return i + 1;
      i++;
    }
  }
  throw new SqlFault("parse-error", { start, end: text.length });
}

function scanStatements(
  text: string,
  visit: (tokens: readonly Token[]) => void,
): void {
  const nul = text.indexOf("\0");
  if (nul >= 0) throw new SqlFault("parse-error", { start: nul, end: nul + 1 });
  const nesting: string[] = [];
  const tokens: Token[] = [];
  let count = 0;
  let i = 0;
  while (i < text.length) {
    const start = i;
    const c = text[i];
    const next = text[i + 1];
    const code = text.charCodeAt(i);
    i++;
    if (whitespace(code)) continue;
    if (c === "-" && next === "-") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      for (i++; i < text.length && depth > 0; i++) {
        if (text[i] === "/" && text[i + 1] === "*") {
          if (++depth > depthLimit) throw new SourceScanLimit();
          i++;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--;
          i++;
        }
      }
      if (depth !== 0) throw new SqlFault("parse-error", { start, end: i });
      continue;
    }

    let kind: TokenKind = "symbol";
    let value = c ?? "";
    if (
      (c === "u" || c === "U") &&
      next === "&" &&
      (text[i + 1] === "'" || text[i + 1] === '"')
    ) {
      throw new SqlFault("unsupported-syntax", { start, end: i + 2 });
    }
    if ((c === "e" || c === "E") && next === "'") {
      i = quoted(text, i, next, true);
      kind = "string";
      value = "";
    } else if (c === "'" || c === '"') {
      i = quoted(text, start, c, false);
      kind = c === "'" ? "string" : "identifier";
      if (kind === "identifier" && i === start + 2) {
        throw new SqlFault("parse-error", { start, end: i });
      }
      value =
        kind === "identifier"
          ? text.slice(start + 1, i - 1).replaceAll('""', '"')
          : "";
    } else if (c === "$") {
      let tagEnd = i;
      if (letter(text.charCodeAt(tagEnd))) {
        do tagEnd++;
        while (
          letter(text.charCodeAt(tagEnd)) ||
          digit(text.charCodeAt(tagEnd))
        );
      }
      if (text[tagEnd] === "$") {
        if (tagEnd - start > 256) throw new SourceScanLimit();
        const delimiter = text.slice(start, tagEnd + 1);
        const close = text.indexOf(delimiter, tagEnd + 1);
        if (close < 0)
          throw new SqlFault("parse-error", { start, end: text.length });
        i = close + delimiter.length;
        kind = "string";
        value = "";
      }
    } else if (letter(code)) {
      while (
        letter(text.charCodeAt(i)) ||
        digit(text.charCodeAt(i)) ||
        text[i] === "$"
      )
        i++;
      kind = "word";
      // PostgreSQL folds ASCII case in UTF-8 identifiers.
      value = text
        .slice(start, i)
        .replace(/[A-Z]/g, (char) => char.toLowerCase());
    } else if (digit(code)) {
      while (digit(text.charCodeAt(i))) i++;
      kind = "integer";
      value = text.slice(start, i);
    } else if (c === ";" && nesting.length === 0) {
      if (tokens.length > 0) visit(tokens);
      tokens.length = 0;
      continue;
    } else if (
      c === "\\" ||
      (c === ":" && next !== ":" && text[start - 1] !== ":")
    ) {
      // Client commands and variable substitution can change statement boundaries.
      throw new SqlFault("unsupported-syntax", { start, end: i });
    } else if (c === ")" || c === "]") {
      if (nesting.pop() !== c)
        throw new SqlFault("parse-error", { start, end: i });
    }

    if (++count > tokenLimit) throw new SourceScanLimit();
    const token = { kind, value, start, end: i, depth: nesting.length };
    if (
      (tokens.length === 0 && word(token, "copy")) ||
      (word(tokens.at(-1), "begin") && word(token, "atomic"))
    ) {
      // COPY data and SQL routine bodies can contain apparent top-level delimiters.
      throw new SqlFault("unsupported-syntax", token);
    }
    tokens.push(token);
    if (c === "(" || c === "[") {
      if (nesting.length >= depthLimit) throw new SourceScanLimit();
      nesting.push(c === "(" ? ")" : "]");
    }
  }
  if (nesting.length !== 0)
    throw new SqlFault("parse-error", { start: text.length, end: text.length });
  if (tokens.length > 0) visit(tokens);
}

// These keywords cannot be unquoted table or column names.
const nonNames = new Set(
  `all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation
   column concurrently constraint create cross current_catalog current_date current_role current_schema current_time
   current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze
   from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit
   localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary references
   returning right select session_user similar some symmetric system_user table tablesample then to trailing true union
   unique user using variadic verbose when where window with`.split(/\s+/u),
);
const encoder = new TextEncoder();

function name(token: Token | undefined): string | undefined {
  if (
    !token ||
    (token.kind !== "identifier" &&
      (token.kind !== "word" || nonNames.has(token.value)))
  ) {
    return undefined;
  }
  // A longer name can alias a different binding after server-side truncation.
  if (
    token.value.length > 63 ||
    (token.value.length > 15 && encoder.encode(token.value).length > 63)
  ) {
    throw new SqlFault("unsupported-syntax", token);
  }
  return token.value;
}

class Cursor {
  i: number;
  readonly tokens: readonly Token[];
  readonly end: number;

  constructor(tokens: readonly Token[], start: number, end: number) {
    this.i = start;
    this.tokens = tokens;
    this.end = end;
  }
  get token(): Token | undefined {
    return this.i < this.end ? this.tokens[this.i] : undefined;
  }
  takeWord(value: string): boolean {
    if (!word(this.token, value)) return false;
    this.i++;
    return true;
  }
  takeSymbol(value: string): boolean {
    if (!symbol(this.token, value)) return false;
    this.i++;
    return true;
  }
  takeName(): string | undefined {
    const value = name(this.token);
    if (value !== undefined) this.i++;
    return value;
  }
  close(depth: number, punct: string): number {
    while (this.i < this.end) {
      const token = this.token;
      if (token?.depth === depth && symbol(token, punct)) break;
      this.i++;
    }
    return this.i;
  }
}

interface Relation {
  readonly table: string;
  readonly schema?: string;
}

function relation(
  cursor: Cursor,
): Relation | { readonly physical: Relation } | undefined {
  const first = cursor.takeName();
  if (first === undefined) return undefined;
  if (!cursor.takeSymbol(".")) return { table: first };
  const second = cursor.takeName();
  if (second === undefined) return undefined;
  if (!cursor.takeSymbol(".")) return { schema: first, table: second };
  const table = cursor.takeName();
  if (table === undefined || cursor.takeSymbol(".")) return undefined;
  return { physical: { schema: second, table } };
}

type Width =
  | { readonly limit: number }
  | {
      readonly reason: "unsupported-syntax" | "dynamic-value";
      readonly unknownModifier?: true;
    };
type Mutation = (
  relation: Relation | null,
  column: string | null,
  descendants: boolean,
) => void;
interface Change extends Range {
  readonly relation: Relation;
  readonly column: string | null;
  readonly descendants: boolean;
  readonly width: Width;
}

const unsupported = { reason: "unsupported-syntax" } as const;
const malformed = { reason: "parse-error" } as const;
const unscopedChange = { changes: [], ...unsupported } as const;

function columnType(cursor: Cursor): (Width & Range) | undefined {
  const first = cursor.token;
  if (!first || (first.kind !== "word" && first.kind !== "identifier"))
    return undefined;
  if (first.kind === "word" && nonNames.has(first.value)) return undefined;
  cursor.i++;
  let variable = word(first, "varchar");
  let character = variable || word(first, "character") || word(first, "char");
  if (word(first, "character") || word(first, "char")) {
    variable = cursor.takeWord("varying") && word(first, "character");
  } else if (word(first, "double") && !cursor.takeWord("precision")) {
    return undefined;
  }
  while (cursor.takeSymbol(".")) {
    if (cursor.takeName() === undefined) return undefined;
    variable = false;
    character = false;
  }

  let width: Width = unsupported;
  const open = cursor.token;
  if (open && cursor.takeSymbol("(")) {
    const arg = cursor.token;
    const firstArg = cursor.i;
    const close = cursor.close(open.depth, ")");
    if (close === firstArg || !cursor.takeSymbol(")")) return undefined;
    if (!character) {
      width = { ...unsupported, unknownModifier: true };
    } else if (arg?.kind === "integer" && close === firstArg + 1) {
      const limit = Number(arg.value);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxVarcharWidth)
        return undefined;
      if (variable) width = { limit };
    } else {
      width = { reason: "dynamic-value", unknownModifier: true };
    }
  }
  while (cursor.takeSymbol("[")) {
    if (cursor.token?.kind === "integer") cursor.i++;
    if (!cursor.takeSymbol("]")) return undefined;
    if ("limit" in width) width = unsupported;
  }
  return {
    ...width,
    start: first.start,
    end: cursor.tokens[cursor.i - 1]?.end ?? first.end,
  };
}

const columnConstraintClauses = [
  "check",
  "collate",
  "compression",
  "constraint",
  "deferrable",
  "foreign",
  "generated",
  "include",
  "initially",
  "references",
  "storage",
  "with",
];
const tableConstraintClauses = [
  "check",
  "constraint",
  "exclude",
  "foreign",
  "like",
  "primary",
  "unique",
];
const createTableSuffixes = [
  "inherits",
  "on",
  "partition",
  "tablespace",
  "using",
  "with",
  "without",
];

function simpleConstraints(
  cursor: Cursor,
  constraints: { hasPrimaryKey: boolean },
): "parse-error" | "unsupported-syntax" | undefined {
  let hasDefault = false;
  while (cursor.token) {
    if (cursor.takeWord("not")) {
      if (!cursor.takeWord("null")) return "parse-error";
    } else if (cursor.takeWord("primary")) {
      if (!cursor.takeWord("key") || constraints.hasPrimaryKey)
        return "parse-error";
      constraints.hasPrimaryKey = true;
    } else if (cursor.takeWord("null") || cursor.takeWord("unique")) {
      continue;
    } else if (cursor.takeWord("default")) {
      if (hasDefault) return "parse-error";
      hasDefault = true;
      const arg = cursor.token;
      if (!arg) return "parse-error";
      if (
        arg.kind !== "integer" &&
        arg.kind !== "string" &&
        !word(arg, "null") &&
        !word(arg, "true") &&
        !word(arg, "false")
      ) {
        return "unsupported-syntax";
      }
      cursor.i++;
    } else {
      if (
        cursor.token.kind === "word" &&
        !columnConstraintClauses.includes(cursor.token.value)
      )
        return "parse-error";
      return "unsupported-syntax";
    }
  }
  return undefined;
}

const alterColumnSettings = [
  "compression",
  "default",
  "generated",
  "not",
  "statistics",
  "storage",
];
const alterColumnActions = ["add", "drop", "reset", "restart"];

function parseStatement(
  tokens: readonly Token[],
  first: Token,
  last: Token,
): {
  readonly changes: readonly Change[];
  readonly createsTable?: true;
  readonly reason?: Reason;
} {
  const create = word(first, "create");
  const alter = word(first, "alter");
  const drop = word(first, "drop");
  if (
    word(first, "do") ||
    word(first, "execute") ||
    word(first, "call") ||
    word(first, "import")
  )
    return unscopedChange;
  if (!create && !alter && !drop)
    return (word(first, "select") ||
      word(first, "with") ||
      symbol(first, "(")) &&
      tokens.some((token) => word(token, "into"))
      ? unscopedChange
      : { changes: [] };
  const cursor = new Cursor(tokens, 1, tokens.length);
  let special =
    (create &&
      (cursor.takeWord("temp") ||
        cursor.takeWord("temporary") ||
        cursor.takeWord("unlogged"))) ||
    ((create || alter) && cursor.takeWord("foreign"));
  if (!cursor.takeWord("table")) {
    // Unsupported DDL can affect other tables through dependencies.
    return create && word(cursor.token, "rule")
      ? { changes: [] }
      : unscopedChange;
  }
  if (cursor.takeWord("if")) {
    if ((create && !cursor.takeWord("not")) || !cursor.takeWord("exists")) {
      return { changes: [], ...malformed };
    }
    special = true;
  }
  const only = !create && cursor.takeWord("only");
  const descendants = alter && !only;
  const parsed = relation(cursor);
  if (!parsed) return { changes: [], ...malformed };
  const databaseQualified = "physical" in parsed;
  const target = databaseQualified ? parsed.physical : parsed;
  if (alter && cursor.takeSymbol("*")) return unscopedChange;
  // When any action is unknown, the other actions can still change other tables.
  const multipleActions =
    alter &&
    tokens.some(
      (token, index) =>
        index >= cursor.i && token.depth === 0 && symbol(token, ","),
    );
  const range = { start: first.start, end: last.end };
  const blocker = (
    rel: Relation,
    column: string | null = null,
    affectsDescendants = descendants,
  ): Change => ({
    relation: rel,
    column,
    descendants: affectsDescendants,
    width: unsupported,
    ...range,
  });
  const uncertain = (
    reason: "unsupported-syntax" | "parse-error" | "dynamic-value",
  ) => ({
    reason,
    changes: multipleActions ? [] : [blocker(target)],
  });
  if (drop) {
    const changes = [blocker(target)];
    while (cursor.takeSymbol(",")) {
      const next = relation(cursor);
      if (!next) return { changes: [], ...malformed };
      changes.push(blocker("physical" in next ? next.physical : next));
    }
    if (cursor.takeWord("cascade")) return unscopedChange;
    cursor.takeWord("restrict");
    if (cursor.token) return { changes: [], ...malformed };
    return { changes, ...unsupported };
  }
  if (alter && cursor.takeWord("rename")) {
    if (cursor.takeWord("to")) {
      const table = cursor.takeName();
      if (table === undefined || cursor.token) return uncertain("parse-error");
      return {
        changes: [
          blocker(target, null, false),
          blocker({ ...target, table }, null, false),
        ],
        ...unsupported,
      };
    }
    cursor.takeWord("column");
    const column = cursor.takeName();
    if (column !== undefined && cursor.takeWord("to")) {
      const renamed = cursor.takeName();
      if (renamed === undefined || cursor.token)
        return uncertain("parse-error");
      return {
        changes: [blocker(target, column), blocker(target, renamed)],
        ...unsupported,
      };
    }
    return uncertain("unsupported-syntax");
  }
  if (
    alter &&
    word(cursor.token, "set") &&
    word(tokens[cursor.i + 1], "schema")
  ) {
    cursor.i += 2;
    const schema = cursor.takeName();
    if (schema === undefined || cursor.token) return uncertain("parse-error");
    return {
      changes: [
        blocker(target, null, false),
        blocker({ ...target, schema }, null, false),
      ],
      ...unsupported,
    };
  }
  if (create && special) return uncertain("unsupported-syntax");

  let end = tokens.length;
  let depth = 0;
  if (create) {
    if (!cursor.takeSymbol("(")) {
      return uncertain(
        word(cursor.token, "as") ||
          word(cursor.token, "of") ||
          word(cursor.token, "partition")
          ? "unsupported-syntax"
          : "parse-error",
      );
    }
    const start = cursor.i;
    end = cursor.close(0, ")");
    if (!cursor.takeSymbol(")")) return uncertain("parse-error");
    if (cursor.token) {
      return uncertain(
        cursor.token.kind === "word" &&
          createTableSuffixes.includes(cursor.token.value)
          ? "unsupported-syntax"
          : "parse-error",
      );
    }
    if (start === end) {
      return databaseQualified
        ? uncertain("unsupported-syntax")
        : { changes: [blocker(target)], createsTable: true };
    }
    cursor.i = start;
    depth = 1;
  } else if (!cursor.token) {
    return uncertain("parse-error");
  }

  const changes: Change[] = create ? [blocker(target)] : [];
  // The source does not establish the current database.
  let unsupportedAction = special || databaseQualified;
  const definition = create
    ? { columns: new Set<string>(), hasPrimaryKey: false }
    : undefined;
  for (let i = cursor.i, start = i; i <= end; i++) {
    const token = tokens[i];
    if (i < end && symbol(token, ";")) return uncertain("parse-error");
    if (i < end && (token?.depth !== depth || !symbol(token, ","))) continue;
    const item = new Cursor(tokens, start, i);
    start = i + 1;
    if (!item.token) return uncertain("parse-error");
    if (alter && !item.takeWord("alter")) {
      const adding = item.takeWord("add");
      // An unsupported table action can change another relation.
      if (!adding && !item.takeWord("drop")) return unscopedChange;
      if (word(item.token, "constraint")) return unscopedChange;
      item.takeWord("column");
      if (
        item.takeWord("if") &&
        ((adding && !item.takeWord("not")) || !item.takeWord("exists"))
      ) {
        return uncertain("parse-error");
      }
      const affected = item.takeName();
      if (affected === undefined || (adding && !item.token))
        return uncertain("parse-error");
      if (!adding && item.token && !item.takeWord("restrict"))
        return unscopedChange;
      changes.push(blocker(target, affected));
      unsupportedAction = true;
      continue;
    }
    if (alter) item.takeWord("column");
    if (
      create &&
      item.token.kind === "word" &&
      tableConstraintClauses.includes(item.token.value)
    ) {
      return uncertain("unsupported-syntax");
    }
    const column = item.takeName();
    if (column === undefined) return uncertain("parse-error");
    if (definition?.columns.has(column)) return uncertain("parse-error");
    definition?.columns.add(column);
    if (alter) {
      const set = item.takeWord("set");
      const data = set && item.takeWord("data");
      if ((set && !data) || !item.takeWord("type")) {
        const next = item.token;
        const knownAction = set
          ? !data &&
            (symbol(next, "(") ||
              (next?.kind === "word" &&
                alterColumnSettings.includes(next.value)))
          : next?.kind === "word" && alterColumnActions.includes(next.value);
        if (!knownAction) return uncertain("parse-error");
        changes.push(blocker(target, column));
        unsupportedAction = true;
        continue;
      }
    }
    const type = columnType(item);
    if (!type) return uncertain("parse-error");
    if ("reason" in type && type.unknownModifier) return uncertain(type.reason);
    const reason = definition
      ? simpleConstraints(item, definition)
      : item.token
        ? word(item.token, "collate") || word(item.token, "using")
          ? "unsupported-syntax"
          : "parse-error"
        : undefined;
    if (reason === "parse-error") return uncertain(reason);
    if (reason) unsupportedAction = true;
    changes.push({
      relation: target,
      column,
      descendants,
      width: type,
      start: type.start,
      end: type.end,
    });
  }
  if (create) {
    return unsupportedAction
      ? uncertain("unsupported-syntax")
      : { changes, createsTable: true };
  }
  if (unsupportedAction) return { changes, ...unsupported };
  return { changes };
}

export function inspectPostgres(
  input: SourceScanInput,
  onMutation?: Mutation,
): SourceScan {
  if (!input.patterns.includes(pattern)) return { observations: [], gaps: [] };
  if (input.text.length > 2 * 1024 * 1024) throw new SourceScanLimit();
  const bindings = input.fields.flatMap((field) =>
    field.kind === "column" && field.unit === "characters"
      ? [{ field, matches: 0, change: null as Change | null }]
      : [],
  );
  const byTable = new Map<string, typeof bindings>();
  for (const binding of bindings) {
    const group = byTable.get(binding.field.table);
    if (group) group.push(binding);
    else byTable.set(binding.field.table, [binding]);
  }
  let locate: ((start: number, end: number) => AuditSourceSpan) | undefined;
  function span(start: number, end: number) {
    locate ??= sourceSpans(input.text);
    return locate(start, end);
  }
  const observations: SourceObservation[] = [];
  const gaps: SourceGap[] = [];
  let unscoped = false;
  function addGap(reason: Reason, range: Range): void {
    if (gaps.length + observations.length >= outputLimit)
      throw new SourceScanLimit();
    gaps.push({ pattern, reason, span: span(range.start, range.end) });
  }

  try {
    scanStatements(input.text, (tokens) => {
      const first = tokens[0];
      const last = tokens.at(-1);
      if (!first || !last) return;
      const result = parseStatement(tokens, first, last);
      if (result.reason)
        addGap(result.reason, { start: first.start, end: last.end });
      if (result.reason && result.changes.length === 0) {
        unscoped = true;
        onMutation?.(null, null, false);
      }
      for (const change of result.changes) {
        // A CREATE changes the table once, not once per column.
        const mutates = !result.createsTable || change.column === null;
        if (mutates)
          onMutation?.(change.relation, change.column, change.descendants);
        let bound = false;
        const { schema, table } = change.relation;
        const candidates = change.descendants ? bindings : byTable.get(table);
        for (const binding of candidates ?? []) {
          const field = binding.field;
          if (change.column !== null && change.column !== field.column)
            continue;
          if (
            table !== field.table ||
            (schema !== undefined &&
              field.schema !== undefined &&
              schema !== field.schema)
          ) {
            if (change.descendants) binding.matches++;
            continue;
          }
          if (mutates) binding.matches++;
          if (
            result.reason ||
            schema !== field.schema ||
            change.column === null
          )
            continue;
          binding.change ??= change;
          bound = true;
        }
        if (!result.reason && "limit" in change.width && !bound)
          addGap("unbound-field", change);
      }
    });
  } catch (error) {
    if (!(error instanceof SqlFault)) throw error;
    onMutation?.(null, null, false);
    return {
      observations: [],
      gaps: [
        {
          pattern,
          reason: error.reason,
          span: span(error.range.start, error.range.end),
        },
      ],
    };
  }

  for (const binding of bindings) {
    const change = binding.change;
    if (!change) continue;
    if (unscoped || binding.matches > 1) {
      addGap("ambiguous-order", change);
    } else if ("reason" in change.width) {
      addGap(change.width.reason, change);
    } else {
      if (gaps.length + observations.length >= outputLimit)
        throw new SourceScanLimit();
      observations.push({
        kind: "schema-limit",
        pattern,
        field: binding.field.field,
        limit: change.width.limit,
        unit: "characters",
        constraint: "maximum",
        span: span(change.start, change.end),
      });
    }
  }
  return { observations, gaps };
}
