import {
  assessmentModelIsPartial,
  attachmentEvidenceIsPartial,
  normalizeInventory,
  payloadDigest,
  type InventoryData,
} from "@latchmap/adapters/contracts";
import { withIndexedLocalInventory } from "@latchmap/adapters/indexed-inventory";
import {
  AssessmentError,
  createAssessmentAccumulator,
} from "@latchmap/auditor/assess";
import type {
  AssessmentResult,
  AuditOutcome,
} from "@latchmap/auditor/public-result";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import { policyInstant } from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  HistoryAnchor,
} from "@latchmap/core/policy-types";
import {
  auditBindingDigest,
  readAssessmentTests,
} from "./assessment-test-evidence.ts";
import {
  beginInventoryAudit,
  prepareAuditEvaluator,
  readAuditDocuments,
  readAuditEnvironment,
  type AuditEvidenceFiles,
} from "./audit-file.ts";
import type { ObserveInput } from "./document-input.ts";
import { CliFault } from "./fault.ts";
import { readInventory, type InventoryLimits } from "./inventory-input.ts";
import type {
  AssessmentAuditLink,
  AssessmentBlocker,
  AssessmentForecast,
  AssessmentIntegration,
} from "./public-result.ts";
import { runAssessmentForecast } from "./simulation-file.ts";

interface EvidenceSelection extends AuditEvidenceFiles {
  readonly environment: string | undefined;
  readonly variants: readonly string[];
  readonly testEvidence: readonly string[];
}

interface IntegratedFiles {
  readonly path: string;
  readonly rp: string | undefined;
  readonly out: string | undefined;
  readonly evidence: EvidenceSelection;
}

type AssessmentFacts = Parameters<
  typeof createAssessmentAccumulator
>[0]["inventory"];
type Count = ReturnType<typeof createAssessmentAccumulator>["count"];

export function requireAssessmentScope(
  scopes: readonly string[],
  policyRp: string,
  selectedRp: string | undefined,
) {
  if (scopes.length !== 1) throw new CliFault(2, "ASSESSMENT_SINGLE_RP");
  if (
    scopes[0] !== policyRp ||
    (selectedRp !== undefined && selectedRp !== policyRp)
  )
    throw new AssessmentError("ASSESSMENT_SCOPE_MISMATCH");
}

function freshness(asOf: string, referenceTime: string | undefined) {
  if (referenceTime === undefined)
    return { referenceTime: asOf, snapshotAgeMs: null };
  const snapshotAgeMs = policyInstant(referenceTime) - policyInstant(asOf);
  if (snapshotAgeMs < 0)
    throw new CliFault(2, "REFERENCE_BEFORE_SNAPSHOT", "/reference-time");
  return { referenceTime, snapshotAgeMs };
}

function findingBlocker(finding: AuditOutcome): AssessmentBlocker {
  return {
    kind: "audit-finding",
    rule: finding.rule,
    component: finding.component,
    condition: finding.condition,
    severity: finding.severity,
    next: finding.retest,
  };
}

function highestPriority(
  result: AssessmentResult,
  integration: Omit<AssessmentIntegration, "highestPriorityBlocker">,
): AssessmentBlocker | null {
  const findings =
    integration.audit.status === "linked"
      ? integration.audit.report.outcomes
      : [];
  const safety = findings.find(
    (check) =>
      check.status === "confirmed-finding" && check.severity === "critical",
  );
  if (safety) return findingBlocker(safety);
  if (result.loss.certain > 0) {
    return {
      kind: "direct-access-loss",
      confirmed: result.loss.certain,
      possibleAdditional: result.loss.possible,
      includedAccounts: result.population.included,
      next: "Establish an independent, qualifying sign-in path before refusal. Then repeat the assessment.",
    };
  }
  const blocker = findings.find(
    (check) =>
      check.status === "confirmed-finding" && check.severity === "high",
  );
  if (blocker) return findingBlocker(blocker);
  if (
    assessmentModelIsPartial(result) ||
    attachmentEvidenceIsPartial(integration)
  )
    return {
      kind: "missing-evidence",
      next: "Resolve the stated scope and evidence gaps before making a cutoff decision.",
    };
  return null;
}

