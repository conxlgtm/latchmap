import type {
  AuditComponent,
  AuditConfigurationFact,
  AuditOperation,
  AuditRuleId,
} from "@latchmap/core/audit-input";
import { policyInstant } from "@latchmap/core/policy-history";
import { revisionAt } from "@latchmap/policy/actions";
import type { AuditInput } from "./audit.ts";
import type {
  AuditDisposition,
  AuditEvidence,
  AuditFactKind,
  AuditInventoryFacts,
  AuditMissingReason,
  AuditOutcome,
} from "./public-result.ts";

export const compareAlias = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

export interface AuditContext {
  readonly input: AuditInput;
  readonly at: number;
  readonly configExclusions: ReadonlySet<string>;
}

export type AuditCheck = Pick<
  AuditOutcome,
  | "component"
  | "condition"
  | "confidence"
  | "requiredFacts"
  | "missingReasons"
  | "evidence"
> &
  AuditDisposition;

type CompiledRule = Pick<
  AuditOutcome,
  | "revision"
  | "severity"
  | "ownerRole"
  | "remediation"
  | "retest"
  | "limitation"
> & {
  evaluate(context: AuditContext): {
    checks: AuditCheck[];
    inventory?: AuditInventoryFacts;
  };
};

type Target = Pick<AuditCheck, "component" | "condition" | "requiredFacts">;

function unresolved(
  target: Target,
  reason: string,
  missingReasons: readonly AuditMissingReason[],
  evidence: readonly AuditEvidence[] = [],
  applicability: "applicable" | "unknown" = "applicable",
): AuditCheck {
  return {
    ...target,
    disposition: "unresolved",
    applicability,
    status: "not-evaluated",
    confidence: { level: "low", reason },
    missingReasons,
    evidence,
  };
}

function evaluated(
  target: Target,
  status: "pass" | "confirmed-finding" | "potential-finding",
  level: AuditCheck["confidence"]["level"],
  reason: string,
  evidence: readonly AuditEvidence[] = [],
  missingReasons: readonly AuditMissingReason[] = [],
): AuditCheck {
  return {
    ...target,
    disposition: "evaluated",
    applicability: "applicable",
    status,
    confidence: { level, reason },
    missingReasons,
    evidence,
  };
}

function artifacts({
  input: { environment, policy, capabilities },
  at,
}: AuditContext): AuditCheck {
  const target: Target = {
    component: null,
    condition: "scoped-artifacts",
    requiredFacts: ["policy-revision", "capability-evidence"],
  };
  const missing: AuditMissingReason[] = [];
  const evidence: AuditEvidence[] = [];
  if (!policy) missing.push("policy-absent");
  else if (policy.document.rp !== environment.rp)
    missing.push("policy-rp-mismatch");
  else {
    const revision = revisionAt(policy, at);
    if (revision)
      evidence.push({
        kind: "policy-revision",
        id: revision.id,
        effective: revision.effective,
      });
    else missing.push("policy-revision-absent");
  }

  let matchesEnvironment = false;
  let matchesSnapshot = false;
  for (const row of capabilities ?? []) {
    if (row.scope.environment !== environment.id) continue;
    matchesEnvironment = true;
    if (
      policyInstant(row.at) > at ||
      (row.expiresAt !== null && policyInstant(row.expiresAt) <= at)
    )
      continue;
    matchesSnapshot = true;
    evidence.push({
      kind: "capability",
      id: row.id,
      source: row.source,
      at: row.at,
      evidenceClass: row.class,
    });
  }
  if (!matchesSnapshot) {
    missing.push(
      !capabilities?.length
        ? "capabilities-absent"
        : matchesEnvironment
          ? "capability-outside-snapshot"
          : "capability-scope-mismatch",
    );
  }
  evidence.sort(
    (a, b) => compareAlias(b.kind, a.kind) || compareAlias(a.id, b.id),
  );
  return missing.length > 0
    ? unresolved(
        target,
        "Required evidence is missing for this snapshot.",
        missing,
        evidence,
      )
    : evaluated(
        target,
        "pass",
        "high",
        "Both artifacts have evidence in scope.",
        evidence,
      );
}

function comparableValue(fact: AuditConfigurationFact): string | null {
  if (fact.value === null) return null;
  if (typeof fact.value === "boolean") return String(fact.value);
  // Preference order matters for offers. Allowlists describe membership.
  if (fact.key === "registration-offers") return fact.value.join(",");
  return [...new Set(fact.value)].sort((a, b) => a - b).join(",");
}

