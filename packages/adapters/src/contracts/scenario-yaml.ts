import {
  Composer,
  CST,
  isMap,
  isScalar,
  isSeq,
  Parser,
  Scalar,
  Schema,
} from "yaml";
import { defaultLimits } from "./budgets.ts";
import { ContractError } from "./error.ts";
import { isExactSafeInteger } from "./json.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const plainTypeTests = ["core", "yaml-1.1"].flatMap((schema) =>
  new Schema({ schema }).tags.flatMap(({ default: implicit, test }) =>
    implicit && test ? [test] : [],
  ),
);
const decimal = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function nonJson(): never {
  throw new ContractError("NON_JSON_VALUE", "");
}

function limit(value: number | undefined, ceiling: number): number {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value < 0 || value > ceiling)
    throw new ContractError("INVALID_LIMIT", "");
  return value;
}

// Bound depth on the parser's CST before the composer visits nested nodes.
function checkDepth(token: CST.Token, remaining: number): void {
  if (!CST.isCollection(token)) return;
  if (remaining === 0) throw new ContractError("MAX_DEPTH", "");
  for (const { key, value } of token.items) {
    if (key) checkDepth(key, remaining - 1);
    if (value) checkDepth(value, remaining - 1);
  }
}

function* checkedTokens(text: string, maxDepth: number) {
  try {
    for (const token of new Parser().parse(text)) {
      if (token.type === "directive" || token.type === "byte-order-mark")
        nonJson();
      if (token.type === "document" && token.value)
        checkDepth(token.value, maxDepth);
      yield token;
    }
  } catch (error) {
    // A deep dedent can exhaust the parser stack before it yields the CST.
    if (error instanceof RangeError) throw new ContractError("MAX_DEPTH", "");
    throw error;
  }
}

type IntegerPath = (parts: readonly (string | number)[]) => string | undefined;

function readNode(
  node: unknown,
  path: (string | number)[],
  integerPath: IntegerPath,
  key = false,
): unknown {
  if (isMap(node) || isSeq(node) || isScalar(node)) {
    if (node.anchor !== undefined || node.tag !== undefined) nonJson();
  }
  if (isScalar(node)) {
    const value = node.value;
    if (typeof value !== "string") nonJson();
    if (!value.isWellFormed()) throw new ContractError("INVALID_UNICODE", "");
    if (node.type === Scalar.PLAIN) {
      if (
        value === "" ||
        value === "true" ||
        value === "false" ||
        value === "null"
      ) {
        if (key || value === "") nonJson();
        return value === "null" ? null : value === "true";
      }
      if (decimal.test(value)) {
        if (key) nonJson();
        const number = Number(value);
        if (!isExactSafeInteger(number, value, 0, value.length))
          throw new ContractError("INVALID_NUMBER", integerPath(path) ?? "");
        return number;
      }
      if (plainTypeTests.some((test) => test.test(value))) nonJson();
    }
    return value;
  }
  if (key) nonJson();
  if (isMap(node)) {
    const result = Object.create(null) as Record<string, unknown>;
    for (const { key, value } of node.items) {
      const name = readNode(key, path, integerPath, true);
      if (typeof name !== "string" || name === "<<") nonJson();
      if (Object.hasOwn(result, name))
        throw new ContractError("DUPLICATE_KEY", "");
      path.push(name);
      result[name] = readNode(value, path, integerPath);
      path.pop();
    }
    return result;
  }
  if (isSeq(node)) {
    return node.items.map((item, index) => {
      path.push(index);
      const value = readNode(item, path, integerPath);
      path.pop();
      return value;
    });
  }
  return nonJson();
}

export function parseScenarioYaml(
  bytes: Uint8Array,
  options: { maxBytes?: number; maxDepth?: number },
  integerPath: IntegerPath,
): unknown {
  const maxBytes = limit(options.maxBytes, defaultLimits.maxInputBytes);
  const maxDepth = limit(options.maxDepth, defaultLimits.maxDepth);
  if (bytes.byteLength > maxBytes)
    throw new ContractError("INPUT_TOO_LARGE", "");
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new ContractError("INVALID_UNICODE", "");
  }
  // Keep scalar spelling until the JSON number and type rules have run.
  const composer = new Composer({
    schema: "failsafe",
    resolveKnownTags: false,
    uniqueKeys: false,
    prettyErrors: false,
  });
  const docs = composer.compose(
    checkedTokens(text, maxDepth),
    true,
    text.length,
  );
  const first = docs.next().value;
  if (!first || first.errors.length !== 0)
    throw new ContractError("INVALID_YAML", "");
  if (first.warnings.length !== 0 || !docs.next().done) {
    docs.return();
    nonJson();
  }
  return readNode(first.contents, [], integerPath);
}
