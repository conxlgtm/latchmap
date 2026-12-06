import {
  checkPolicyDocument,
  policyInstant,
  type PolicyIssue,
} from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  HistoryAnchor,
  HistoryFork,
  PolicyDigests,
  PolicyDocument,
} from "@latchmap/core/policy-types";

export class PolicyCompileError extends Error {
  readonly code: string;
  readonly path: PolicyIssue["path"];

  constructor(issue: PolicyIssue) {
    super("Invalid policy at the indicated location.");
    this.name = "PolicyCompileError";
    this.code = issue.code;
    this.path = Object.freeze(issue.path);
  }
}

function freezeTree(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value))
    return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeTree(child);
}

const compiledPolicies = new WeakSet<object>();

export function isCompiledPolicy(value: unknown): value is CompiledPolicy {
  return (
    typeof value === "object" && value !== null && compiledPolicies.has(value)
  );
}

function anchorMatches(
  anchor: HistoryAnchor,
  rp: string,
  head: string | null,
  policyDigest: string,
): boolean {
  return (
    anchor.rp === rp &&
    anchor.head === head &&
    anchor.policyDigest === policyDigest
  );
}

export function matchesPolicyAnchor(
  compiled: CompiledPolicy,
  anchor?: HistoryAnchor | null,
): boolean {
  if (
    !anchor ||
    !isCompiledPolicy(compiled) ||
    compiled.continuity !== "verified"
  )
    return false;
  const { document, fork } = compiled;
  return fork
    ? anchorMatches(
        anchor,
        document.rp,
        fork.baselineHead,
        fork.baselinePolicyDigest,
      )
    : anchorMatches(anchor, document.rp, compiled.head, compiled.policyDigest);
}

function prefixBefore(document: PolicyDocument, at: number): PolicyDocument {
  return {
    ...document,
    revisions: document.revisions.filter(
      (revision) => policyInstant(revision.effective) < at,
    ),
    incidents: document.incidents.filter(
      (incident) => policyInstant(incident.effective) < at,
    ),
  };
}

function verifyFork(
  document: PolicyDocument,
  digests: PolicyDigests,
  policyDigest: string,
  { baseline, at }: HistoryFork,
  anchor: HistoryAnchor | undefined,
): NonNullable<CompiledPolicy["fork"]> {
  if (
    !matchesPolicyAnchor(baseline, anchor) ||
    baseline.branch !== "prospective"
  ) {
    throw new PolicyCompileError({ code: "HISTORY_DIVERGED", path: ["fork"] });
  }
  const instant = policyInstant(at);
  const baselinePrefix = prefixBefore(baseline.document, instant);
  const alternatePrefix = prefixBefore(document, instant);
  if (!baselinePrefix.revisions.length || !alternatePrefix.revisions.length) {
    throw new PolicyCompileError({
      code: "HISTORY_DIVERGED",
      path: ["fork", "at"],
    });
  }
  const prefixDigest = digests.policy(baselinePrefix);
  if (prefixDigest !== digests.policy(alternatePrefix)) {
    throw new PolicyCompileError({ code: "HISTORY_DIVERGED", path: ["fork"] });
  }
  if (policyDigest === baseline.policyDigest) {
    throw new PolicyCompileError({ code: "POLICY_CONFLICT", path: ["fork"] });
  }
  return Object.freeze({
    at: new Date(instant).toISOString(),
    baselinePolicyDigest: baseline.policyDigest,
    baselineHead: baseline.head,
    prefixDigest,
  });
}

export function compilePolicy(
  input: PolicyDocument,
  digests: PolicyDigests,
  anchor?: HistoryAnchor,
  fork?: HistoryFork,
): CompiledPolicy {
  const document = structuredClone(input);
  freezeTree(document);
  const issue = checkPolicyDocument(document, digests);
  if (issue) throw new PolicyCompileError(issue);
  const last = document.incidents.at(-1);
  const head = last ? digests.incident(document.rp, last) : null;
  const policyDigest = digests.policy(document);
  const verifiedFork = fork
    ? verifyFork(document, digests, policyDigest, fork, anchor)
    : null;
  const continuity = verifiedFork
    ? "verified"
    : !anchor
      ? "unverified"
      : anchorMatches(anchor, document.rp, head, policyDigest)
        ? "verified"
        : "mismatch";
  const compiled: CompiledPolicy = Object.freeze({
    document,
    head,
    policyDigest,
    continuity,
    branch: verifiedFork ? "alternate-history" : "prospective",
    fork: verifiedFork,
  });
  compiledPolicies.add(compiled);
  return compiled;
}
