import { createScanner, printParseErrorCode, visit } from "jsonc-parser";
import { defaultLimits } from "./budgets.ts";
import { ContractError } from "./error.ts";

// Keep a leading BOM in the text so the JSON parser rejects it.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Container = Record<string, unknown> | unknown[];

export function jsonLimit(value: number | undefined, ceiling: number): number {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value < 0 || value > ceiling) {
    throw new ContractError("INVALID_LIMIT", "");
  }
  return value;
}

type JsonPath = readonly (string | number)[];
type JsonOptions = {
  maxDepth?: number | undefined;
  // A schema reader can reject this token at a declared integer field.
  // Without a policy, finite numbers retain JSON's binary64 semantics.
  onUnsafeInteger?: (path: JsonPath) => void;
  beforeTopLevelArrayItem?: (field: string, index: number) => void;
  pointer?: (path: JsonPath) => string;
};

// Callers check the number grammar first. A decimal is integral if its
// exponent shifts every nonzero fractional digit left of the decimal point.
export function isExactSafeInteger(
  value: number,
  text: string,
  offset: number,
  length: number,
): boolean {
  if (!Number.isSafeInteger(value)) return false;
  const end = offset + length;
  let i = text[offset] === "-" ? offset + 1 : offset;
  let fraction = false;
  let places = 0;
  let trailingZeros = 0;
  let nonzero = false;
  for (; i < end; i++) {
    const c = text[i];
    if (c === "e" || c === "E") break;
    if (c === ".") {
      fraction = true;
      continue;
    }
    if (fraction) places++;
    if (c === "0") trailingZeros++;
    else {
      nonzero = true;
      trailingZeros = 0;
    }
  }
  if (!nonzero) return true;
  const requiredShift = places - trailingZeros;
  if (i === end) return requiredShift <= 0;
  i++;
  const negative = text[i] === "-";
  if (negative || text[i] === "+") i++;
  let exponent = 0;
  // Beyond the token length the exponent already dominates the digit counts.
  for (; i < end && exponent <= length; i++) {
    exponent = exponent * 10 + (text.charCodeAt(i) - 48);
  }
  return (negative ? -exponent : exponent) >= requiredShift;
}

export function parseStrictJson(
  bytes: Uint8Array,
  limits: JsonOptions & { maxBytes?: number } = {},
  byteCeiling = defaultLimits.maxInputBytes,
): unknown {
  return parseStrictJsonText(
    readJsonText(bytes, jsonLimit(limits.maxBytes, byteCeiling)),
    limits,
  );
}

export function readJsonText(bytes: Uint8Array, maxBytes: number): string {
  if (bytes.byteLength > maxBytes)
    throw new ContractError("INPUT_TOO_LARGE", "");
  try {
    return utf8.decode(bytes);
  } catch {
    throw new ContractError("INVALID_UNICODE", "");
  }
}

// Inspect only root member names and string values. The strict reader still
// checks syntax and duplicates. Root member order is not fixed.
export function peekJsonHeader(text: string) {
  const scanner = createScanner(text, true);
  function token() {
    scanner.scan();
    return text[scanner.getTokenOffset()];
  }
  let kind: string | undefined;
  let schemaVersion: string | undefined;
  if (token() === "{") {
    let depth = 1;
    let member = true;
    for (let next = token(); next !== undefined && depth > 0; next = token()) {
      if (depth === 1 && member && next === '"') {
        const name = scanner.getTokenValue();
        if (name === "kind" || name === "schemaVersion") {
          if (token() !== ":") break;
          next = token();
          if (next === '"' && !scanner.getTokenError()) {
            if (name === "kind") kind ??= scanner.getTokenValue();
            else schemaVersion ??= scanner.getTokenValue();
            if (kind !== undefined && schemaVersion !== undefined) break;
          }
        }
      }
      member = depth === 1 && next === ",";
      if (next === "{" || next === "[") depth++;
      else if (next === "}" || next === "]") depth--;
    }
  }
  return { kind, schemaVersion };
}

export function parseStrictJsonText(
  text: string,
  limits: JsonOptions = {},
): unknown {
  const maxDepth = jsonLimit(limits.maxDepth, defaultLimits.maxDepth);

  const root: unknown[] = [];
  const parents: Container[] = [];
  const location: (string | number)[] = [];
  let current: Container = root;
  let key: string | undefined;

  function pointer(part = Array.isArray(current) ? current.length : key) {
    return (
      limits.pointer?.(
        parents.length === 0 || part === undefined
          ? location
          : [...location, part],
      ) ?? ""
    );
  }

  function beforeValue() {
    if (
      parents.length === 2 &&
      Array.isArray(current) &&
      typeof location[0] === "string"
    )
      limits.beforeTopLevelArrayItem?.(location[0], current.length);
  }

  function append(value: unknown): void {
    if (Array.isArray(current)) current.push(value);
    else if (key !== undefined) current[key] = value;
  }

  function begin(object: boolean): void {
    beforeValue();
    if (parents.length >= maxDepth)
      throw new ContractError("MAX_DEPTH", pointer());
    if (parents.length > 0) {
      const part = Array.isArray(current) ? current.length : key;
      if (part !== undefined) location.push(part);
    }
    // A null prototype makes every input name an ordinary data key.
    const child: Container = object
      ? (Object.create(null) as Record<string, unknown>)
      : [];
    append(child);
    parents.push(current);
    current = child;
    key = undefined;
  }

  function end(): void {
    // The parser calls end only after a matching begin.
    current = parents.pop() as Container;
    if (parents.length > 0) location.pop();
    key = undefined;
  }

  visit(
    text,
    {
      onObjectBegin: () => begin(true),
      onObjectEnd: end,
      onArrayBegin: () => begin(false),
      onArrayEnd: end,
      onObjectProperty(name) {
        if (!name.isWellFormed())
          throw new ContractError("INVALID_UNICODE", pointer(name));
        if (Object.hasOwn(current, name))
          throw new ContractError("DUPLICATE_KEY", pointer(name));
        key = name;
      },
      onSeparator(separator) {
        if (separator === ",") key = undefined;
      },
      onLiteralValue(value: unknown, offset, length, _line, _column, getPath) {
        beforeValue();
        if (typeof value === "string" && !value.isWellFormed())
          throw new ContractError("INVALID_UNICODE", pointer());
        if (typeof value === "number") {
          if (!Number.isFinite(value))
            throw new ContractError("INVALID_NUMBER", pointer());
          if (
            limits.onUnsafeInteger &&
            !isExactSafeInteger(value, text, offset, length)
          ) {
            limits.onUnsafeInteger(getPath());
          }
        }
        append(value);
      },
      onError(error) {
        const code =
          printParseErrorCode(error) === "InvalidUnicode"
            ? "INVALID_UNICODE"
            : "INVALID_JSON";
        throw new ContractError(code, pointer());
      },
    },
    {
      allowEmptyContent: false,
      allowTrailingComma: false,
      disallowComments: true,
    },
  );
  return root[0];
}
