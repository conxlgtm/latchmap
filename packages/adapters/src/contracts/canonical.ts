import { createHash } from "node:crypto";
import { isModuleNamespaceObject, isProxy } from "node:util/types";
import canonicalize from "canonicalize";
import { ContractError } from "./error.ts";

const domains = [
  "inventory",
  "policy",
  "result",
  "comparison",
  "comparison-baseline",
  "check-result",
  "registry",
  "scenario",
  "scenario-grid",
  "capabilities",
  "environment",
  "population",
  "cohort-marginals",
  "provider-totals",
  "gate",
  "limits",
  "lab-result",
  "manifest",
  "rules",
] as const;

type PayloadDomain = (typeof domains)[number];

function invalid(): never {
  throw new ContractError("NON_JSON_VALUE", "");
}

// Node supports raw JSON wrappers, but the ES2024 declarations omit their brand check.
const runtimeJson = JSON as JSON & { isRawJSON(value: unknown): boolean };

// Reject data that the serializer would coerce, call, or silently omit.
function checkJson(root: unknown): void {
  const ancestors = new Set<object>();
  const frames: {
    container: object;
    keys: (string | symbol)[];
    array: boolean;
    index: number;
  }[] = [];

  function enter(value: unknown): void {
    if (value === null || typeof value === "boolean") return;
    if (typeof value === "number" && Number.isFinite(value)) return;
    if (typeof value === "string" && value.isWellFormed()) return;
    if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) {
      invalid();
    }

    const array = Array.isArray(value);
    const proto: unknown = Object.getPrototypeOf(value);
    if (
      array
        ? proto !== Array.prototype
        : proto !== null && proto !== Object.prototype
    ) {
      invalid();
    }
    if (runtimeJson.isRawJSON(value) || isModuleNamespaceObject(value))
      invalid();

    const keys = Reflect.ownKeys(value);
    if (array && (keys.pop() !== "length" || keys.length !== value.length)) {
      invalid();
    }
    if (keys.length === 0) return;
    ancestors.add(value);
    frames.push({ container: value, keys, array, index: 0 });
  }

  enter(root);
  for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
    if (frame.index === frame.keys.length) {
      ancestors.delete(frame.container);
      frames.pop();
      continue;
    }
    const index = frame.index++;
    const key = frame.keys[index];
    if (
      typeof key !== "string" ||
      (frame.array ? key !== String(index) : !key.isWellFormed())
    ) {
      invalid();
    }
    const descriptor = Object.getOwnPropertyDescriptor(frame.container, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value"))
      invalid();
    enter(descriptor.value);
  }
}

export function canonicalJson(value: unknown): string {
  checkJson(value);
  return canonicalize(value) ?? invalid();
}

export function payloadDigest(domain: PayloadDomain, payload: unknown): string {
  if (!domains.includes(domain))
    throw new RangeError("Unsupported digest domain");
  return createHash("sha256")
    .update(`latchmap:payload:v1:${domain}\n`)
    .update(canonicalJson(payload))
    .update("\n")
    .digest("hex");
}

export function* canonicalInventoryLines(
  header: unknown,
  records: Iterable<unknown>,
): IterableIterator<string> {
  yield `${canonicalJson(header)}\n`;
  for (const record of records) yield `${canonicalJson(record)}\n`;
}

export function inventoryRecordHash() {
  return createHash("sha256").update("latchmap:records:v1:inventory\n");
}

export function recordStreamDigest(
  domain: "inventory",
  header: unknown,
  records: Iterable<unknown>,
): string {
  if (domain !== "inventory") throw new RangeError("Unsupported digest domain");
  const hash = inventoryRecordHash();
  for (const line of canonicalInventoryLines(header, records))
    hash.update(line);
  return hash.digest("hex");
}

// For validated ASCII aliases, UTF-16 code units equal UTF-8 bytes.
export function compareAliases(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
