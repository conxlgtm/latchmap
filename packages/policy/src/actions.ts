import { policyInstant } from "@latchmap/core/policy-history";
import {
  policyActions,
  type CompiledPolicy,
  type KeySelector,
  type PolicyContext,
  type PolicyDecision,
  type PolicyKey,
  type PolicyRevision,
} from "@latchmap/core/policy-types";
import { isCompiledPolicy } from "./compile.ts";

type Match = true | false | null;

function matches(selector: KeySelector, key: PolicyKey | null): Match {
  if (selector.kind === "algorithm")
    return key?.alg == null ? null : key.alg === selector.alg;
  // A registry alias cannot establish, or rule out, membership in a family.
  if (key?.type == null) return null;
  if (key.type !== selector.keyType) return false;
  if (selector.curve === null) return true;
  return key.curve === null ? null : selector.curve === key.curve;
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

function revisionAt(compiled: CompiledPolicy, now: number) {
  return compiled.document.revisions.findLast(
    (revision) => policyInstant(revision.effective) <= now,
  );
}

// For one algorithm and action, each complete predicate is an alternative.
function restrictionMatch(
  revision: PolicyRevision,
  ctx: PolicyContext,
  alg: number,
  now: number,
): Match {
  let restricted = false;
  let unknown = false;
  for (const rule of revision.restrictions) {
    if (rule.alg !== alg || !rule.actions.includes(ctx.action)) continue;
    restricted = true;
    if (
      (rule.from !== null && now < policyInstant(rule.from)) ||
      (rule.until !== null && now >= policyInstant(rule.until)) ||
      (rule.cohorts !== null &&
        ctx.cohort !== null &&
        !rule.cohorts.includes(ctx.cohort)) ||
      (rule.requireUV && ctx.assurance.uv === false)
    )
      continue;
    if (
      (rule.cohorts !== null && ctx.cohort === null) ||
      (rule.requireUV && ctx.assurance.uv !== true)
    )
      unknown = true;
    else return true;
  }
  return !restricted || (unknown ? null : false);
}

/** Evaluate already attested facts at the requested instant. This does not verify a credential. */
export function decidePolicy(
  compiled: CompiledPolicy,
  ctx: PolicyContext,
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
  const binding = {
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
  if (executed && compiled.branch !== "prospective")
    return deny("ALTERNATE_HISTORY");
  if (
    ctx.binding !== null &&
    (binding.revision !== ctx.binding.revision ||
      binding.policyDigest !== ctx.binding.policyDigest ||
      binding.historyHead !== ctx.binding.historyHead)
  )
    return deny("STALE_BINDING");

  const { action, key, lifecycle, assurance, authority } = ctx;
  const alg = key?.alg ?? null;
  const externalRecovery = ctx.recoveryMethod === "noncredential";
  if (externalRecovery && (action !== "recover" || key !== null || executed))
    return deny("INVALID_RECOVERY_METHOD");
  if (alg !== null && revision.distrust.includes(alg))
    return deny("DISTRUSTED_KEY");
  const incidentActive = binding.historyHead !== null;
  let incidentGap = false;
  for (const incident of document.incidents) {
    if (incident === nextIncident) break;
    if (!externalRecovery) {
      const direct = matches(incident.selector, key);
      if (direct === true) return deny("DISTRUSTED_KEY");
      if (direct === null) incidentGap = true;
    }
    if (!authority.complete) incidentGap = true;
    const start =
      incident.suspectedSince === null
        ? null
        : policyInstant(incident.suspectedSince);
    for (const link of authority.links) {
      const member = matches(incident.selector, link.key);
      if (member === false) continue;
      const at = link.at === null ? NaN : policyInstant(link.at);
      if (start !== null && at < start) continue;
      if (member === true && start !== null && at >= start && at <= now)
        return deny("SUSPECT_AUTHORITY");
      incidentGap = true;
    }
  }
  if (incidentGap) return gap("INCIDENT_EVIDENCE_MISSING");
  if (compiled.continuity !== "verified") {
    if (
      executed ||
      incidentActive ||
      (compiled.continuity === "mismatch" && compiled.branch === "prospective")
    )
      return gap("HISTORY_NOT_VERIFIED");
  }
  if (lifecycle === "unknown") return gap("UNKNOWN_LIFECYCLE");
  if (
    action === "register"
      ? lifecycle !== "new"
      : lifecycle !== "active" &&
        !(action === "proof" && lifecycle === "pendingProof")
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
    if (!externalRecovery) return gap("MISSING_ALGORITHM");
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
    const permitted = restrictionMatch(revision, ctx, alg, now);
    if (permitted === null) return gap("MISSING_RESTRICTION_FACT");
    if (!permitted) return deny("RESTRICTION_NOT_MET");
  }
  const profile = document.profiles.find((item) => item.id === ctx.profile);
  if (!profile) return gap("UNKNOWN_PROFILE");
  const required = profile.requirements[action];
  const needsApproval = action === "recover";
  const needsIndependence =
    needsApproval &&
    (profile.requireIndependentRecovery || incidentActive || externalRecovery);
  if (
    (required.requireUV && assurance.uv === false) ||
    (required.requirePhishingResistance &&
      assurance.phishingResistant === false) ||
    (needsApproval && assurance.approved === false) ||
    (needsIndependence && assurance.independent === false)
  )
    return deny("ASSURANCE_NOT_MET");
  if (
    (required.requireUV && assurance.uv !== true) ||
    (required.requirePhishingResistance &&
      assurance.phishingResistant !== true) ||
    (needsApproval && assurance.approved !== true) ||
    (needsIndependence && assurance.independent !== true) ||
    assurance.at === null
  )
    return gap("MISSING_ASSURANCE");
  const age = now - policyInstant(assurance.at);
  if (!Number.isFinite(age)) return gap("INVALID_PROOF_TIME");
  if (age < 0 || age >= required.maxAgeMs) return deny("PROOF_OUTSIDE_WINDOW");
  if (action === "retire") {
    if (!ctx.retirement) return gap("MISSING_RETIREMENT_FACTS");
    if (
      !ctx.retirement.consented ||
      !ctx.retirement.provedReplacement ||
      !ctx.retirement.continuity
    )
      return deny("RETIREMENT_NOT_READY");
  }
  if (executed && (ctx.verifier !== "simplewebauthn-14.1.0" || !testedKey(key)))
    return deny("UNTESTED_VERIFIER_PATH");
  let reason = "MODELED_POLICY_ONLY";
  if (executed) reason = "EXECUTION_PERMITTED";
  else if (compiled.branch === "alternate-history")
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
): readonly number[] {
  if (!isCompiledPolicy(compiled) || compiled.document.rp !== ctx.rp) return [];
  const revision = revisionAt(compiled, policyInstant(ctx.at));
  if (!revision || revision.mode !== "ordinary") return [];
  return revision.register.filter((alg) =>
    candidates.some(
      (key) =>
        key.alg === alg &&
        decidePolicy(compiled, { ...ctx, action: "register", key }).verdict ===
          "allow",
    ),
  );
}
