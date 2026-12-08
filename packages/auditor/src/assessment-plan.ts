import {
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  PolicyIncident,
  PolicyRevision,
  Restriction,
} from "@latchmap/core/policy-types";
import { revisionAt } from "@latchmap/policy/actions";
import { isCompiledPolicy } from "@latchmap/policy/compile";
import type { AssessmentInventory } from "./inventory-input.ts";
import type { AssessmentContext, RefusalChange } from "./path-status.ts";
import type { AssessmentResult, Status } from "./public-result.ts";

export interface AssessmentInput {
  readonly inventory: AssessmentInventory;
  readonly policy: CompiledPolicy;
  readonly retirement?:
    | { readonly kind: "planned"; readonly refused?: readonly number[] }
    | {
        readonly kind: "emergency";
        readonly policy: CompiledPolicy;
        readonly refused?: readonly number[];
      };
  /** Baseline facts for the same RP, alias namespace, and algorithm roles. */
  readonly campaign?: {
    readonly asOf: string;
    readonly aliasNamespace: string;
    readonly sources: readonly number[];
    readonly targets: readonly number[];
    readonly accounts: readonly {
      readonly rp: string;
      readonly account: string;
      readonly sourceBearing: Status;
      readonly target: Status;
    }[];
  };
}

export type AssessmentFacts = Omit<AssessmentInput, "inventory"> & {
  readonly inventory: Pick<
    AssessmentInventory,
    "snapshot" | "observedAccounts" | "declaredUniverse" | "unobservedAccounts"
  >;
};

export type AssessmentErrorCode =
  | "ASSESSMENT_SCOPE_MISMATCH"
  | "UNCOMPILED_POLICY"
  | "AMBIGUOUS_RETIREMENT_SET"
  | "INVALID_RETIREMENT_SET"
  | "INCOMPATIBLE_PLANNED_POLICY"
  | "INCOMPATIBLE_EMERGENCY_POLICY"
  | "INVALID_CAMPAIGN_BASELINE"
  | "INVALID_EXPLANATION_LIMIT";

export class AssessmentError extends Error {
  readonly code: AssessmentErrorCode;

  constructor(code: AssessmentErrorCode) {
    super(code);
    this.name = "AssessmentError";
    this.code = code;
  }
}

export interface AssessmentPlan {
  readonly rp: string;
  readonly current: AssessmentContext;
  readonly retireNow: AssessmentContext;
  readonly cutoff: AssessmentResult["cutoff"];
  readonly sources: ReadonlySet<number>;
  readonly change: RefusalChange;
}

const noneRefused: ReadonlySet<number> = new Set();
const noIncidents: readonly PolicyIncident[] = [];
const readActions = ["authenticate", "recover"] as const;

function sameSet<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length && left.every((value) => right.includes(value))
  );
}

export function campaignAlgorithmsMatch(
  policy: CompiledPolicy,
  baseline: NonNullable<AssessmentInput["campaign"]>,
): boolean {
  return (
    sameSet(policy.document.sources, baseline.sources) &&
    sameSet(policy.document.targets, baseline.targets)
  );
}

function sameAssurance(
  baseline: CompiledPolicy,
  preview: CompiledPolicy,
): boolean {
  const left = baseline.document.profiles;
  const right = preview.document.profiles;
  return (
    left.length === right.length &&
    left.every((profile) => {
      const match = right.find(({ id }) => id === profile.id);
      return (
        match &&
        readActions.every((action) => {
          const a = profile.requirements[action];
          const b = match.requirements[action];
          return (
            a.requireUV === b.requireUV &&
            a.requirePhishingResistance === b.requirePhishingResistance &&
            a.maxAgeMs === b.maxAgeMs
          );
        })
      );
    })
  );
}

function inRestrictionWindow(rule: Restriction, at: number): boolean {
  return (
    (rule.from === null || policyInstant(rule.from) <= at) &&
    (rule.until === null || at < policyInstant(rule.until))
  );
}

function sameReadRules(
  baseline: PolicyRevision,
  preview: PolicyRevision,
  relevant: (alg: number) => boolean,
  times?: { now: number; cutoff: number },
): boolean {
  const applicable = (rule: Restriction) =>
    relevant(rule.alg) &&
    readActions.some((action) => rule.actions.includes(action));
  const left = baseline.restrictions.filter(applicable);
  const right = preview.restrictions.filter(applicable);
  return (
    left.length === right.length &&
    left.every((a) =>
      right.some(
        (b) =>
          a.alg === b.alg &&
          a.from === b.from &&
          a.until === b.until &&
          (times === undefined ||
            inRestrictionWindow(a, times.now) ===
              inRestrictionWindow(b, times.cutoff)) &&
          a.requireUV === b.requireUV &&
          readActions.every(
            (action) =>
              a.actions.includes(action) === b.actions.includes(action),
          ) &&
          (a.cohorts === null || b.cohorts === null
            ? a.cohorts === b.cohorts
            : sameSet(a.cohorts, b.cohorts)),
      ),
    )
  );
}

function accepts(revision: PolicyRevision, alg: number): boolean {
  return (
    revision.authenticate.includes(alg) && !revision.distrust.includes(alg)
  );
}

function sameReadAlgorithms(
  baseline: PolicyRevision,
  preview: PolicyRevision,
  refused: ReadonlySet<number>,
): boolean {
  return (
    !preview.authenticate.some(
      (alg) => accepts(preview, alg) && !accepts(baseline, alg),
    ) &&
    !baseline.authenticate.some(
      (alg) =>
        accepts(baseline, alg) && !accepts(preview, alg) && !refused.has(alg),
    )
  );
}

