import { policyInstant } from "@latchmap/core/policy-history";
import type {
  PolicyContext,
  PolicyDecision,
  PolicyPath,
} from "@latchmap/core/policy-types";

type PrerequisiteIssue = {
  verdict: "deny" | "indeterminate";
  reason: string;
};
type Evaluate = (ctx: PolicyContext) => PolicyDecision;

function scopedRequest(
  ctx: PolicyContext,
  path: PolicyPath,
  action: "enroll-authority" | "proof" | "authenticate",
): PolicyContext {
  return {
    rp: path.rp,
    account: path.account,
    subject: path.subject,
    key: path.key,
    lifecycle: path.lifecycle,
    assurance: path.assurance,
    authority: path.authority,
    action,
    at: ctx.at,
    mode: ctx.mode,
    profile: ctx.profile,
    cohort: ctx.cohort,
    verifier: ctx.verifier,
    use: { kind: "fresh" },
    authorizer: null,
    retirement: null,
  };
}

function nestedIssue(
  prefix: string,
  decision: PolicyDecision,
): PrerequisiteIssue | null {
  return decision.verdict === "allow"
    ? null
    : { verdict: decision.verdict, reason: `${prefix}_${decision.reason}` };
}

function retirementIssue(
  ctx: PolicyContext,
  evaluate: Evaluate,
): PrerequisiteIssue | null {
  const { retirement } = ctx;
  if (!retirement)
    return { verdict: "indeterminate", reason: "MISSING_RETIREMENT_FACTS" };
  if (retirement.consented !== true)
    return { verdict: "deny", reason: "RETIREMENT_CONSENT_REQUIRED" };
  if (retirement.continuity === "unknown")
    return {
      verdict: "indeterminate",
      reason: "RETIREMENT_CONTINUITY_UNKNOWN",
    };
  if (retirement.continuity !== "confirmed")
    return { verdict: "deny", reason: "RETIREMENT_CONTINUITY_FAILED" };

  const { replacement } = retirement;
  if (!replacement)
    return { verdict: "indeterminate", reason: "MISSING_REPLACEMENT" };
  if (ctx.rp !== replacement.rp || ctx.account !== replacement.account)
    return { verdict: "deny", reason: "REPLACEMENT_SCOPE_MISMATCH" };
  if (replacement.subject === ctx.subject)
    return { verdict: "deny", reason: "REPLACEMENT_NOT_DISTINCT" };
  if (replacement.lifecycle === "unknown")
    return {
      verdict: "indeterminate",
      reason: "REPLACEMENT_LIFECYCLE_UNKNOWN",
    };
  if (replacement.lifecycle !== "active")
    return { verdict: "deny", reason: "REPLACEMENT_NOT_ACTIVE" };
  if (replacement.usable === "unknown")
    return {
      verdict: "indeterminate",
      reason: "REPLACEMENT_USABILITY_UNKNOWN",
    };
  if (replacement.usable !== "yes")
    return { verdict: "deny", reason: "REPLACEMENT_NOT_USABLE" };

  if (replacement.persistedAt === null)
    return {
      verdict: "indeterminate",
      reason: "MISSING_REPLACEMENT_PERSISTENCE",
    };
  const persistedAt = policyInstant(replacement.persistedAt);
  if (!Number.isFinite(persistedAt))
    return {
      verdict: "indeterminate",
      reason: "INVALID_REPLACEMENT_PERSISTENCE",
    };
  if (persistedAt > policyInstant(ctx.at))
    return { verdict: "deny", reason: "REPLACEMENT_PERSISTENCE_IN_FUTURE" };
  const proof = scopedRequest(ctx, replacement, "proof");
  const issue = nestedIssue("REPLACEMENT_PROOF", evaluate(proof));
  if (issue) return issue;
  // The proof decision checks scope, date validity, and age before this ordering check.
  if (
    proof.assurance.at === null ||
    policyInstant(proof.assurance.at) <= persistedAt
  )
    return {
      verdict: "deny",
      reason: "REPLACEMENT_PROOF_NOT_AFTER_PERSISTENCE",
    };
  return nestedIssue(
    "REPLACEMENT_AUTHENTICATION",
    evaluate({ ...proof, action: "authenticate" }),
  );
}

export function prerequisiteIssue(
  ctx: PolicyContext,
  evaluate: Evaluate,
): PrerequisiteIssue | null {
  const { action, authorizer } = ctx;
  if (action !== "register" && action !== "retire") return null;
  if (!authorizer)
    return { verdict: "indeterminate", reason: "MISSING_AUTHORIZER" };
  if (ctx.rp !== authorizer.rp || ctx.account !== authorizer.account)
    return { verdict: "deny", reason: "AUTHORIZER_SCOPE_MISMATCH" };
  if (action === "register" && authorizer.subject === ctx.subject)
    return { verdict: "deny", reason: "AUTHORIZER_NOT_DISTINCT" };
  const issue = nestedIssue(
    "AUTHORIZER",
    evaluate(
      scopedRequest(
        ctx,
        authorizer,
        action === "register" ? "enroll-authority" : "authenticate",
      ),
    ),
  );
  return issue ?? (action === "retire" ? retirementIssue(ctx, evaluate) : null);
}
