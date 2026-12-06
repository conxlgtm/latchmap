import type {
  AuditCompatibilityTarget,
  AuditRuleId,
} from "@latchmap/core/audit-input";
import {
  resolveCapability,
  type CapabilityEntry,
  type Operation,
} from "@latchmap/core/capabilities";
import {
  evaluated,
  notApplicable,
  unresolved,
  type AuditCheck,
  type AuditContext,
  type CompiledRule,
  type Target,
} from "./audit-check.ts";
import type { AuditEvidence } from "./public-result.ts";

const verification = ["verify-registration", "verify-assertion"] as const;
const isVerification = (operation: Operation) =>
  operation === "verify-registration" || operation === "verify-assertion";
const scopeFacts = ["capability-target", "capability-evidence"] as const;
const verifierFacts = ["capability-target", "verified-capability"] as const;

function bucket({
  alg,
  lane,
  operation,
}: Pick<CapabilityEntry, "alg" | "lane" | "operation">) {
  return `${operation}:${lane}:${alg}`;
}

function resolveTarget(
  target: AuditCompatibilityTarget,
  entries: readonly CapabilityEntry[],
  asOf: string,
  isVerifier: boolean,
): AuditCheck {
  const { request } = target;
  const required = isVerifier ? "observed" : request.required;
  const check = {
    component: target.component,
    condition: `target-${target.id}`,
    requiredFacts: isVerifier ? verifierFacts : scopeFacts,
  };
  const evidence: AuditEvidence[] = [
    {
      kind: "capability-target",
      id: target.id,
      operation: request.operation,
      alg: request.alg,
      lane: request.lane,
      required,
      maxAgeMs: request.maxAgeMs,
    },
  ];
  const result = resolveCapability(entries, { ...request, asOf, required });
  const byId = new Map(entries.map((row) => [row.id, row]));
  for (const { id, code, localCode } of result.reasons) {
    if (localCode !== undefined && code !== "DOCUMENTED_ONLY") continue;
    const row = byId.get(id);
    if (!row) continue;
    evidence.push({
      kind: "capability",
      id,
      at: row.at,
      source: row.source,
      evidenceClass: row.class,
      qualification: code,
    });
  }
  switch (result.state) {
    case "supported":
      return evaluated(
        check,
        "pass",
        result.basis === "observed" ? "high" : "low",
        result.basis === "observed"
          ? "A current observation supports this exact capability target."
          : "Documentation supports this exact target; it is not an observed result.",
        evidence,
      );
    case "unsupported":
      return evaluated(
        check,
        result.basis === "observed" ? "confirmed-finding" : "potential-finding",
        result.basis === "observed" ? "high" : "low",
        result.basis === "observed"
          ? "A definitive negative observation covers this exact target."
          : "Documentation reports this target unsupported; it was not observed.",
        evidence,
      );
    case "conflict":
      return evaluated(
        check,
        result.basis === "observed" ? "confirmed-finding" : "potential-finding",
        result.basis === "observed" ? "high" : "medium",
        "Qualifying records for the exact target disagree. They do not establish support.",
        evidence,
        ["capability-qualification-unknown"],
      );
    case "unknown":
      return unresolved(
        check,
        evidence.length === 1
          ? "No capability record matches the requested scope and key parameters."
          : "The matching records do not meet the target's evidence requirement.",
        [
          evidence.length === 1
            ? "capability-exact-evidence-absent"
            : "capability-qualification-unknown",
        ],
        evidence,
      );
  }
}

function checks(
  { input: { environment, capabilities } }: AuditContext,
  isVerifier: boolean,
): AuditCheck[] {
  const { id, asOf, components, compatibility } = environment;
  const requiredFacts = isVerifier ? verifierFacts : scopeFacts;
  if (components.length === 0)
    return [
      unresolved(
        { component: null, condition: "scope", requiredFacts },
        "The manifest names no components.",
        ["components-unknown"],
        [],
        "unknown",
      ),
    ];
  const groups = new Map<string, CapabilityEntry[]>();
  for (const entry of capabilities ?? []) {
    if (
      entry.scope.environment !== id ||
      isVerification(entry.operation) !== isVerifier
    )
      continue;
    const key = bucket(entry);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const targets = new Map<string, AuditCompatibilityTarget[]>();
  for (const target of compatibility ?? []) {
    if (isVerification(target.request.operation) !== isVerifier) continue;
    const group = targets.get(target.component);
    if (group) group.push(target);
    else targets.set(target.component, [target]);
  }
  const outcomes: AuditCheck[] = [];
  for (const component of components) {
    const scope: Omit<Target, "condition"> = {
      component: component.id,
      requiredFacts,
    };
    const required = new Set<Operation>();
    for (const operation of component.operations) {
      if (operation === "registration")
        required.add(isVerifier ? verification[0] : "create");
      if (operation === "authentication")
        required.add(isVerifier ? verification[1] : "assert");
      if (operation === "retirement" && !isVerifier) required.add("coexist");
    }
    const selected = targets.get(component.id);
    if (selected === undefined && required.size === 0) {
      const target = { ...scope, condition: "scope" };
      outcomes.push(
        component.coverage === "complete"
          ? notApplicable(
              target,
              "No applicable operations are declared for this component.",
            )
          : unresolved(
              target,
              "The component's applicable operations are unknown.",
              ["operations-unknown"],
              [],
              "unknown",
            ),
      );
      continue;
    }
    for (const target of selected ?? []) {
      required.delete(target.request.operation);
      outcomes.push(
        resolveTarget(
          target,
          groups.get(bucket(target.request)) ?? [],
          asOf,
          isVerifier,
        ),
      );
    }
    for (const operation of required) {
      outcomes.push(
        unresolved(
          { ...scope, condition: `missing-${operation}` },
          "Declare the exact target for this operation, then supply scoped evidence.",
          ["capability-target-absent"],
        ),
      );
    }
  }
  return outcomes;
}

export const capabilityAuditRules = {
  VER: {
    revision: "1",
    severity: "high",
    ownerRole: "Verifier owner",
    remediation:
      "Supply a current registration or assertion verification result for the exact key, verifier and build.",
    retest:
      "Verify the scoped operation with that key and build. Record a definitive result and its observation time.",
    limitation:
      "A result covers only the requested operation and evidence lane. It does not prove registration, sign-in or production readiness.",
    evaluate: (context) => ({ checks: checks(context, true) }),
  },
  CAP: {
    revision: "1",
    severity: "medium",
    ownerRole: "Compatibility owner",
    remediation:
      "Supply current evidence for the requested client, device and verifier combination. Name both paths for a paired operation.",
    retest:
      "Repeat the exact operation at the required evidence level. For coexistence or sync, retest both paths.",
    limitation:
      "Other devices, builds, and operations are not inferred from the supplied result. A model or assumption is not an observation.",
    evaluate: (context) => ({ checks: checks(context, false) }),
  },
} satisfies Record<Extract<AuditRuleId, "VER" | "CAP">, CompiledRule>;