export async function runIntegratedAssessment(
  files: IntegratedFiles,
  policy: CompiledPolicy,
  historyAnchor: HistoryAnchor | undefined,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
) {
  const rp = policy.document.rp;
  const selection = files.evidence;
  const environment =
    selection.environment === undefined
      ? undefined
      : await readAuditEnvironment(
          selection.environment,
          limits,
          signal,
          observe,
        );
  const documents = await readAuditDocuments(
    selection,
    limits,
    signal,
    observe,
  );

  async function evaluate(
    facts: AssessmentFacts,
    digest: () => string | Promise<string>,
    forEach: (count: Count) => void | Promise<void>,
  ) {
    const { snapshot, observedAccounts } = facts;
    requireAssessmentScope(snapshot.scope, rp, files.rp);
    const time = freshness(snapshot.asOf, documents.referenceTime);
    const assessment = createAssessmentAccumulator({
      inventory: facts,
      policy,
    });
    let audit: AssessmentAuditLink = { status: "not-requested" };
    let auditCount: ReturnType<typeof beginInventoryAudit> | undefined;
    let auditReport:
      Awaited<ReturnType<typeof prepareAuditEvaluator>> | undefined;
    if (environment !== undefined) {
      const reasons: ("scope" | "snapshot-time")[] = [];
      if (environment.rp !== rp) reasons.push("scope");
      if (environment.asOf !== snapshot.asOf) reasons.push("snapshot-time");
      if (reasons.length > 0) {
        audit = {
          status: "unmatched",
          environment: environment.id,
          rp: environment.rp,
          asOf: environment.asOf,
          manifestDigest: payloadDigest("environment", environment),
          reasons,
        };
      } else {
        auditReport = await prepareAuditEvaluator(
          selection.sources,
          { environment, policy, historyAnchor },
          documents,
          limits,
          signal,
        );
        auditCount = beginInventoryAudit(
          snapshot,
          observedAccounts,
          environment,
          policy,
          true,
        );
      }
    }
    await forEach((bundle, evidence) => {
      assessment.count(bundle, evidence);
      auditCount?.accumulator.count(bundle, evidence);
    });
    const inventoryDigest = await digest();
    if (auditCount && auditReport) {
      const report = auditReport({
        facts: auditCount.facts,
        readiness: auditCount.accumulator.finish(),
        digest: inventoryDigest,
      });
      audit = {
        status: "linked",
        report,
        bindingDigest: auditBindingDigest(report),
      };
    }
    return { result: assessment.finish(), audit, inventoryDigest, ...time };
  }

  const indexed = await withIndexedLocalInventory(
    files.path,
    limits,
    signal,
    (data) =>
      evaluate(
        data.facts,
        () => data.digest(),
        async (count) => {
          const evidence = data.evidenceFor(rp);
          for await (const bundle of data.accounts()) count(bundle, evidence);
        },
      ),
    files.out,
  );
  let snapshot = indexed?.value;
  if (snapshot === undefined) {
    const input = await readInventory(
      files.path,
      limits,
      signal,
      observe && { onBytes: (bytes) => observe("inventory", bytes) },
    );
    // Normalize only when a semantic digest is required, before taking ownership.
    const normalized = normalizeInventory(input);
    const data = takeAccountBundles(input);
    snapshot = await evaluate(data, normalized.digest, (count) => {
      const evidence = new Map<string, InventoryData["evidence"][number]>();
      for (const record of data.evidence)
        if (record.scope.rp === rp) evidence.set(record.id, record);
      for (const bundle of data.accounts) count(bundle, evidence);
    });
  }
  const { result, inventoryDigest, audit, referenceTime, snapshotAgeMs } =
    snapshot;
  const tests = await readAssessmentTests(
    selection.testEvidence,
    {
      rp,
      asOf: result.asOf,
      referenceTime,
      inventoryDigest,
      policyDigest: policy.policyDigest,
      environment: audit.status === "linked" ? environment : undefined,
      environmentDigest: audit.status === "linked" ? audit.bindingDigest : null,
    },
    limits,
    signal,
    observe,
  );
  const forecasts: AssessmentForecast[] = [];
  for (const [index, path] of selection.variants.entries()) {
    forecasts.push(
      await runAssessmentForecast(
        { path, historyAnchor, out: files.out },
        {
          rp,
          asOf: result.asOf,
          inventoryDigest,
          policyDigest: policy.policyDigest,
          capabilitiesDigest:
            audit.status === "linked"
              ? audit.report.inputDigests.capabilities
              : null,
        },
        limits,
        signal,
        observe &&
          ((role, bytes) => observe(`variant-${index + 1}-${role}`, bytes)),
      ),
    );
  }
  const base = {
    inventoryDigest,
    policyDigest: policy.policyDigest,
    evidenceCut: result.asOf,
    referenceTime,
    audit,
    forecasts,
    tests,
  };
  const integration: AssessmentIntegration = {
    ...base,
    highestPriorityBlocker: highestPriority(result, base),
  };
  return { result, integration, snapshotAgeMs };
}
