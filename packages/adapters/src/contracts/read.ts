import type { z } from "zod";
import { defaultLimits } from "./budgets.ts";
import { capabilities, registry } from "./capabilities.ts";
import { documentKind, validated } from "./checked.ts";
import { gate, limits } from "./controls.ts";
import { inventoryManifest, receipt } from "./documents.ts";
import { ContractError } from "./error.ts";
import { parseStrictJson } from "./json.ts";
import { validation } from "./validation.ts";

const summaryCounts = new Set([
  "declaredScopes",
  "declaredFileCount",
  "declaredAccountUniverse",
  "inputArtifacts",
  "outputArtifacts",
  "conditionCount",
]);

export function decodeDocument(
  bytes: Uint8Array,
  options?: { maxBytes?: number; maxDepth?: number },
): DecodedDocument {
  let unsafe: Map<string, string> | undefined;
  function note(kind: string, path: string) {
    unsafe ??= new Map();
    if (!unsafe.has(kind)) unsafe.set(kind, path);
  }
  const input = parseStrictJson(bytes, {
    ...options,
    onUnsafeInteger(path) {
      if (path.length === 1) {
        const field = path[0];
        if (typeof field === "string" && Object.hasOwn(defaultLimits, field)) {
          note("limits", `/${field}`);
        }
      }
      if (path.length >= 3 && path.length <= 5) {
        const [table, index, first, second, third] = path;
        if (typeof index !== "number") return;
        if (table === "algorithms" && path.length === 3 && first === "alg")
          note("registry", `/algorithms/${index}/alg`);
        if (table === "entries" || table === "capabilities") {
          const kind = table === "entries" ? "capabilities" : "registry";
          if (path.length === 3 && first === "alg")
            note(kind, `/${table}/${index}/alg`);
          else if (path.length === 4 && first === "peer" && second === "alg")
            note(kind, `/${table}/${index}/peer/alg`);
          else if (
            path.length === 4 &&
            first === "key" &&
            (second === "modulusBits" || second === "exponent")
          )
            note(kind, `/${table}/${index}/key/${second}`);
          else if (
            path.length === 5 &&
            first === "peer" &&
            second === "key" &&
            (third === "modulusBits" || third === "exponent")
          )
            note(kind, `/${table}/${index}/peer/key/${third}`);
        }
        return;
      }
      if (path.length !== 2) return;
      const [parent, field] = path;
      if (parent === "snapshot" && field === "accountUniverse") {
        note("inventory-manifest", "/snapshot/accountUniverse");
      }
      if (
        parent === "summary" &&
        typeof field === "string" &&
        summaryCounts.has(field)
      ) {
        note("validation", `/summary/${field}`);
      }
      // Every resource in the 1.0 receipt is a count or null.
      if (
        parent === "resources" &&
        typeof field === "string" &&
        Object.hasOwn(receipt.shape.resources.shape, field)
      ) {
        note("receipt", `/resources/${field}`);
      }
    },
  });
  const kind = documentKind(input);
  const badCount = unsafe?.get(kind);
  if (badCount !== undefined)
    throw new ContractError("INVALID_NUMBER", badCount);
  switch (kind) {
    case "limits":
      return validated(limits, input);
    case "gate":
      return validated(gate, input);
    case "inventory-manifest":
      return validated(inventoryManifest, input);
    case "receipt":
      return validated(receipt, input);
    case "validation":
      return validated(validation, input);
    case "registry":
      return validated(registry, input);
    case "capabilities":
      return validated(capabilities, input);
    default:
      throw new ContractError("UNAVAILABLE_KIND", "/kind");
  }
}

export type DecodedDocument = z.output<
  | typeof registry
  | typeof capabilities
  | typeof limits
  | typeof gate
  | typeof inventoryManifest
  | typeof receipt
  | typeof validation
>;
