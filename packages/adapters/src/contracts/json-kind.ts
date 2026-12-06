import { createScanner } from "jsonc-parser";
import { defaultLimits } from "./budgets.ts";

export type JsonInputKind = "inventory" | "result" | "document" | "invalid";

const reportKinds = new Set(["result", "comparison", "check-result"]);
const kindTokenLimit = 96; // All recognized kinds fit with JSON Unicode escapes.

export function jsonKindByteBudget(
  kind: JsonInputKind,
  documentBytes: number,
  inventoryBytes: number,
  resultBytes = documentBytes,
): number {
  switch (kind) {
    case "inventory":
      return inventoryBytes;
    case "result":
      return resultBytes;
    case "document":
      return documentBytes;
    case "invalid":
      return Math.min(documentBytes, inventoryBytes);
  }
}

export function jsonUtf8() {
  // Preserve a leading BOM so the JSON parser rejects it.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
}

type ContainerState =
  | "object-start"
  | "object-key"
  | "object-colon"
  | "object-value"
  | "object-end"
  | "array-start"
  | "array-value"
  | "array-end";
type NumberState =
  | "sign"
  | "zero"
  | "integer"
  | "dot"
  | "fraction"
  | "exponent"
  | "exponent-sign"
  | "exponent-digits";

function digit(char: string): boolean {
  return char >= "0" && char <= "9";
}

function nextNumber(
  state: NumberState,
  char: string,
): NumberState | "end" | undefined {
  switch (state) {
    case "sign":
      return char === "0" ? "zero" : digit(char) ? "integer" : undefined;
    case "zero":
    case "integer":
      if (digit(char)) return state === "integer" ? state : undefined;
      if (char === ".") return "dot";
      return char === "e" || char === "E" ? "exponent" : "end";
    case "dot":
      return digit(char) ? "fraction" : undefined;
    case "fraction":
      if (digit(char)) return state;
      return char === "e" || char === "E" ? "exponent" : "end";
    case "exponent":
      if (char === "+" || char === "-") return "exponent-sign";
      return digit(char) ? "exponent-digits" : undefined;
    case "exponent-sign":
      return digit(char) ? "exponent-digits" : undefined;
    case "exponent-digits":
      return digit(char) ? state : "end";
  }
}