function compareConfiguration(
  target: Target,
  facts: AuditConfigurationFact[],
  requireObserved: boolean,
): AuditCheck {
  const groups = new Map<string, number>();
  const observedSnapshots = new Map<string, number>();
  const evidence: AuditEvidence[] = [];
  let comparable = 0;
  let observed = false;
  let observedConflict = false;
  for (const fact of facts.sort((a, b) => compareAlias(a.id, b.id))) {
    const value = comparableValue(fact);
    const {
      kind: provenance,
      source,
      at,
      version,
      artifactDigest,
    } = fact.provenance;
    let valueGroup = null;
    if (value !== null) {
      comparable++;
      valueGroup = groups.get(value) ?? groups.size + 1;
      groups.set(value, valueGroup);
      if (provenance === "observed") {
        observed = true;
        if (version !== null) {
          const snapshot = `${version}:${policyInstant(at)}`;
          const firstGroup = observedSnapshots.get(snapshot);
          if (firstGroup === undefined)
            observedSnapshots.set(snapshot, valueGroup);
          else if (firstGroup !== valueGroup) observedConflict = true;
        }
      }
    }
    evidence.push({
      kind: "configuration",
      id: fact.id,
      source,
      at,
      provenance,
      version,
      artifactDigest,
      coverage: fact.coverage,
      valueGroup,
    });
  }

  const missing: AuditMissingReason[] = [];
  if (comparable < facts.length) missing.push("configuration-value-unknown");
  if (comparable < 2) missing.push("configuration-comparison-absent");
  if (requireObserved && !observed) {
    missing.push("observed-configuration-absent");
    return unresolved(
      target,
      groups.size > 1
        ? "The records disagree, but no observed value is available."
        : "No observed value is available.",
      missing,
      evidence,
    );
  }
  if (groups.size > 1) {
    return observedConflict
      ? evaluated(
          target,
          "confirmed-finding",
          "high",
          "Observed records for the same version and time disagree.",
          evidence,
          missing,
        )
      : evaluated(
          target,
          "potential-finding",
          "medium",
          "The records disagree. They do not establish the deployed value.",
          evidence,
          missing,
        );
  }
  if (missing.length > 0)
    return unresolved(
      target,
      "The records lack values needed for comparison.",
      missing,
      evidence,
    );
  return evaluated(
    target,
    "pass",
    observed ? "medium" : "low",
    "The compared records agree.",
    evidence,
  );
}

function configuration({
  input: { configuration, environment },
  configExclusions,
}: AuditContext): AuditCheck[] {
  const setting = configuration?.rules.find(
    (rule) => rule.id === "DATA-CONFIG",
  );
  const requireObserved = setting?.requireObserved ?? false;
  const requiredFacts: readonly AuditFactKind[] = requireObserved
    ? ["configuration", "observed-configuration"]
    : ["configuration"];
  const targets = new Map(
    environment.components.map((component) => [
      component.id,
      {
        component,
        operations: new Map<
          AuditOperation,
          Map<string, AuditConfigurationFact[]>
        >(component.operations.map((operation) => [operation, new Map()])),
      },
    ]),
  );
  for (const fact of environment.facts) {
    if (fact.kind !== "configuration") continue;
    const keys = targets.get(fact.component)?.operations.get(fact.operation);
    if (!keys) continue;
    const records = keys.get(fact.key);
    if (records) records.push(fact);
    else keys.set(fact.key, [fact]);
  }

  const checks: AuditCheck[] = [];
  if (targets.size === 0) {
    return [
      unresolved(
        { component: null, condition: "configuration-scope", requiredFacts },
        "The manifest identifies no components.",
        ["components-unknown"],
        [],
        "unknown",
      ),
    ];
  }
  for (const { component, operations } of targets.values()) {
    const componentTarget = {
      component: component.id,
      condition: "configuration-scope",
      requiredFacts,
    };
    const excluded = configExclusions.has(component.id);
    if (operations.size === 0) {
      checks.push(
        excluded
          ? excludedCheck(componentTarget)
          : noOperations(componentTarget, component),
      );
      continue;
    }
    for (const [operation, keys] of operations) {
      if (keys.size === 0) {
        const target = {
          ...componentTarget,
          condition: `configuration_${operation}`,
        };
        checks.push(
          excluded
            ? excludedCheck(target)
            : unresolved(
                target,
                "No configuration records cover this operation.",
                requireObserved
                  ? ["configuration-absent", "observed-configuration-absent"]
                  : ["configuration-absent"],
                [],
                "unknown",
              ),
        );
        continue;
      }
      for (const [key, facts] of keys) {
        const target = {
          ...componentTarget,
          condition: `configuration_${operation}_${key}`,
        };
        checks.push(
          excluded
            ? excludedCheck(target)
            : compareConfiguration(target, facts, requireObserved),
        );
      }
    }
  }
  return checks;
}

