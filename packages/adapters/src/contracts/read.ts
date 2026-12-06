import { policyActions } from "@latchmap/core/policy-types";
import type { z } from "zod";
import { environment } from "./audit-environment.ts";
import { ruleConfiguration } from "./audit-rules.ts";
import { defaultLimits, type InventoryCountLimits } from "./budgets.ts";
import { capabilities, registry } from "./capabilities.ts";
import { documentKind, validated } from "./checked.ts";
import { cohortMarginals } from "./cohort-marginals.ts";
import { reportGate } from "./ci-gate.ts";
import { coverageGate, limits } from "./controls.ts";
import { inventoryManifest, receipt } from "./documents.ts";
import { ContractError, InventoryLimitError } from "./error.ts";
import { decodeInventoryText } from "./inventory.ts";
import { type InventoryData, isInventoryTable } from "./inventory-rows.ts";
import {
  declaredJsonKind,
  jsonKindByteBudget,
  probeJsonBytes,
} from "./json-kind.ts";
import {
  jsonLimit,
  parseStrictJsonText,
  peekSchemaVersion,
  readJsonText,
} from "./json.ts";
import { labResult } from "./lab-result.ts";
import { policy, policyHistoryAnchor } from "./policy.ts";
import { population } from "./population.ts";
import {
  providerTotals,
  providerTotalsIntegerPath,
} from "./provider-totals.ts";
import { checkResult } from "./result-check.ts";
import { comparison } from "./result-comparison.ts";
import { resultEnvelope } from "./result-envelope.ts";
import { scenarioGrid, scenarioGridIntegerPath } from "./scenario-grid.ts";
import { scenario, scenarioIntegerPath } from "./scenario.ts";
import { validation } from "./validation.ts";

const summaryCounts = new Set([
  "declaredScopes",
  "declaredFileCount",
  "declaredAccountUniverse",
  "inputArtifacts",
  "outputArtifacts",
  "conditionCount",
]);

// Only fixed field names and array indices may appear in diagnostics.
function isPolicyInteger(path: readonly (string | number)[]) {
  const [table, index, field, member, last] = path;
  if (typeof index !== "number") return false;
  switch (table) {
    case "sources":
    case "targets":
      return path.length === 2;
    case "revisions":
      if (typeof member !== "number") return false;
      if (field === "restrictions") return path.length === 5 && last === "alg";
      return (
        path.length === 4 &&
        (field === "register" ||
          field === "authenticate" ||
          field === "deprecatedForRegistration" ||
          field === "distrust")
      );
    case "incidents":
      return (
        field === "selector" &&
        ((path.length === 4 && member === "alg") ||
          (path.length === 5 &&
            (member === "algorithms" || member === "unresolvedAlgorithms") &&
            typeof last === "number"))
      );
    case "profiles":
      return (
        path.length === 5 &&
        field === "requirements" &&
        policyActions.some((action) => action === member) &&
        last === "maxAgeMs"
      );
    default:
      return false;
  }
}

