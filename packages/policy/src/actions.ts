import {
  contradictoryPolicyKey,
  incidentLineageMembership,
  incidentMembership,
  policyInstant,
  registrationHasProofPath,
} from "@latchmap/core/policy-history";
import {
  policyActions,
  type AssuranceRequirement,
  type CompiledPolicy,
  type HistoryAnchor,
  type PolicyAssurance,
  type PolicyBinding,
  type PolicyContext,
  type PolicyDecision,
  type PolicyKey,
  type PolicyRevision,
  type PolicySubject,
} from "@latchmap/core/policy-types";
import { isCompiledPolicy, matchesPolicyAnchor } from "./compile.ts";
import { prerequisiteIssue } from "./evidence-guards.ts";

type Match = true | false | null;

function sameSubject(left: PolicySubject, right: PolicySubject): boolean {
  return (
    left.rp === right.rp &&
    left.account === right.account &&
    left.subject === right.subject
  );
}

function assuranceIssue(
  assurance: PolicyAssurance,
  required: AssuranceRequirement,
  now: number,
  requireApproval = false,
): { verdict: "deny" | "indeterminate"; reason: string } | null {
  if (
    (required.requireUV && assurance.uv === false) ||
    (required.requirePhishingResistance &&
      assurance.phishingResistant === false) ||
    (requireApproval &&
      (assurance.approved === false || assurance.independent === false))
  )
    return { verdict: "deny", reason: "ASSURANCE_NOT_MET" };
  if (assurance.at === null)
    return { verdict: "indeterminate", reason: "MISSING_ASSURANCE" };
  const age = now - policyInstant(assurance.at);
  if (!Number.isFinite(age))
    return { verdict: "indeterminate", reason: "INVALID_PROOF_TIME" };
  if (age < 0 || age >= required.maxAgeMs)
    return { verdict: "deny", reason: "PROOF_OUTSIDE_WINDOW" };
  if (
    (required.requireUV && assurance.uv !== true) ||
    (required.requirePhishingResistance &&
      assurance.phishingResistant !== true) ||
    (requireApproval &&
      (assurance.approved !== true || assurance.independent !== true))
  )
    return { verdict: "indeterminate", reason: "MISSING_ASSURANCE" };
  return null;
}

function testedKey(key: PolicyKey | null): boolean {
  if (!key) return false;
  return (
    (key.alg === -7 &&
      key.type === "EC2" &&
      key.curve === "P-256" &&
      key.modulusBits === null &&
      key.exponent === null) ||
    (key.alg === -257 &&
      key.type === "RSA" &&
      key.modulusBits === 2048 &&
      key.exponent === 65537 &&
      key.curve === null)
  );
}

export function revisionAt(
  compiled: CompiledPolicy,
  now: number,
): PolicyRevision | undefined {
  return compiled.document.revisions.findLast(
    (revision) => policyInstant(revision.effective) <= now,
  );
}

// For one algorithm and action, each complete predicate is an alternative.
export function restrictionMatch(
  revision: PolicyRevision,
  scope: Pick<PolicyContext, "action" | "cohort">,
  alg: number,
  now: number,
  uv: PolicyAssurance["uv"],
): Match {
  let restricted = false;
  let unknown = false;
  for (const rule of revision.restrictions) {
    if (rule.alg !== alg || !rule.actions.includes(scope.action)) continue;
    restricted = true;
    if (
      (rule.from !== null && now < policyInstant(rule.from)) ||
      (rule.until !== null && now >= policyInstant(rule.until)) ||
      (rule.cohorts !== null &&
        scope.cohort !== null &&
        !rule.cohorts.includes(scope.cohort)) ||
      (rule.requireUV && uv === false)
    )
      continue;
    if (
      (rule.cohorts !== null && scope.cohort === null) ||
      (rule.requireUV && uv !== true)
    )
      unknown = true;
    else return true;
  }
  return !restricted || (unknown ? null : false);
}

