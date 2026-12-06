import { printParseErrorCode, visit } from "jsonc-parser";
import { defaultLimits } from "./budgets.ts";
import { ContractError } from "./error.ts";

// Keep a leading BOM in the text so the JSON parser rejects it.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Container = Record<string, unknown> | unknown[];

function limit(value: number | undefined, ceiling: number): number {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value < 0 || value > ceiling) {
    throw new ContractError("INVALID_LIMIT", "");
  }
  return value;
}

function checkString(value: string): void {
  if (!value.isWellFormed()) throw new ContractError("INVALID_UNICODE", "");
}

// The parser has already checked the number grammar. A decimal is integral if
// its exponent shifts every nonzero fractional digit left of the decimal point.
function isExactSafeInteger(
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
  limits: {
    maxBytes?: number;
    maxDepth?: number;
    // A schema reader can reject this token at a declared integer field.
    // Without a policy, finite numbers retain JSON's binary64 semantics.
    onUnsafeInteger?: (path: readonly (string | number)[]) => void;
  } = {},
  byteCeiling = defaultLimits.maxInputBytes,
): unknown {
  const maxBytes = limit(limits.maxBytes, byteCeiling);
  const maxDepth = limit(limits.maxDepth, defaultLimits.maxDepth);
  if (bytes.byteLength > maxBytes)
    throw new ContractError("INPUT_TOO_LARGE", "");

  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new ContractError("INVALID_UNICODE", "");
  }

  const root: unknown[] = [];
  const parents: Container[] = [];
  let current: Container = root;
  let key = "";

  function append(value: unknown): void {
    if (Array.isArray(current)) current.push(value);
    else current[key] = value;
  }

  function begin(object: boolean): void {
    if (parents.length >= maxDepth) throw new ContractError("MAX_DEPTH", "");
    // A null prototype makes every input name an ordinary data key.
    const child: Container = object
      ? (Object.create(null) as Record<string, unknown>)
      : [];
    append(child);
    parents.push(current);
    current = child;
  }

  function end(): void {
    // The parser calls end only after a matching begin.
    current = parents.pop() as Container;
  }

  visit(
    text,
    {
      onObjectBegin: () => begin(true),
      onObjectEnd: end,
      onArrayBegin: () => begin(false),
      onArrayEnd: end,
      onObjectProperty(name) {
        checkString(name);
        if (Object.hasOwn(current, name)) {
          throw new ContractError("DUPLICATE_KEY", "");
        }
        key = name;
      },
      onLiteralValue(value: unknown, offset, length, _line, _column, getPath) {
        if (typeof value === "string") checkString(value);
        if (typeof value === "number") {
          if (!Number.isFinite(value))
            throw new ContractError("INVALID_NUMBER", "");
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
        throw new ContractError(code, "");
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