function excludedCheck(target: Target): AuditCheck {
  return {
    ...target,
    disposition: "excluded",
    applicability: "not-assessed",
    status: "not-evaluated",
    confidence: {
      level: "low",
      reason: "The rule configuration excludes this component.",
    },
    missingReasons: [],
    evidence: [],
  };
}

function noOperations(target: Target, component: AuditComponent): AuditCheck {
  if (component.coverage !== "complete") {
    return unresolved(
      target,
      "The manifest does not establish the component's operations.",
      ["operations-unknown"],
      [],
      "unknown",
    );
  }
  return {
    ...target,
    disposition: "not-applicable",
    applicability: "not-applicable",
    status: "not-applicable",
    confidence: {
      level: "high",
      reason: "The complete component declaration identifies no operations.",
    },
    missingReasons: [],
    evidence: [],
  };
}

function roster({
  input: { environment, inventory, configuration },
  at,
}: AuditContext): { checks: AuditCheck[]; inventory?: AuditInventoryFacts } {
  const target: Target = {
    component: null,
    condition: "omitted-roster-accounts",
    requiredFacts: ["roster-omitted-count"],
  };
  if (!inventory) {
    return {
      checks: [
        unresolved(target, "No inventory was supplied.", ["inventory-absent"]),
      ],
    };
  }
  if (inventory.rp !== environment.rp) {
    return {
      checks: [
        unresolved(target, "The inventory names a different RP.", [
          "inventory-rp-mismatch",
        ]),
      ],
    };
  }
  if (policyInstant(inventory.asOf) !== at) {
    return {
      checks: [
        unresolved(target, "The inventory names a different snapshot.", [
          "inventory-snapshot-mismatch",
        ]),
      ],
    };
  }
  const { asOf, rp, included, declared, omitted, coverage } = inventory;
  const setting = configuration?.rules.find(
    (rule) => rule.id === "DATA-ROSTER",
  );
  const maxOmitted = setting?.maxOmittedAccounts ?? 0;
  const check =
    omitted === null
      ? unresolved(target, "The inventory does not report an omitted count.", [
          "roster-omitted-count-unknown",
        ])
      : omitted > maxOmitted
        ? evaluated(
            target,
            "confirmed-finding",
            "high",
            "The reported omitted count exceeds the configured maximum.",
          )
        : evaluated(
            target,
            "pass",
            "high",
            "The reported omitted count meets the configured maximum.",
          );
  return {
    checks: [check],
    inventory: { asOf, rp, included, declared, omitted, coverage },
  };
}

export const auditCatalog: Readonly<Record<AuditRuleId, CompiledRule>> = {
  "DATA-ARTIFACTS": {
    revision: "1",
    severity: "low",
    ownerRole: "Evidence owner",
    remediation:
      "Supply a current policy revision and capability evidence for this scope.",
    retest:
      "Run the audit with both artifacts and check their scope and dates.",
    limitation:
      "Artifact presence does not establish support, policy compliance, or readiness.",
    evaluate: (context) => ({ checks: [artifacts(context)] }),
  },
  "DATA-CONFIG": {
    revision: "1",
    severity: "medium",
    ownerRole: "Component owner",
    remediation:
      "Reconcile records for the same operation and configuration key.",
    retest:
      "Observe the value in the named component version and compare scoped records again.",
    limitation:
      "This check compares supplied records. It does not establish the deployed value or complete source coverage.",
    evaluate: (context) => ({ checks: configuration(context) }),
  },
  "DATA-ROSTER": {
    revision: "1",
    severity: "low",
    ownerRole: "Inventory owner",
    remediation:
      "Account for omitted roster members or provide a known roster count.",
    retest:
      "Regenerate the scoped inventory and compare the new omitted count to the maximum.",
    limitation:
      "The result applies only to the reported roster snapshot. It does not measure account readiness.",
    evaluate: roster,
  },
};