/** Evaluate attested facts. For execution, supply the current anchor from a trusted source. */
export function decidePolicy(
  compiled: CompiledPolicy,
  ctx: PolicyContext,
  currentAnchor?: HistoryAnchor | null,
): PolicyDecision {
  if (!isCompiledPolicy(compiled))
    return { verdict: "deny", reason: "UNCOMPILED_POLICY", binding: null };
  const { document } = compiled;
  if (document.rp !== ctx.rp)
    return { verdict: "deny", reason: "RP_MISMATCH", binding: null };
  const executed = ctx.mode === "execute";
  if (
    (!executed && ctx.mode !== "model") ||
    !policyActions.includes(ctx.action)
  )
    return { verdict: "deny", reason: "INVALID_REQUEST", binding: null };
  const now = policyInstant(ctx.at);
  const revision = Number.isFinite(now) ? revisionAt(compiled, now) : undefined;
  if (!revision)
    return {
      verdict: executed ? "deny" : "indeterminate",
      reason: Number.isFinite(now) ? "NO_EFFECTIVE_REVISION" : "INVALID_TIME",
      binding: null,
    };
  const nextIncident = document.incidents.find(
    (entry) => policyInstant(entry.effective) > now,
  );
  const binding: PolicyBinding = {
    rp: ctx.rp,
    account: ctx.account,
    subject: ctx.subject,
    revision: revision.id,
    policyDigest: compiled.policyDigest,
    historyHead: nextIncident ? nextIncident.priorDigest : compiled.head,
  };
  const deny = (reason: string): PolicyDecision => ({
    verdict: "deny",
    reason,
    binding,
  });
  const gap = (reason: string): PolicyDecision => ({
    verdict: executed ? "deny" : "indeterminate",
    reason,
    binding,
  });
  if (compiled.branch === "alternate-history") {
    if (executed) return deny("ALTERNATE_HISTORY");
    if (
      !compiled.fork ||
      now < policyInstant(compiled.fork.at) ||
      (currentAnchor != null && !matchesPolicyAnchor(compiled, currentAnchor))
    )
      return gap("HISTORY_NOT_VERIFIED");
  } else if (
    (executed || currentAnchor != null) &&
    !matchesPolicyAnchor(compiled, currentAnchor)
  ) {
    return gap("HISTORY_NOT_VERIFIED");
  }
  if (!ctx.account || !ctx.subject) return gap("MISSING_SUBJECT_SCOPE");
  if (ctx.use?.kind === "resumed") {
    const prior = ctx.use.binding;
    if (!prior) return gap("MISSING_BINDING");
    if (
      !sameSubject(binding, prior) ||
      binding.revision !== prior.revision ||
      binding.policyDigest !== prior.policyDigest ||
      binding.historyHead !== prior.historyHead
    )
      return deny("STALE_BINDING");
  } else if (ctx.use?.kind !== "fresh" || ctx.action === "sensitive-session") {
    return gap("MISSING_BINDING");
  }

  const { action, key, lifecycle, assurance, authority } = ctx;
  if (ctx.registrationOptions && action !== "register")
    return deny("INVALID_REGISTRATION_OPTIONS");
  if (ctx.proofOptions && action !== "proof")
    return deny("INVALID_PROOF_OPTIONS");
  const options = ctx.registrationOptions ?? ctx.proofOptions;
  const alg = key?.alg ?? null;
  const noncredential = ctx.method === "noncredential";
  if (
    ctx.method !== undefined &&
    (!noncredential ||
      executed ||
      key !== null ||
      (action !== "authenticate" && action !== "recover"))
  )
    return deny("INVALID_NONCREDENTIAL_METHOD");
  if (alg !== null && revision.distrust.includes(alg))
    return deny("DISTRUSTED_KEY");
  if (!sameSubject(ctx, assurance)) return deny("ASSURANCE_SCOPE_MISMATCH");
  if (!sameSubject(ctx, authority)) return deny("LINEAGE_SCOPE_MISMATCH");
  let contradictoryLineage = false;
  for (const link of authority.links) {
    if (link.rp !== ctx.rp || link.account !== ctx.account || !link.subject)
      return deny("LINEAGE_SCOPE_MISMATCH");
    contradictoryLineage ||= contradictoryPolicyKey(link.key);
  }
  const incidentActive = binding.historyHead !== null;
  let incidentGap = false;
  for (const incident of document.incidents) {
    if (incident === nextIncident) break;
    if (!noncredential) {
      const direct = incidentMembership(incident.selector, key);
      if (direct === true) return deny("DISTRUSTED_KEY");
      if (direct === null) incidentGap = true;
    }
    const suspect = incidentLineageMembership(incident, authority, now);
    if (suspect === true) return deny("SUSPECT_AUTHORITY");
    if (suspect === null) incidentGap = true;
  }
  if (contradictoryPolicyKey(key)) return deny("CONTRADICTORY_KEY");
  // An independent known denial still rules out a modeled access path.
  const modelingAccess =
    !executed && (action === "authenticate" || action === "recover");
  let accessGap: string | undefined;
  if (contradictoryLineage) accessGap = "CONTRADICTORY_LINEAGE_KEY";
  else if (incidentGap) accessGap = "INCIDENT_EVIDENCE_MISSING";
  else if (
    compiled.continuity !== "verified" &&
    (incidentActive || compiled.continuity === "mismatch")
  )
    accessGap = "HISTORY_NOT_VERIFIED";
  else if (lifecycle === "unknown") accessGap = "UNKNOWN_LIFECYCLE";
  if (accessGap && !modelingAccess) return gap(accessGap);
  if (
    lifecycle !== "unknown" &&
    (action === "register"
      ? lifecycle !== "new"
      : lifecycle !== "active" &&
        !(action === "proof" && lifecycle === "pendingProof"))
  )
    return deny("ROW_UNAVAILABLE");
  if (
    revision.mode !== "ordinary" &&
    (action === "register" || action === "enroll-authority")
  )
    return deny("ENROLLMENT_FROZEN");
  if (
    revision.eligibleCohorts !== null &&
    (action === "register" ||
      action === "enroll-authority" ||
      action === "retire")
  ) {
    if (ctx.cohort === null) return gap("MISSING_COHORT");
    if (!revision.eligibleCohorts.includes(ctx.cohort))
      return deny("INELIGIBLE_COHORT");
  }
  if (alg === null) {
    if (!noncredential) {
      if (!modelingAccess) return gap("MISSING_ALGORITHM");
      accessGap ??= "MISSING_ALGORITHM";
    }
  } else {
    if (action === "register") {
      if (
        !document.targets.includes(alg) ||
        !revision.register.includes(alg) ||
        revision.deprecatedForRegistration.includes(alg)
      )
        return deny("REGISTRATION_NOT_PERMITTED");
    } else if (action === "retire") {
      if (
        revision.retirement !== "after-proof" ||
        !document.sources.includes(alg)
      )
        return deny("RETIREMENT_NOT_PERMITTED");
    } else if (!revision.authenticate.includes(alg)) {
      return deny("AUTHENTICATION_NOT_PERMITTED");
    }
    const permitted = restrictionMatch(
      revision,
      ctx,
      alg,
      now,
      options ? options.uvRequired : assurance.uv,
    );
    if (permitted === false) return deny("RESTRICTION_NOT_MET");
    if (permitted === null) {
      if (!modelingAccess) return gap("MISSING_RESTRICTION_FACT");
      accessGap ??= "MISSING_RESTRICTION_FACT";
    }
  }
  const profile = document.profiles.find((item) => item.id === ctx.profile);
  if (!profile) return gap(accessGap ?? "UNKNOWN_PROFILE");
  const required = profile.requirements[action];
  if (options) {
    if (required.requireUV && options.uvRequired !== true) {
      if (action === "register")
        return options.uvRequired === null
          ? gap("MISSING_REGISTRATION_OPTION")
          : deny("REGISTRATION_OPTIONS_REQUIRE_UV");
      return options.uvRequired === null
        ? gap("MISSING_PROOF_OPTION")
        : deny("PROOF_OPTIONS_REQUIRE_UV");
    }
  } else {
    const issue = assuranceIssue(
      assurance,
      required,
      now,
      noncredential || action === "recover",
    );
    if (issue?.verdict === "deny") return deny(issue.reason);
    if (accessGap) return gap(accessGap);
    if (issue) return gap(issue.reason);
  }
  if (executed && (ctx.verifier !== "simplewebauthn-14.1.0" || !testedKey(key)))
    return deny("UNTESTED_VERIFIER_PATH");
  if (action === "register" || action === "retire") {
    const prerequisite = prerequisiteIssue(ctx, (nested) =>
      decidePolicy(compiled, nested, currentAnchor),
    );
    if (prerequisite)
      return prerequisite.verdict === "deny"
        ? deny(prerequisite.reason)
        : gap(prerequisite.reason);
    if (ctx.authorizer) {
      const authorizerIssue = assuranceIssue(
        ctx.authorizer.assurance,
        required,
        now,
      );
      if (authorizerIssue) {
        const reason = `AUTHORIZER_${authorizerIssue.reason}`;
        return authorizerIssue.verdict === "deny" ? deny(reason) : gap(reason);
      }
    }
    if (action === "register") {
      const later = registrationHasProofPath(document, ctx, now);
      if (later === null) return gap("REGISTRATION_PROOF_PATH_UNKNOWN");
      if (!later) return deny("NO_LATER_PROOF_PATH");
    }
  }
  let reason = "MODELED_POLICY_ONLY";
  if (executed) {
    if (ctx.registrationOptions) reason = "REGISTRATION_OPTIONS_PERMITTED";
    else if (ctx.proofOptions) reason = "PROOF_OPTIONS_PERMITTED";
    else reason = "EXECUTION_PERMITTED";
  } else if (compiled.branch === "alternate-history")
    reason = "MODELED_ALTERNATE_HISTORY";
  else if (compiled.continuity === "unverified")
    reason = "MODELED_UNVERIFIED_HISTORY";
  return { verdict: "allow", reason, binding };
}

/** Offer only allowed candidates, in policy order. Never infer authentication permission from this list. */
export function registrationPreferences(
  compiled: CompiledPolicy,
  ctx: Omit<PolicyContext, "action" | "key">,
  candidates: readonly PolicyKey[],
  currentAnchor?: HistoryAnchor | null,
): readonly number[] {
  if (!isCompiledPolicy(compiled) || compiled.document.rp !== ctx.rp) return [];
  const revision = revisionAt(compiled, policyInstant(ctx.at));
  if (!revision || revision.mode !== "ordinary") return [];
  return revision.register.filter((alg) =>
    candidates.some(
      (key) =>
        key.alg === alg &&
        decidePolicy(
          compiled,
          { ...ctx, action: "register", key },
          currentAnchor,
        ).verdict === "allow",
    ),
  );
}
