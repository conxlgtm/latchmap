import { schemaRevision } from "@latchmap/core/vocabulary";
import type { z } from "zod";
import { ContractError, isContractCode } from "./error.ts";
import { documentHeader } from "./wire.ts";

export function documentKind(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ContractError("INVALID_DOCUMENT", "");
  if (!("schemaVersion" in input) || typeof input.schemaVersion !== "string")
    throw new ContractError("INVALID_DOCUMENT", "/schemaVersion");
  if (input.schemaVersion !== schemaRevision)
    throw new ContractError("UNSUPPORTED_VERSION", "/schemaVersion");
  if (!("kind" in input)) throw new ContractError("UNKNOWN_KIND", "/kind");
  const kind = documentHeader.shape.kind.safeParse(input.kind);
  if (!kind.success) throw new ContractError("UNKNOWN_KIND", "/kind");
  return kind.data;
}

export function validated<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  if (!issue) throw new Error("Schema rejected a document without an issue");
  // Closed schemas and relation checks name only fixed fields and array indices.
  // Zod's message can contain input values. Do not copy it to the diagnostic.
  const path = issue.path.map((part) => `/${String(part)}`).join("");
  const code =
    issue.code === "custom" && isContractCode(issue.message)
      ? issue.message
      : "INVALID_DOCUMENT";
  throw new ContractError(code, path);
}
