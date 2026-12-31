import { z } from "zod";
import { doctorResultSchema } from "./doctor-result.ts";
import { doctorSettingsSchema } from "./doctor-settings.ts";
import { environment } from "./audit-environment.ts";
import { ruleConfiguration } from "./audit-rules.ts";
import { capabilities, registry } from "./capabilities.ts";
import { cohortMarginals } from "./cohort-marginals.ts";
import { gate, limits } from "./controls.ts";
import { inventoryManifest, receipt } from "./documents.ts";
import { inventory } from "./inventory.ts";
import { inventoryLineHeader, inventoryLineRecord } from "./inventory-rows.ts";
import { labResult } from "./lab-result.ts";
import { policy, policyHistoryAnchor } from "./policy.ts";
import { population } from "./population.ts";
import { providerTotals } from "./provider-totals.ts";
import { checkResult } from "./result-check.ts";
import { comparison } from "./result-comparison.ts";
import { resultEnvelope } from "./result-envelope.ts";
import { scenarioGrid } from "./scenario-grid.ts";
import { scenario } from "./scenario.ts";
import { validation } from "./validation.ts";
import {
  documentHeader,
  evidence,
  evidenceReason,
  supportState,
} from "./wire.ts";

export const contracts = {
  "doctor-settings": doctorSettingsSchema,
  "doctor-result": doctorResultSchema,
  "document-header": documentHeader,
  "evidence-record": evidence,
  "evidence-reason": evidenceReason,
  "support-state": supportState,
  "inventory-manifest": inventoryManifest,
  receipt,
  gate,
  limits,
  validation,
  inventory,
  "inventory-line-header": inventoryLineHeader,
  "inventory-line-record": inventoryLineRecord,
  capabilities,
  registry,
  policy,
  "policy-history-anchor": policyHistoryAnchor,
  population,
  "cohort-marginals": cohortMarginals,
  "provider-totals": providerTotals,
  scenario,
  "scenario-grid": scenarioGrid,
  environment,
  "rule-configuration": ruleConfiguration,
  "lab-result": labResult,
  result: resultEnvelope,
  comparison,
  "check-result": checkResult,
} as const;

export function exportSchema(name: keyof typeof contracts) {
  return {
    $id: `urn:latchmap:schema:1.0:${name}`,
    ...z.toJSONSchema(contracts[name], {
      target: "draft-2020-12",
      io: "input",
      ...(["result", "comparison", "check-result"].includes(name)
        ? { reused: "ref" }
        : {}),
    }),
  };
}
