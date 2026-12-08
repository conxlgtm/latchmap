import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { revisionAt } from "@latchmap/policy/actions";
import type { AccountBundle, EvidenceLookup } from "./inventory-input.ts";
import {
  aRefusedAlgorithmMayWork,
  credentialPossibilities,
  evaluatePaths,
  type AssessmentContext,
  type PathEvaluation,
  type RefusalChange,
  type RefusalExposure,
} from "./path-status.ts";
import type { AccountExplanation, Status } from "./public-result.ts";

export type {
  AccountBundle,
  Credential,
  Evidence,
  Method,
} from "./inventory-input.ts";
export type {
  AssessmentContext,
  PathEvaluation,
  RefusalChange,
} from "./path-status.ts";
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

const coverageReasons = {
  credentials: "CREDENTIAL_LIST_INCOMPLETE",
  alternatives: "DIRECT_METHOD_LIST_INCOMPLETE",
  recovery: "RECOVERY_LIST_INCOMPLETE",
} as const;
const coverageKeys = ["credentials", "alternatives", "recovery"] as const;

const observedBasis = {};
const modeledBasis = { mode: "modeled" } as const;

export function observedContext(
  policy: CompiledPolicy,
  asOf: string,
): AssessmentContext {
  return contextAt(policy, asOf, observedBasis);
}

export function modeledContext(
  policy: CompiledPolicy,
  asOf: string,
): ModeledContext {
  return contextAt(policy, asOf, modeledBasis);
}

function contextAt<B extends Pick<AssessmentContext, "mode">>(
  policy: CompiledPolicy,
  asOf: string,
  basis: B,
): AssessmentContext & B {
  const now = policyInstant(asOf);
  return {
    ...basis,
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
  evidence: EvidenceLookup,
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

export function accountAccessWithEvidence(
  bundle: AccountBundle,
  evidence: EvidenceLookup,
  context: AssessmentContext,
  options: {
    readonly change?: RefusalChange;
    readonly onPath?: (path: PathEvaluation) => void;
    readonly onReason?: (status: "no" | "unknown", reason: string) => void;
  },
): AccountAccess & { readonly refusalExposure: boolean } {
  const { change, onPath, onReason } = options;
  if (onReason) {
    for (const list of coverageKeys)
      if (bundle.coverage[list] !== "complete")
        onReason("unknown", coverageReasons[list]);
  }
  const cohort = bundle.account.cohort ?? null;
  const couldUseRefused =
    change !== undefined && aRefusedAlgorithmMayWork(change, context, cohort);
  const exposure = change && { change, couldUseRefused, cohort };
  let refusalExposure = false;
  const flags = accountAccess(
    bundle,
    evidence,
    context,
    (path) => {
      refusalExposure ||= path.refusalExposure === true;
      if (path.status !== "yes") onReason?.(path.status, path.reason);
      onPath?.(path);
    },
    exposure,
  );
  if (change && flags.direct === "unknown" && !refusalExposure) {
    const incompleteCredentials = bundle.coverage.credentials !== "complete";
    const incompleteAlternatives = bundle.coverage.alternatives !== "complete";
    if ((incompleteCredentials || incompleteAlternatives) && couldUseRefused) {
      refusalExposure = true;
    } else if (change.incidents.length > 0) {
      if (incompleteAlternatives) refusalExposure = true;
      else if (incompleteCredentials) {
        const possible = credentialPossibilities(context, cohort);
        refusalExposure = possible.target || possible.other;
      }
    }
  }
  return { ...flags, refusalExposure };
}

export function directRefusalLoss(
  before: { readonly direct: Status; readonly refusalExposure: boolean },
  after: { readonly direct: Status },
): "certain" | "possible" | "none" {
  if (before.direct === "yes" && after.direct === "no") return "certain";
  if (
    before.direct !== "no" &&
    after.direct !== "yes" &&
    (before.direct === "yes" || after.direct === "no" || before.refusalExposure)
  )
    return "possible";
  return "none";
}

export function campaignEligibility(
  sourceBearing: Status,
  baselineTarget: Status,
): "eligible" | "excluded" | "unknown" {
  if (sourceBearing === "no" || baselineTarget === "yes") return "excluded";
  return sourceBearing === "yes" && baselineTarget === "no"
    ? "eligible"
    : "unknown";
}