// Scan the JSON grammar up to the first root kind and its separator. Keep only
// bounded state. The strict reader, not the probe, validates the document.
function kindProbe() {
  const containers: ContainerState[] = [];
  let token = "";
  let escaped = false;
  let hex = 0;
  let codeUnit = 0;
  let needsLowSurrogate = false;
  let quoted: "member" | "kind" | "ignore" | undefined;
  let kindKey = false;
  let found: Exclude<JsonInputKind, "invalid"> | undefined;
  let literal: string | undefined;
  let literalIndex = 0;
  let number: NumberState | undefined;

  function tokenValue(): string | undefined {
    if (token.length > kindTokenLimit) return undefined;
    const scanner = createScanner(token);
    scanner.scan();
    return scanner.getTokenValue();
  }

  function openString(role: NonNullable<typeof quoted>) {
    quoted = role;
    token = '"';
  }

  function startValue(char: string, kind: boolean): boolean {
    if (char === '"') {
      openString(kind ? "kind" : "ignore");
      return true;
    }
    if (kind) return false;
    if (char === "{" || char === "[") {
      if (containers.length >= defaultLimits.maxDepth) return false;
      containers.push(char === "{" ? "object-start" : "array-start");
    } else if (char === "t" || char === "f" || char === "n") {
      literal = char === "t" ? "true" : char === "f" ? "false" : "null";
      literalIndex = 1;
    } else if (char === "-") number = "sign";
    else if (digit(char)) number = char === "0" ? "zero" : "integer";
    else return false;
    return true;
  }

  function stringChar(char: string): boolean {
    if (char.charCodeAt(0) < 32) return false;
    if (quoted !== "ignore" && token.length <= kindTokenLimit) token += char;
    if (hex > 0) {
      if (!/[0-9a-f]/i.test(char)) return false;
      codeUnit = (codeUnit << 4) + Number.parseInt(char, 16);
      if (--hex === 0) {
        const low = codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
        if (low !== needsLowSurrogate) return false;
        needsLowSurrogate = codeUnit >= 0xd800 && codeUnit <= 0xdbff;
      }
    } else if (escaped) {
      escaped = false;
      if (char === "u") {
        hex = 4;
        codeUnit = 0;
      } else if (needsLowSurrogate || !'"\\/bfnrt'.includes(char)) return false;
    } else if (char === "\\") escaped = true;
    else if (needsLowSurrogate) return false;
    else if (char === '"') {
      if (quoted === "kind") {
        const value = tokenValue();
        found =
          value === "inventory"
            ? "inventory"
            : value !== undefined && reportKinds.has(value)
              ? "result"
              : "document";
      } else if (quoted === "member") kindKey = tokenValue() === "kind";
      quoted = undefined;
    }
    return true;
  }

  return function probe(text: string): JsonInputKind | undefined {
    for (const char of text) {
      if (quoted !== undefined) {
        if (!stringChar(char)) return "invalid";
        continue;
      }
      if (literal !== undefined) {
        if (literal[literalIndex++] !== char) return "invalid";
        if (literalIndex === literal.length) literal = undefined;
        continue;
      }
      if (number !== undefined) {
        const next = nextNumber(number, char);
        if (next === undefined) return "invalid";
        number = next === "end" ? undefined : next;
        if (number !== undefined) continue;
      }
      if (" \t\r\n".includes(char)) continue;
      if (found !== undefined)
        return char === "," || char === "}" ? found : "invalid";

      const index = containers.length - 1;
      const state = containers[index];
      if (state === undefined) {
        if (char !== "{") return "invalid";
        containers.push("object-start");
        continue;
      }
      if (char === "}" || char === "]") {
        const closesCurrent =
          char === "}"
            ? state === "object-start" || state === "object-end"
            : state === "array-start" || state === "array-end";
        if (!closesCurrent) return "invalid";
        if (index === 0) return "document";
        containers.pop();
        continue;
      }
      switch (state) {
        case "object-start":
        case "object-key":
          if (char !== '"') return "invalid";
          containers[index] = "object-colon";
          openString(index === 0 ? "member" : "ignore");
          break;
        case "object-colon":
          if (char !== ":") return "invalid";
          containers[index] = "object-value";
          break;
        case "object-value":
          containers[index] = "object-end";
          if (!startValue(char, index === 0 && kindKey)) return "invalid";
          break;
        case "array-start":
        case "array-value":
          containers[index] = "array-end";
          if (!startValue(char, false)) return "invalid";
          break;
        case "object-end":
        case "array-end":
          if (char !== ",") return "invalid";
          containers[index] =
            state === "object-end" ? "object-key" : "array-value";
          break;
      }
    }
    return undefined;
  };
}

export function declaredJsonKind(text: string): JsonInputKind {
  return kindProbe()(text) ?? "invalid";
}

function byteKindProbe() {
  const decoder = jsonUtf8();
  const probe = kindProbe();
  let declaration: JsonInputKind | undefined;
  return (chunk?: Uint8Array) => {
    let text: string;
    try {
      text = decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      return "invalid";
    }
    // Check UTF-8 across the whole input, including after the declaration.
    // Otherwise a bad suffix could change admission with the file read size.
    declaration ??= probe(text);
    return declaration;
  };
}

export function probeJsonBytes(bytes: Uint8Array): JsonInputKind {
  const probe = byteKindProbe();
  const chunkBytes = 64 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    if (probe(bytes.subarray(offset, offset + chunkBytes)) === "invalid")
      return "invalid";
  }
  return probe() ?? "invalid";
}

export async function probeJsonKind(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): Promise<JsonInputKind> {
  const probe = byteKindProbe();
  for await (const chunk of chunks) {
    if (probe(chunk) === "invalid") return "invalid";
  }
  return probe() ?? "invalid";
}
