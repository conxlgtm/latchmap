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

/** Select a byte budget without allocating or accepting the document body. */
export async function hasInventoryKind(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<boolean> {
  // Only "kind" and "inventory" can match; even \\u escapes fit in 64 bytes.
  const token = new Uint8Array(64);
  let length = 0;
  let escaped = false;
  let quoted: "member" | "value" | "ignore" | undefined;
  let depth = 0;
  let member = false;
  let pending: "none" | "member-colon" | "kind-colon" | "kind-value" = "none";

  function isToken(value: string) {
    if (length > token.length) return false;
    let text: string;
    try {
      text = utf8.decode(token.subarray(0, length));
    } catch {
      return false;
    }
    const scanner = createScanner(text);
    scanner.scan();
    return !scanner.getTokenError() && scanner.getTokenValue() === value;
  }

  for await (const chunk of chunks) {
    for (const byte of chunk) {
      if (quoted !== undefined) {
        if (quoted !== "ignore") {
          if (length < token.length) token[length] = byte;
          length++;
        }
        if (escaped) escaped = false;
        else if (byte === 92)
          escaped = true; // backslash
        else if (byte === 34) {
          if (quoted === "value") return isToken("inventory");
          if (quoted === "member") {
            pending = isToken("kind") ? "kind-colon" : "member-colon";
            member = false;
          }
          quoted = undefined;
        }
        continue;
      }
      if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
      if (byte === 47 || (depth === 1 && member && byte !== 34)) return false;
      if (pending === "kind-colon" || pending === "member-colon") {
        if (byte !== 58) return false;
        pending = pending === "kind-colon" ? "kind-value" : "none";
        continue;
      }
      if (pending === "kind-value" && byte !== 34) return false;
      if (depth === 0) {
        if (byte !== 123) return false;
        depth = 1;
        member = true;
      } else if (byte === 34) {
        quoted =
          depth === 1 && member
            ? "member"
            : pending === "kind-value"
              ? "value"
              : "ignore";
        token[0] = byte;
        length = 1;
      } else if (byte === 123 || byte === 91) {
        depth++;
      } else if (byte === 125 || byte === 93) {
        if (--depth === 0) return false;
      } else if (byte === 44 && depth === 1) {
        member = true;
      }
    }
  }
  return false;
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