export function decodeDocument(
  bytes: Uint8Array,
  options?: InventoryCountLimits & {
    maxBytes?: number;
    maxDepth?: number;
    maxInventoryBytes?: number;
    maxResultBytes?: number;
    beforeInventory?: () => void;
    beforeResult?: () => void;
  },
): DecodedDocument {
  const maxBytes = jsonLimit(options?.maxBytes, defaultLimits.maxInputBytes);
  const maxInventoryBytes = jsonLimit(
    options?.maxInventoryBytes,
    defaultLimits.maxInventoryBytes,
  );
  const maxResultBytes =
    options?.maxResultBytes === undefined
      ? maxBytes
      : jsonLimit(options.maxResultBytes, defaultLimits.maxOutputBytes);
  if (bytes.byteLength > Math.max(maxBytes, maxInventoryBytes, maxResultBytes))
    throw new ContractError("INPUT_TOO_LARGE", "");
  const commonBudget = Math.min(maxBytes, maxInventoryBytes, maxResultBytes);
  const smallText =
    bytes.byteLength <= commonBudget
      ? readJsonText(bytes, commonBudget)
      : undefined;
  const declared =
    smallText === undefined
      ? probeJsonBytes(bytes)
      : declaredJsonKind(smallText);
  const budget = jsonKindByteBudget(
    declared,
    maxBytes,
    maxInventoryBytes,
    maxResultBytes,
  );
  if (declared === "result") options?.beforeResult?.();
  if (declared === "inventory") {
    options?.beforeInventory?.();
    if (bytes.byteLength > budget)
      throw new InventoryLimitError("INPUT_TOO_LARGE", "");
    const text = smallText ?? readJsonText(bytes, budget);
    return decodeInventoryText(text, peekSchemaVersion(text), options);
  }
  const text = smallText ?? readJsonText(bytes, budget);
  let unsafe: Map<string, string> | undefined;
  function note(kind: string, path: string) {
    unsafe ??= new Map();
    if (!unsafe.has(kind)) unsafe.set(kind, path);
  }
  const input = parseStrictJsonText(text, {
    maxDepth: options?.maxDepth,
    onUnsafeInteger(path) {
      if (declared === "result") {
        // Every saved report number is an exact integer. Do not echo raw keys.
        note("result", path[0] === "receipt" ? "/receipt" : "/payload");
        return;
      }
      if (path[0] === "conditions") note("gate", "/conditions");
      if (isPolicyInteger(path)) note("policy", `/${path.join("/")}`);
      const scenarioPath = scenarioIntegerPath(path);
      if (scenarioPath !== undefined) note("scenario", scenarioPath);
      const gridPath = scenarioGridIntegerPath(path);
      if (gridPath !== undefined) note("scenario-grid", gridPath);
      const totalsPath = providerTotalsIntegerPath(path);
      if (totalsPath !== undefined) note("provider-totals", totalsPath);
      const [auditTable, auditIndex, auditField, auditItem] = path;
      if (typeof auditIndex === "number") {
        if (auditTable === "facts") {
          if (
            path.length === 3 &&
            (auditField === "alg" ||
              auditField === "limit" ||
              auditField === "length" ||
              auditField === "before" ||
              auditField === "after")
          ) {
            note("environment", `/facts/${auditIndex}/${auditField}`);
          } else if (
            path.length === 4 &&
            auditField === "value" &&
            typeof auditItem === "number"
          ) {
            note("environment", `/facts/${auditIndex}/value/${auditItem}`);
          }
        } else if (
          auditTable === "compatibility" &&
          auditField === "request" &&
          ((path.length === 4 &&
            (auditItem === "alg" || auditItem === "maxAgeMs")) ||
            (path.length === 5 && auditItem === "peer" && path[4] === "alg") ||
            (path.length === 5 &&
              auditItem === "key" &&
              (path[4] === "modulusBits" || path[4] === "exponent")) ||
            (path.length === 6 &&
              auditItem === "peer" &&
              path[4] === "key" &&
              (path[5] === "modulusBits" || path[5] === "exponent")))
        ) {
          note("environment", `/${path.join("/")}`);
        } else if (
          auditTable === "rules" &&
          path.length === 3 &&
          auditField === "maxOmittedAccounts"
        ) {
          note("rule-configuration", `/rules/${auditIndex}/maxOmittedAccounts`);
        }
      }
      note("population", "");
      if (path.length === 1 && path[0] === "population") {
        note("cohort-marginals", "/population");
      }
      const [root, scope, table, index, valueField] = path;
      if (
        path.length === 3 &&
        root === "marginals" &&
        typeof scope === "number" &&
        table === "accounts"
      ) {
        note("cohort-marginals", `/marginals/${scope}/accounts`);
      }
      if (root === "summary") {
        if (scope === "rows" && path.length === 3 && isInventoryTable(table))
          note("validation", `/summary/rows/${table}`);
        if (scope === "credentialRows" && path.length === 2)
          note("validation:provider-totals", "/summary/credentialRows");
        if (scope === "input") {
          const totalsPath = providerTotalsIntegerPath(path, 2);
          if (totalsPath !== undefined)
            note("validation:provider-totals", `/summary/input${totalsPath}`);
          if (path.length === 3 && table === "population") {
            note("validation:cohort-marginals", "/summary/input/population");
          } else if (
            path.length === 5 &&
            table === "marginals" &&
            typeof index === "number" &&
            valueField === "accounts"
          ) {
            note(
              "validation:cohort-marginals",
              `/summary/input/marginals/${index}/accounts`,
            );
          }
        } else if (
          path.length === 4 &&
          scope === "pairs" &&
          typeof table === "number" &&
          (index === "min" || index === "max")
        ) {
          note(
            "validation:cohort-marginals",
            `/summary/pairs/${table}/${index}`,
          );
        }
      }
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
  const marker =
    kind === "validation" &&
    input !== null &&
    typeof input === "object" &&
    "inputKind" in input &&
    (input.inputKind === "cohort-marginals" ||
      input.inputKind === "provider-totals")
      ? `validation:${input.inputKind}`
      : declared === "result"
        ? declared
        : kind;
  const badCount = unsafe?.get(marker);
  if (badCount !== undefined)
    throw new ContractError("INVALID_NUMBER", badCount);
  switch (kind) {
    case "limits":
      return validated(limits, input);
    case "gate":
      return input !== null && typeof input === "object" && "target" in input
        ? validated(reportGate, input)
        : validated(coverageGate, input);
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
    case "policy":
      return validated(policy, input);
    case "policy-history-anchor":
      return validated(policyHistoryAnchor, input);
    case "scenario":
      return validated(scenario, input);
    case "scenario-grid":
      return validated(scenarioGrid, input);
    case "population":
      return validated(population, input);
    case "cohort-marginals":
      return validated(cohortMarginals, input);
    case "provider-totals":
      return validated(providerTotals, input);
    case "environment":
      return validated(environment, input);
    case "rule-configuration":
      return validated(ruleConfiguration, input);
    case "lab-result":
      return validated(labResult, input);
    case "result":
      return validated(resultEnvelope, input);
    case "comparison":
      return validated(comparison, input);
    case "check-result":
      return validated(checkResult, input);
    default:
      throw new ContractError("UNAVAILABLE_KIND", "/kind");
  }
}

export type DecodedDocument =
  | InventoryData
  | z.output<
      | typeof registry
      | typeof capabilities
      | typeof policy
      | typeof policyHistoryAnchor
      | typeof limits
      | typeof coverageGate
      | typeof reportGate
      | typeof inventoryManifest
      | typeof receipt
      | typeof validation
      | typeof scenario
      | typeof scenarioGrid
      | typeof population
      | typeof cohortMarginals
      | typeof providerTotals
      | typeof environment
      | typeof ruleConfiguration
      | typeof labResult
      | typeof resultEnvelope
      | typeof comparison
      | typeof checkResult
    >;