function inferRefusals(
  sources: readonly number[],
  current: PolicyRevision | undefined,
  proposed: PolicyRevision | undefined,
): readonly number[] {
  if (!current || !proposed) return [];
  return sources.filter(
    (alg) => accepts(current, alg) && !accepts(proposed, alg),
  );
}

function emergencyBoundary(
  baseline: CompiledPolicy,
  preview: CompiledPolicy,
  now: number,
): { at: string; firstNewIncident: number } {
  const current = baseline.document.incidents;
  const known = current.findIndex(
    (incident) => policyInstant(incident.effective) > now,
  );
  const count = known < 0 ? current.length : known;
  const head = known < 0 ? baseline.head : current[known]?.priorDigest;
  const added = preview.document.incidents[count];
  if (
    !added ||
    policyInstant(added.effective) > now ||
    added.priorDigest !== head ||
    preview.document.rp !== baseline.document.rp ||
    preview.document.targets.length !== baseline.document.targets.length ||
    !preview.document.targets.every((alg) =>
      baseline.document.targets.includes(alg),
    )
  )
    throw new AssessmentError("INCOMPATIBLE_EMERGENCY_POLICY");
  return { at: added.effective, firstNewIncident: count };
}

export function prepareAssessment(
  policy: CompiledPolicy,
  {
    asOf,
    scope,
  }: Pick<AssessmentFacts["inventory"]["snapshot"], "asOf" | "scope">,
  retirement?: AssessmentInput["retirement"],
): AssessmentPlan {
  if (!isCompiledPolicy(policy)) throw new AssessmentError("UNCOMPILED_POLICY");
  const { rp, sources, revisions } = policy.document;
  if (!scope.includes(rp))
    throw new AssessmentError("ASSESSMENT_SCOPE_MISMATCH");
  const now = policyInstant(asOf);
  const revision = revisionAt(policy, now);
  const incidentsAt = (compiled: CompiledPolicy) =>
    compiled.document.incidents.filter(
      (incident) => policyInstant(incident.effective) <= now,
    );
  const current: AssessmentContext = {
    policy,
    revision,
    asOf,
    refused: noneRefused,
    now,
    incidents: incidentsAt(policy),
  };
  const kind = retirement?.kind ?? "planned";
  const next = revisions.find((entry) => policyInstant(entry.effective) > now);
  const preview = retirement?.kind === "emergency" ? retirement.policy : policy;
  if (!isCompiledPolicy(preview))
    throw new AssessmentError("UNCOMPILED_POLICY");
  const previewRevision =
    preview === policy ? revision : revisionAt(preview, now);
  const sourceSet = new Set(sources);
  const refusal =
    retirement?.refused ??
    inferRefusals(
      sources,
      revision,
      kind === "emergency" ? previewRevision : next,
    );
  if (!refusal.length) throw new AssessmentError("AMBIGUOUS_RETIREMENT_SET");
  const refused = new Set(refusal);
  if (
    refused.size !== refusal.length ||
    refusal.some((alg) => !sourceSet.has(alg))
  )
    throw new AssessmentError("INVALID_RETIREMENT_SET");
  let at: string | null = null;
  let previewIncidents = current.incidents;
  let newIncidents = noIncidents;
  if (kind === "emergency") {
    const boundary = emergencyBoundary(policy, preview, now);
    at = boundary.at;
    previewIncidents = incidentsAt(preview);
    newIncidents = previewIncidents.slice(boundary.firstNewIncident);
    if (
      !revision ||
      !previewRevision ||
      !sameAssurance(policy, preview) ||
      !sameReadRules(revision, previewRevision, (alg) => !refused.has(alg)) ||
      !sameReadAlgorithms(revision, previewRevision, refused)
    )
      throw new AssessmentError("INCOMPATIBLE_EMERGENCY_POLICY");
  } else if (
    next &&
    revision &&
    refusal.every((alg) => accepts(revision, alg) && !accepts(next, alg))
  ) {
    const cutoff = policyInstant(next.effective);
    // Keep the evidence clock fixed, but check policy changes through the cutoff.
    const isolated =
      sameReadAlgorithms(revision, next, refused) &&
      !policy.document.incidents.some((incident) => {
        const effective = policyInstant(incident.effective);
        return now < effective && effective <= cutoff;
      }) &&
      sameReadRules(
        revision,
        next,
        (alg) => !refused.has(alg) && accepts(revision, alg),
        { now, cutoff },
      );
    if (isolated) at = next.effective;
    else if (retirement?.refused === undefined)
      throw new AssessmentError("INCOMPATIBLE_PLANNED_POLICY");
  }
  // Reapplying a known global denial cannot change an access path.
  const effectiveRefusal = new Set(
    refusal.filter(
      (alg) =>
        (!revision || accepts(revision, alg)) &&
        !current.incidents.some(
          (incident) =>
            incidentMembership(incident.selector, {
              alg,
              type: null,
              curve: null,
              modulusBits: null,
              exponent: null,
            }) === true,
        ),
    ),
  );
  return {
    rp,
    current,
    retireNow: {
      policy: preview,
      revision: previewRevision,
      asOf,
      refused: effectiveRefusal,
      now,
      incidents: previewIncidents,
    },
    cutoff: { kind, at, refused: [...refused].sort((a, b) => a - b) },
    sources: sourceSet,
    change: { refused: effectiveRefusal, incidents: newIncidents },
  };
}
