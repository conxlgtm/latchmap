import {
  auditRuleIds,
  type AuditEnvironment,
  type AuditRuleConfiguration,
  type AuditRuleId,
} from "@latchmap/core/audit-input";
import type { CapabilityEntry } from "@latchmap/core/capabilities";
import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import {
  compareAlias,
  type AuditContext,
  type AuditCheck,
} from "./audit-check.ts";
import type { AuditReadinessInventory } from "./audit-inventory.ts";
import { auditCatalog } from "./audit-rules.ts";
import type {
  AuditCoverage,
  AuditInventoryFacts,
  AuditOutcome,
  AuditResult,
  AuditSourcePatternResult,
  AuditWaiver,
} from "./public-result.ts";

export type { AuditInventoryFacts, AuditResult } from "./public-result.ts";
export { createInventoryAuditAccumulator } from "./audit-inventory.ts";

export interface AuditInput {
  readonly environment: AuditEnvironment;
  readonly configuration?: AuditRuleConfiguration;
  readonly inventory?: AuditInventoryFacts;
  readonly readiness?: AuditReadinessInventory;
  readonly policy?: CompiledPolicy;
  readonly capabilities?: readonly CapabilityEntry[];
  readonly sourceReviews?: ReadonlyMap<
    string,
    readonly AuditSourcePatternResult[]
  >;
  readonly gateAt: string;
}

export class AuditEvaluationError extends Error {
  readonly code = "AUDIT_EVALUATION_FAILED";
  readonly revision = "1";
  readonly rule: AuditRuleId;

  constructor(rule: AuditRuleId) {
    super(`Could not evaluate audit rule ${rule}.`);
    this.name = "AuditEvaluationError";
    this.rule = rule;
  }
}

type CoverageCounts = { -readonly [Key in keyof AuditCoverage]: number };

function emptyCoverage(): CoverageCounts {
  return {
    evaluated: 0,
    applicableOrUnresolved: 0,
    excluded: 0,
    notApplicable: 0,
  };
}

function count(coverage: CoverageCounts, check: AuditCheck): void {
  switch (check.disposition) {
    case "evaluated":
      coverage.evaluated++;
      coverage.applicableOrUnresolved++;
      break;
    case "unresolved":
      coverage.applicableOrUnresolved++;
      break;
    case "excluded":
      coverage.excluded++;
      break;
    case "not-applicable":
      coverage.notApplicable++;
      break;
  }
}

function scopeKey(
  rule: AuditRuleId,
  component: string | null,
  condition: string,
): string {
  return `${rule}:${component ?? ""}:${condition}`;
}

export function runAudit(input: AuditInput): AuditResult {
  const { environment, configuration, gateAt } = input;
  const { asOf, id, rp } = environment;
  const at = policyInstant(asOf);
  const gate = policyInstant(gateAt);
  const components = new Set(
    environment.components.map((component) => component.id),
  );
  const configExclusions = new Set<string>();
  const waivers = new Map<string, AuditWaiver>();
  const expiredWaivers: AuditWaiver[] = [];
  for (const entry of configuration?.exclusions ?? []) {
    if (
      entry.rule === "DATA-CONFIG" &&
      entry.revision === "1" &&
      entry.rp === rp &&
      components.has(entry.component)
    ) {
      configExclusions.add(entry.component);
    }
  }
  for (const entry of configuration?.waivers ?? []) {
    if (
      entry.environment !== environment.id ||
      entry.revision !== "1" ||
      entry.rp !== rp ||
      (entry.component !== null && !components.has(entry.component))
    )
      continue;
    const {
      rule,
      revision,
      component,
      condition,
      id,
      owner,
      issue,
      expiresAt,
    } = entry;
    const state = policyInstant(expiresAt) <= gate ? "expired" : "active";
    const waiver = {
      rule,
      revision,
      component,
      environment: environment.id,
      rp,
      condition,
      id,
      owner,
      issue,
      expiresAt,
      state,
    } as const;
    waivers.set(scopeKey(rule, component, condition), waiver);
    if (state === "expired") expiredWaivers.push(waiver);
  }
  expiredWaivers.sort(
    (a, b) =>
      compareAlias(a.rule, b.rule) ||
      compareAlias(a.component ?? "", b.component ?? "") ||
      compareAlias(a.condition, b.condition),
  );

  const context: AuditContext = { input, at, configExclusions };
  const outcomes: AuditOutcome[] = [];
  const global = emptyCoverage();
  const byRule = {
    "DATA-ARTIFACTS": emptyCoverage(),
    "DATA-CONFIG": emptyCoverage(),
    "DATA-ROSTER": emptyCoverage(),
    "DATA-SOURCE": emptyCoverage(),
    ALG: emptyCoverage(),
    "ALG-INVENTORY": emptyCoverage(),
    REG: emptyCoverage(),
    VER: emptyCoverage(),
    LIFE: emptyCoverage(),
    "LIFE-PROOF": emptyCoverage(),
    ACCESS: emptyCoverage(),
    REC: emptyCoverage(),
    POL: emptyCoverage(),
    SESSION: emptyCoverage(),
    CAP: emptyCoverage(),
    SIZE: emptyCoverage(),
  } satisfies Record<AuditRuleId, AuditCoverage>;
  let population: AuditInventoryFacts | undefined;
  let evidenceGap = false;
  for (const rule of auditRuleIds) {
    const compiled = auditCatalog[rule];
    const coverage = byRule[rule];
    try {
      const { checks, inventory } = compiled.evaluate(context);
      if (inventory !== undefined) population = inventory;
      checks.sort(
        (a, b) =>
          compareAlias(a.component ?? "", b.component ?? "") ||
          compareAlias(a.condition, b.condition),
      );
      for (const check of checks) {
        count(global, check);
        count(coverage, check);
        evidenceGap ||= check.missingReasons.length !== 0;
        const finding =
          check.status === "potential-finding" ||
          check.status === "confirmed-finding";
        const waiver = finding
          ? (waivers.get(scopeKey(rule, check.component, check.condition)) ??
            null)
          : null;
        outcomes.push({
          rule,
          revision: compiled.revision,
          rp,
          severity: compiled.severity,
          ownerRole: compiled.ownerRole,
          remediation: compiled.remediation,
          retest: compiled.retest,
          limitation: compiled.limitation,
          waiver,
          ...check,
        });
      }
    } catch {
      throw new AuditEvaluationError(rule);
    }
  }

  const partial =
    evidenceGap ||
    global.evaluated < global.applicableOrUnresolved ||
    global.excluded > 0 ||
    environment.components.some(
      (component) => component.coverage !== "complete",
    ) ||
    (population !== undefined &&
      (population.coverage !== "complete" ||
        population.declared === null ||
        population.omitted !== 0));

  return {
    kind: "result",
    schemaVersion: "1.0",
    command: "audit",
    basis: "declared-evidence",
    disposition: {
      execution: "complete",
      evidence: partial ? "partial" : "complete",
      decision: "unevaluated",
      gate: "not-requested",
    },
    rp,
    asOf,
    environment: id,
    gateAt,
    catalogVersion: "1",
    outcomes,
    coverage: { global, byRule },
    ...(population === undefined ? {} : { population }),
    expiredWaivers,
  };
}
