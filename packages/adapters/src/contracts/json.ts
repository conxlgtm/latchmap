import { printParseErrorCode, visit } from "jsonc-parser";
import { ContractError } from "./error.ts";

const byteCeiling = 2 * 1024 * 1024;
const depthCeiling = 32;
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

export function parseStrictJson(
  bytes: Uint8Array,
  limits: { maxBytes?: number; maxDepth?: number } = {},
): unknown {
  const maxBytes = limit(limits.maxBytes, byteCeiling);
  const maxDepth = limit(limits.maxDepth, depthCeiling);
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
      onLiteralValue(value: unknown) {
        if (typeof value === "string") checkString(value);
        if (typeof value === "number" && !Number.isFinite(value)) {
          throw new ContractError("INVALID_NUMBER", "");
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
