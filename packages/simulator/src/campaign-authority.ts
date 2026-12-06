import type { ScenarioDocument } from "@latchmap/adapters/contracts";
import {
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type { CompiledPolicy, PolicyKey } from "@latchmap/core/policy-types";
import type { ReplacementCredential } from "@latchmap/core/replacement-types";
import { revisionAt } from "@latchmap/policy/actions";

type EnrollmentAuthority = "disabled" | "source" | "independent-authority";
export interface Campaign {
  readonly id: string | null;
  authorityAt(atMs: number): EnrollmentAuthority;
  matchesAffectedSource?(key: PolicyKey | null): boolean;
}

export function prepareCampaign(
  strategy: ScenarioDocument["strategy"],
  policy: CompiledPolicy,
): Campaign {
  switch (strategy.kind) {
    case "no-change":
      return { id: null, authorityAt: () => "disabled" as const };
    case "opportunistic":
    case "phased":
      return { id: strategy.campaign, authorityAt: () => "source" as const };
    case "deadline-driven": {
      const cutoff = policyInstant(strategy.cutoff);
      const revision = revisionAt(policy, cutoff);
      if (
        !revision ||
        policyInstant(revision.effective) !== cutoff ||
        policy.document.sources.some((alg) =>
          revision.authenticate.includes(alg),
        )
      )
        throw new TypeError("SIMULATION_DEADLINE_NOT_ENFORCED");
      return {
        id: strategy.campaign,
        authorityAt: (atMs: number) =>
          atMs < cutoff ? "source" : strategy.lateEnrollment,
      };
    }
    case "emergency": {
      const incidentAt = policyInstant(strategy.incidentAt);
      const incident = policy.document.incidents.find(
        (entry) => policyInstant(entry.effective) === incidentAt,
      );
      if (!incident) throw new TypeError("SIMULATION_INCIDENT_NOT_ENFORCED");
      const { selector } = incident;
      const matches = (alg: number) =>
        selector.kind === "algorithm"
          ? selector.alg === alg
          : selector.algorithms.includes(alg) ||
            selector.unresolvedAlgorithms.includes(alg);
      if (!policy.document.sources.some(matches))
        throw new TypeError("SIMULATION_INCIDENT_NOT_ENFORCED");
      return {
        id: strategy.campaign,
        authorityAt: (atMs: number) =>
          atMs < incidentAt ? "disabled" : strategy.replacement,
        matchesAffectedSource: (key) =>
          incidentMembership(selector, key) === true,
      };
    }
  }
}

export function independentAuthority(
  row: ReplacementCredential,
  source: string,
): boolean {
  return (
    row.subject !== source &&
    row.authority.complete &&
    row.authority.links.length === 0
  );
}
