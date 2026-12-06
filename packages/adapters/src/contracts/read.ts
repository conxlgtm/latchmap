import { schemaRevision } from "@latchmap/core/vocabulary";
import type { z } from "zod";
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

export function decodeDocument(bytes: Uint8Array) {
  const input = parseStrictJson(bytes);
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
    case "inventory-manifest":
      return validated(inventoryManifest, input);
    case "receipt":
      return validated(receipt, input);
    default:
      throw new ContractError("UNAVAILABLE_KIND", "/kind");
  }
}
