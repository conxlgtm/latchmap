import {
  checkPolicyDocument,
  type PolicyIssue,
} from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  HistoryAnchor,
  PolicyBranch,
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

export function compilePolicy(
  input: PolicyDocument,
  digests: PolicyDigests,
  anchor?: HistoryAnchor,
  branch: PolicyBranch = "prospective",
): CompiledPolicy {
  const document = structuredClone(input);
  freezeTree(document);
  const issue = checkPolicyDocument(document, digests);
  if (issue) throw new PolicyCompileError(issue);
  const last = document.incidents.at(-1);
  const head = last ? digests.incident(document.rp, last) : null;
  const policyDigest = digests.policy(document);
  const continuity = !anchor
    ? "unverified"
    : anchor.rp === document.rp &&
        anchor.head === head &&
        anchor.policyDigest === policyDigest
      ? "verified"
      : "mismatch";
  const compiled = Object.freeze({
    document,
    head,
    policyDigest,
    continuity,
    branch,
  });
  compiledPolicies.add(compiled);
  return compiled;
}
