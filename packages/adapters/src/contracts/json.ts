import { createScanner, printParseErrorCode, visit } from "jsonc-parser";
import { defaultLimits } from "./budgets.ts";
import { ContractError } from "./error.ts";

// Keep a leading BOM in the text so the JSON parser rejects it.
const jsonUtf8 = () =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8 = jsonUtf8();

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

// Version is an early rejection hint. Strict decoding still validates the header.
export function peekSchemaVersion(text: string): string | undefined {
  const scanner = createScanner(text, true);
  function token() {
    scanner.scan();
    return text[scanner.getTokenOffset()];
  }
  if (token() !== "{") return undefined;
  let depth = 1;
  let member = true;
  for (let next = token(); next !== undefined && depth > 0; next = token()) {
    if (
      depth === 1 &&
      member &&
      next === '"' &&
      scanner.getTokenValue() === "schemaVersion"
    )
      return token() === ":" && token() === '"' && !scanner.getTokenError()
        ? scanner.getTokenValue()
        : undefined;
    member = depth === 1 && next === ",";
    if (next === "{" || next === "[") depth++;
    else if (next === "}" || next === "]") depth--;
  }
  return undefined;
}

// Both preflight and decoding use the same declaration. A declaration selects
// an input budget, not a successful parse. No body values are retained.
function inventoryKindProbe() {
  let token = "";
  let escaped = false;
  let hex = 0;
  let quoted: "member" | "value" | "ignore" | undefined;
  let depth = 0;
  let member = false;
  let pending:
    "none" | "member-colon" | "kind-colon" | "kind-value" | "kind-end" = "none";

  function isToken(value: string): boolean {
    if (token.length > 64) return false;
    const scanner = createScanner(token);
    scanner.scan();
    return !scanner.getTokenError() && scanner.getTokenValue() === value;
  }

  return function probe(text: string): boolean | undefined {
    for (const char of text) {
      if (quoted !== undefined) {
        if (char.charCodeAt(0) < 32) return false;
        // Even escaped "inventory" fits; longer string tokens cannot match.
        if (quoted !== "ignore" && token.length <= 64) token += char;
        if (hex > 0) {
          if (!/[0-9a-f]/iu.test(char)) return false;
          hex--;
        } else if (escaped) {
          escaped = false;
          if (char === "u") hex = 4;
          else if (!'"\\/bfnrt'.includes(char)) return false;
        } else if (char === "\\") escaped = true;
        else if (char === '"') {
          if (quoted === "value") {
            if (!isToken("inventory")) return false;
            pending = "kind-end";
          } else if (quoted === "member") {
            pending = isToken("kind") ? "kind-colon" : "member-colon";
            member = false;
          }
          quoted = undefined;
        }
        continue;
      }
      if (" \t\r\n".includes(char)) continue;
      if (char === "/" || (depth === 1 && member && char !== '"')) return false;
      if (pending === "kind-end") return char === "," || char === "}";
      if (pending === "kind-colon" || pending === "member-colon") {
        if (char !== ":") return false;
        pending = pending === "kind-colon" ? "kind-value" : "none";
        continue;
      }
      if (pending === "kind-value" && char !== '"') return false;
      if (depth === 0) {
        if (char !== "{") return false;
        depth = 1;
        member = true;
      } else if (char === '"') {
        quoted =
          depth === 1 && member
            ? "member"
            : pending === "kind-value"
              ? "value"
              : "ignore";
        token = char;
      } else if (char === "{" || char === "[") {
        depth++;
      } else if (char === "}" || char === "]") {
        if (--depth === 0) return false;
      } else if (char === "," && depth === 1) {
        member = true;
      }
    }
    return undefined;
  };
}

export function declaresInventory(text: string): boolean {
  return inventoryKindProbe()(text) === true;
}

export async function hasInventoryKind(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<boolean> {
  const decoder = jsonUtf8();
  const probe = inventoryKindProbe();
  for await (const chunk of chunks) {
    let text: string;
    try {
      text = decoder.decode(chunk, { stream: true });
    } catch {
      return false;
    }
    const inventory = probe(text);
    if (inventory !== undefined) return inventory;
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
