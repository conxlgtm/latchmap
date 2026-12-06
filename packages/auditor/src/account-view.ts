import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { revisionAt } from "@latchmap/policy/actions";
import type { AccountBundle, Evidence } from "./inventory-input.ts";
import {
  credentialPossibilities,
  evaluatePaths,
  type AssessmentContext,
  type PathEvaluation,
  type RefusalExposure,
} from "./path-status.ts";
import type { AccountExplanation, Status } from "./public-result.ts";

export type {
  AccountBundle,
  Credential,
  Evidence,
  Method,
} from "./inventory-input.ts";
export type { AssessmentContext, PathEvaluation } from "./path-status.ts";
export {
  credentialLineage as credentialPolicyLineage,
  keyFor as credentialPolicyKey,
} from "./path-status.ts";

export type AccountAccess = Omit<
  AccountExplanation["current"],
  "paths" | "omittedPaths" | "incompleteLists"
>;

export type ModeledContext = AssessmentContext & { readonly mode: "modeled" };

const noneRefused: ReadonlySet<number> = new Set();

export function modeledContext(
  policy: CompiledPolicy,
  asOf: string,
): ModeledContext {
  const now = policyInstant(asOf);
  return {
    mode: "modeled",
    policy,
    revision: revisionAt(policy, now),
    asOf: new Date(now).toISOString(),
    refused: noneRefused,
    now,
    incidents: policy.document.incidents.filter(
      (incident) => policyInstant(incident.effective) <= now,
    ),
  };
}

function either(left: Status, right: Status): Status {
  if (left === "yes" || right === "yes") return "yes";
  return left === "unknown" || right === "unknown" ? "unknown" : "no";
}

export function accountAccess(
  bundle: AccountBundle,
  evidence: ReadonlyMap<string, Evidence>,
  context: AssessmentContext,
  onPath?: (path: PathEvaluation) => void,
  exposure?: RefusalExposure,
): AccountAccess {
  const cohort = bundle.account.cohort ?? null;
  const incomplete = bundle.coverage.credentials !== "complete";
  const possible = incomplete
    ? credentialPossibilities(context, cohort)
    : undefined;
  let target: Status = possible?.target ? "unknown" : "no";
  let other: Status =
    bundle.coverage.alternatives !== "complete" || possible?.other
      ? "unknown"
      : "no";
  let recovery: Status =
    bundle.coverage.recovery !== "complete" ? "unknown" : "no";
  for (const path of evaluatePaths(bundle, evidence, context, exposure)) {
    switch (path.kind) {
      case "target":
        target = either(target, path.status);
        break;
      case "other":
        other = either(other, path.status);
        break;
      case "recovery":
        recovery = either(recovery, path.status);
        break;
      case "credential-unknown":
        if (path.candidates?.target) target = either(target, path.status);
        if (path.candidates?.other) other = either(other, path.status);
        break;
    }
    onPath?.(path);
  }
  const direct = either(target, other);
  const bucket =
    target === "yes"
      ? "T"
      : other === "yes"
        ? "O"
        : direct === "no" && recovery === "yes"
          ? "R"
          : direct === "no" && recovery === "no"
            ? "N"
            : "U";
  return { bucket, target, other, direct, recovery };
}
