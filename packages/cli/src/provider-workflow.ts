import {
  type InventoryData,
  summarizeProviderTotals,
  type ProviderTotalsDocument,
} from "@latchmap/adapters/contracts";
import type { AssessmentResult } from "@latchmap/auditor/public-result";
import type { SimulationResult } from "@latchmap/simulator/public-result";
import type {
  AssessmentScopeBounds,
  ProviderEvidenceRequest,
  ProviderTotalsAssessment,
  ProviderTotalsFacts,
  ProviderTotalsSimulation,
} from "./public-result.ts";

const requests: readonly ProviderEvidenceRequest[] = [
  {
    code: "account-roster",
    question:
      "What is the distinct account total at this snapshot, including accounts without credentials and known exclusions?",
  },
  {
    code: "credential-mapping",
    question:
      "Which credentials belong to each scoped account, and which lists or algorithms are incomplete?",
  },
  {
    code: "qualifying-sign-in",
    question:
      "Which paths have dated qualifying sign-in proof, reachability and known enrollment authority?",
  },
  {
    code: "alternative-methods",
    question:
      "Which direct alternatives are available, approved and independent under this policy?",
  },
  {
    code: "approved-recovery",
    question:
      "Which accounts have an approved, available and independent recovery route?",
  },
];

type Questions = Record<ProviderEvidenceRequest["code"], boolean>;

function requestedEvidence(missing: Questions) {
  return requests.filter(({ code }) => missing[code]);
}

export function assessmentProviderGaps({
  population,
  credentials,
  current,
  retireNow,
  loss,
}: AssessmentResult) {
  const omitted = population.omitted;
  const rosterMissing = omitted !== 0 || population.coverage !== "complete";
  const scopeBounds: AssessmentScopeBounds | undefined = rosterMissing
    ? {
        basis: "declared-rp-scope",
        newDirectLoss: {
          min: loss.certain,
          max: omitted === null ? null : loss.certain + loss.possible + omitted,
        },
        withoutDirectAfterRefusal: {
          min: loss.retireNowWithoutDirect.min,
          max:
            omitted === null ? null : loss.retireNowWithoutDirect.max + omitted,
        },
      }
    : undefined;
  const directUnknown =
    current.direct.unknown > 0 || retireNow.direct.unknown > 0;
  const providerRequests = requestedEvidence({
    "account-roster": rosterMissing,
    "credential-mapping":
      population.paths.credentials.complete !== population.included ||
      credentials.accountsWithUnresolvedAlgorithm > 0,
    "qualifying-sign-in":
      directUnknown ||
      (current.targetCoverage.unknownOutcomes ?? 0) > 0 ||
      (retireNow.targetCoverage.unknownOutcomes ?? 0) > 0,
    "alternative-methods":
      directUnknown ||
      population.paths.alternatives.complete !== population.included,
    "approved-recovery":
      current.recovery.unknown > 0 ||
      retireNow.recovery.unknown > 0 ||
      population.paths.recovery.complete !== population.included,
  });
  return {
    ...(scopeBounds === undefined ? {} : { scopeBounds }),
    ...(providerRequests.length === 0 ? {} : { providerRequests }),
  };
}

export function reviewFrozenEvidence(
  inventory: InventoryData,
  report: SimulationResult,
) {
  const { snapshot } = inventory;
  let credentialsMissing =
    snapshot.coverage.credentials !== "complete" ||
    inventory.credentials.some(({ alg }) => alg === null);
  let alternativesMissing = snapshot.coverage.methods !== "complete";
  let recoveryMissing = alternativesMissing;
  let directUnknown = false;
  let targetUnknown = false;
  for (const { coverage } of inventory.accounts) {
    if (coverage === "inherit") continue;
    credentialsMissing ||= coverage.credentials !== "complete";
    alternativesMissing ||= coverage.alternatives !== "complete";
    recoveryMissing ||= coverage.recovery !== "complete";
  }
  for (const { views } of report.replicates) {
    for (const view of views) {
      const retired = view.metrics.retireNow;
      directUnknown ||= view.direct.unknown > 0 || retired.direct.unknown > 0;
      recoveryMissing ||=
        view.recovery.unknown > 0 || retired.recovery.unknown > 0;
      targetUnknown ||=
        view.metrics.targetCoverage.unknownOutcomes > 0 ||
        retired.targetCoverage.unknownOutcomes > 0;
    }
  }
  const providerRequests = requestedEvidence({
    "account-roster":
      snapshot.accountUniverse === null ||
      snapshot.coverage.accounts !== "complete",
    "credential-mapping": credentialsMissing,
    "qualifying-sign-in":
      directUnknown ||
      targetUnknown ||
      snapshot.coverage.evidence !== "complete",
    "alternative-methods": alternativesMissing || directUnknown,
    "approved-recovery": recoveryMissing,
  });
  return {
    providerRequests,
    partial:
      providerRequests.length > 0 || snapshot.coverage.sessions !== "complete",
  };
}

export function providerTotalsFacts(
  document: ProviderTotalsDocument,
): ProviderTotalsFacts {
  const { credentialRows, semanticDigest } = summarizeProviderTotals(document);
  return {
    kind: "result",
    schemaVersion: "1.0",
    basis: "provider-algorithm-totals",
    asOf: document.asOf,
    scope: { rp: document.rp, mappingRevision: document.mappingRevision },
    inventorySource: document.sourceClass,
    inputDigest: semanticDigest,
    population: {
      declared: document.accountUniverse,
      included: null,
      omitted: null,
    },
    credentials: {
      unit: "credential-rows",
      rows: credentialRows,
      algorithms: document.algorithms,
    },
    accountMetrics: null,
    unavailableReason: "account-mapping-not-supplied",
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "not-requested",
    },
    providerRequests:
      document.accountUniverse === null ? requests : requests.slice(1),
  };
}

export function renderProviderTotals(
  report: ProviderTotalsAssessment | ProviderTotalsSimulation,
  format: "json" | "terminal",
  color: boolean,
): string {
  if (format === "json") return `${JSON.stringify(report)}\n`;
  const title = "Provider credential totals (partial evidence)";
  const lines = [
    color ? `\x1b[1m${title}\x1b[0m` : title,
    `Relying party: ${report.scope.rp}. Snapshot: ${report.asOf}.`,
    `Reported credential rows: ${report.credentials.rows}.`,
    `Declared account population: ${report.population.declared ?? "unknown"}.`,
    "Account-level results are unavailable. Credential counts do not count sign-ins or accounts.",
    report.command === "assess"
      ? `Proposed cutoff: ${report.cutoff.at ?? "not dated"}. The report does not approve refusal.`
      : `Scenario: ${report.scenario}. No projection was computed.`,
    ...report.providerRequests.map(({ question }) => `  ${question}`),
  ];
  for (const { alg, credentials } of report.credentials.algorithms)
    lines.push(
      `  Algorithm ${alg ?? "unknown"}: ${credentials} credential rows.`,
    );
  return `${lines.join("\n")}\n`;
}
