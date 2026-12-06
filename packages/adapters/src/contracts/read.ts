import { schemaRevision } from "@latchmap/core/vocabulary";
import type { z } from "zod";
import { defaultLimits } from "./budgets.ts";
import { gate, limits } from "./controls.ts";
import { inventoryManifest, receipt } from "./documents.ts";
import { ContractError, isContractCode } from "./error.ts";
import { parseStrictJson } from "./json.ts";
import { documentHeader } from "./wire.ts";

function validated<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  if (!issue) throw new Error("Schema rejected a document without an issue");
  // These closed schemas have only declared field names and array indices in paths.
  // Unknown keys can appear in Zod's message and keys list; neither is returned.
  const path = issue.path.map((part) => `/${String(part)}`).join("");
  const code =
    issue.code === "custom" && isContractCode(issue.message)
      ? issue.message
      : "INVALID_DOCUMENT";
  throw new ContractError(code, path);
}

export function decodeDocument(
  bytes: Uint8Array,
  options?: { maxBytes?: number; maxDepth?: number },
): DecodedDocument {
  let invalidUniverse = false;
  let invalidResource: string | undefined;
  let invalidBudget: string | undefined;
  const input = parseStrictJson(bytes, {
    ...options,
    onUnsafeInteger(path) {
      if (path.length === 1) {
        const field = path[0];
        if (typeof field === "string" && Object.hasOwn(defaultLimits, field)) {
          invalidBudget ??= field;
        }
      }
      if (path.length !== 2) return;
      const [parent, field] = path;
      if (parent === "snapshot" && field === "accountUniverse") {
        invalidUniverse = true;
      }
      // Every resource in the 1.0 receipt is a count or null.
      if (
        parent === "resources" &&
        typeof field === "string" &&
        Object.hasOwn(receipt.shape.resources.shape, field)
      ) {
        invalidResource ??= field;
      }
    },
  });
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ContractError("INVALID_DOCUMENT", "");
  }
  if (!("schemaVersion" in input) || typeof input.schemaVersion !== "string") {
    throw new ContractError("INVALID_DOCUMENT", "/schemaVersion");
  }
  if (input.schemaVersion !== schemaRevision)
    throw new ContractError("UNSUPPORTED_VERSION", "/schemaVersion");
  if (!("kind" in input)) throw new ContractError("UNKNOWN_KIND", "/kind");
  const kind = documentHeader.shape.kind.safeParse(input.kind);
  if (!kind.success) throw new ContractError("UNKNOWN_KIND", "/kind");
  switch (kind.data) {
    case "limits":
      if (invalidBudget !== undefined)
        throw new ContractError("INVALID_NUMBER", `/${invalidBudget}`);
      return validated(limits, input);
    case "gate":
      return validated(gate, input);
    case "inventory-manifest":
      if (invalidUniverse)
        throw new ContractError("INVALID_NUMBER", "/snapshot/accountUniverse");
      return validated(inventoryManifest, input);
    case "receipt":
      if (invalidResource !== undefined)
        throw new ContractError(
          "INVALID_NUMBER",
          `/resources/${invalidResource}`,
        );
      return validated(receipt, input);
    default:
      throw new ContractError("UNAVAILABLE_KIND", "/kind");
  }
}

export type DecodedDocument = z.output<
  typeof limits | typeof gate | typeof inventoryManifest | typeof receipt
>;
