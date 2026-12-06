import { policyInstant } from "@latchmap/core/policy-history";
import { schemaRevision } from "@latchmap/core/vocabulary";
import {
  AssessmentError,
  prepareAssessment,
  type AssessmentInput,
  type AssessmentPlan,
} from "./assessment-plan.ts";
import type { AccountBundle, Evidence } from "./inventory-input.ts";
import {
  evaluatePaths,
  type AssessmentContext,
  type PathEvaluation,
} from "./path-status.ts";
import type {
  AccountExplanation,
  AssessmentResult,
  AssessmentView,
  Bucket,
  ExactRate,
  Status,
} from "./public-result.ts";

export { AssessmentError } from "./assessment-plan.ts";
export type { AssessmentInput } from "./assessment-plan.ts";

const coverageReasons = {
  credentials: "CREDENTIAL_LIST_INCOMPLETE",
  alternatives: "DIRECT_METHOD_LIST_INCOMPLETE",
  recovery: "RECOVERY_LIST_INCOMPLETE",
} as const;
const coverageKeys = ["credentials", "alternatives", "recovery"] as const;

function buckets() {
  return { T: 0, O: 0, R: 0, N: 0, U: 0 } satisfies Record<Bucket, number>;
}

function states() {
  return { yes: 0, no: 0, unknown: 0 } satisfies Record<Status, number>;
}

function coverage() {
  return { complete: 0, partial: 0, unknown: 0 };
}

function either(left: Status, right: Status): Status {
  if (left === "yes" || right === "yes") return "yes";
  return left === "unknown" || right === "unknown" ? "unknown" : "no";
}

function credentialPossibilities({
  policy,
  revision,
  refused,
}: AssessmentContext) {
  const { targets } = policy.document;
  if (!revision) return { target: targets.length > 0, other: true };
  let target = false;
  let other = false;
  for (const alg of revision.authenticate) {
    if (refused.has(alg) || revision.distrust.includes(alg)) continue;
    if (targets.includes(alg)) target = true;
    else other = true;
    if (target && other) break;
  }
  return { target, other };
}

function scopedEvidence(inventory: AssessmentInput["inventory"], rp: string) {
  const evidence = new Map<string, Evidence>();
  for (const record of inventory.evidence)
    if (record.scope.rp === rp) evidence.set(record.id, record);
  return evidence;
}

function access(
  bundle: AccountBundle,
  evidence: ReadonlyMap<string, Evidence>,
  context: AssessmentContext,
  possible: ReturnType<typeof credentialPossibilities>,
  onPath: (path: PathEvaluation) => void,
): Omit<
  AccountExplanation["current"],
  "paths" | "omittedPaths" | "incompleteLists"
> {
  const incomplete = bundle.coverage.credentials !== "complete";
  let target: Status = incomplete && possible.target ? "unknown" : "no";
  let other: Status =
    bundle.coverage.alternatives !== "complete" ||
    (incomplete && possible.other)
      ? "unknown"
      : "no";
  let recovery: Status =
    bundle.coverage.recovery !== "complete" ? "unknown" : "no";
  for (const path of evaluatePaths(bundle, evidence, context)) {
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
        if (possible.target) target = either(target, path.status);
        if (possible.other) other = either(other, path.status);
        break;
    }
    onPath(path);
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

function viewCounter(context: AssessmentContext) {
  const possible = credentialPossibilities(context);
  const counts = buckets();
  const direct = states();
  const recovery = states();
  const reasons = new Map<
    string,
    {
      code: string;
      status: "no" | "unknown";
      accounts: number;
      lastAccount: number;
    }
  >();
  let targetUnknown = 0;
  return {
    count(
      bundle: AccountBundle,
      evidence: ReadonlyMap<string, Evidence>,
      index: number,
    ) {
      function note(status: "no" | "unknown", code: string) {
        const key = `${status}:${code}`;
        const entry = reasons.get(key);
        if (!entry)
          reasons.set(key, { code, status, accounts: 1, lastAccount: index });
        else if (entry.lastAccount !== index) {
          entry.accounts++;
          entry.lastAccount = index;
        }
      }
      for (const list of coverageKeys)
        if (bundle.coverage[list] !== "complete")
          note("unknown", coverageReasons[list]);
      const flags = access(
        bundle,
        evidence,
        context,
        possible,
        ({ status, reason }) => {
          if (status !== "yes") note(status, reason);
        },
      );
      counts[flags.bucket]++;
      direct[flags.direct]++;
      recovery[flags.recovery]++;
      if (flags.target === "unknown") targetUnknown++;
      return flags;
    },
    result(included: number): AssessmentView {
      return {
        buckets: counts,
        direct,
        recovery,
        targetCoverage: rate(
          "included-accounts",
          counts.T,
          included,
          targetUnknown,
        ),
        reasons: [...reasons.values()]
          .sort((a, b) =>
            a.code < b.code
              ? -1
              : a.code > b.code
                ? 1
                : a.status < b.status
                  ? -1
                  : a.status > b.status
                    ? 1
                    : 0,
          )
          .map(({ code, status, accounts }) => ({ code, status, accounts })),
      };
    },
  };
}

function rate(
  basis: ExactRate["basis"],
  numerator: number,
  denominator: number | null,
  unknownOutcomes: number,
): ExactRate {
  return {
    numerator: denominator === null ? null : numerator,
    denominator,
    basis,
    reason:
      denominator === null
        ? "missing-baseline"
        : denominator === 0
          ? "zero-denominator"
          : null,
    unknownOutcomes: denominator === null ? null : unknownOutcomes,
  };
}

function campaignCounter(input: AssessmentInput, rp: string) {
  const { campaign } = input;
  const facts = new Map<
    string,
    NonNullable<AssessmentInput["campaign"]>["accounts"][number]
  >();
  let baselineAt: string | null = null;
  if (campaign) {
    const date = policyInstant(campaign.asOf);
    if (
      !Number.isFinite(date) ||
      date > policyInstant(input.inventory.snapshot.asOf)
    )
      throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
    baselineAt = new Date(date).toISOString();
    for (const row of campaign.accounts) {
      if (row.rp !== rp) continue;
      if (facts.has(row.account))
        throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
      facts.set(row.account, row);
    }
  }
  let newlyQualified = 0;
  let retained = 0;
  let lost = 0;
  let sourceBearing = 0;
  let eligible = 0;
  let gains = 0;
  let unknownEligibility = 0;
  let unknownEligibleOutcome = 0;
  let unknownSourceOutcome = 0;
  function count(
    baseline:
      NonNullable<AssessmentInput["campaign"]>["accounts"][number] | undefined,
    target: Status,
  ) {
    if (baseline?.target === "no" && target === "yes") newlyQualified++;
    if (baseline?.target === "yes") {
      if (target === "yes") retained++;
      if (target === "no") lost++;
    }
    if (
      !baseline ||
      baseline.sourceBearing === "unknown" ||
      (baseline.sourceBearing === "yes" && baseline.target === "unknown")
    )
      unknownEligibility++;
    if (baseline?.sourceBearing !== "yes") return;
    sourceBearing++;
    if (
      baseline.target !== "yes" &&
      target !== "no" &&
      (baseline.target === "unknown" || target === "unknown")
    )
      unknownSourceOutcome++;
    if (baseline.target !== "no") return;
    eligible++;
    if (target === "yes") gains++;
    if (target === "unknown") unknownEligibleOutcome++;
  }
  return {
    count(account: string, target: Status) {
      if (!campaign) return;
      const baseline = facts.get(account);
      facts.delete(account);
      count(baseline, target);
    },
    result(refusalDelta: number): AssessmentResult["migration"] {
      const { snapshot, declaredUniverse, observedAccounts } = input.inventory;
      if (
        facts.size &&
        (snapshot.coverage.accounts === "complete" ||
          (declaredUniverse !== null &&
            observedAccounts + facts.size > declaredUniverse))
      )
        throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
      for (const baseline of facts.values()) count(baseline, "unknown");
      return {
        baselineAt,
        baselineAccountsOmitted: campaign ? facts.size : null,
        newlyQualified: campaign ? newlyQualified : null,
        retained: campaign ? retained : null,
        lost: campaign ? lost : null,
        unknownEligibility: campaign ? unknownEligibility : null,
        campaignSuccess: rate(
          "known-initially-eligible-source-accounts",
          gains,
          campaign ? eligible : null,
          unknownEligibleOutcome,
        ),
        allInitiallySourceBearing: rate(
          "known-initially-source-bearing-accounts",
          gains,
          campaign ? sourceBearing : null,
          unknownSourceOutcome,
        ),
        refusalDelta,
      };
    },
  };
}

// If both direct results are unknown, unchanged uncertainty alone is not a loss.
function unresolvedRefusalExposure(
  bundle: AccountBundle,
  plan: AssessmentPlan,
): boolean {
  const { revision } = plan.current;
  const affected = plan.retireNow.refused;
  if (plan.cutoff.kind === "emergency") return true;
  const canRefuse = plan.cutoff.refused.some(
    (alg) =>
      !revision ||
      (revision.authenticate.includes(alg) && !revision.distrust.includes(alg)),
  );
  if (!canRefuse) return false;
  return (
    bundle.coverage.credentials !== "complete" ||
    bundle.coverage.alternatives !== "complete" ||
    bundle.credentials.some(
      ({ state, persisted, usable, alg }) =>
        state === "active" &&
        persisted !== false &&
        usable !== "no" &&
        (alg === null || affected.has(alg)),
    ) ||
    bundle.methods.some(
      ({ kind, status, available, independent, algorithms }) =>
        kind === "direct" &&
        status !== "revoked" &&
        status !== "unavailable" &&
        available !== "no" &&
        independent !== "no" &&
        (algorithms == null || algorithms.some((alg) => affected.has(alg))),
    )
  );
}

function policyBasis({ policy, revision }: AssessmentContext) {
  return {
    revision: revision?.id ?? null,
    digest: policy.policyDigest,
    history: policy.continuity,
    branch: policy.branch,
  };
}

/** Model one RP on the same facts and clock before and after refusal. */
export function assess(input: AssessmentInput): AssessmentResult {
  const plan = prepareAssessment(input);
  const { inventory } = input;
  const evidence = scopedEvidence(inventory, plan.rp);
  const current = viewCounter(plan.current);
  const retireNow = viewCounter(plan.retireNow);
  const campaign = campaignCounter(input, plan.rp);
  const paths = {
    credentials: coverage(),
    alternatives: coverage(),
    recovery: coverage(),
  };
  const transitions = {
    T: buckets(),
    O: buckets(),
    R: buckets(),
    N: buckets(),
    U: buckets(),
  };
  const credentials = {
    rows: 0,
    sourceRows: 0,
    sourceBearingAccounts: 0,
    unknownAlgorithmRows: 0,
    pendingProofRows: 0,
  };
  let included = 0;
  let certain = 0;
  let possible = 0;
  for (const bundle of inventory.accounts) {
    if (bundle.account.rp !== plan.rp) continue;
    included++;
    for (const kind of coverageKeys) paths[kind][bundle.coverage[kind]]++;
    let sourceBearing = false;
    credentials.rows += bundle.credentials.length;
    for (const row of bundle.credentials) {
      if (row.state === "pendingProof") credentials.pendingProofRows++;
      if (row.alg === null) credentials.unknownAlgorithmRows++;
      else if (plan.sources.has(row.alg)) {
        credentials.sourceRows++;
        sourceBearing = true;
      }
    }
    if (sourceBearing) credentials.sourceBearingAccounts++;
    const before = current.count(bundle, evidence, included);
    const after = retireNow.count(bundle, evidence, included);
    campaign.count(bundle.account.account, after.target);
    transitions[before.bucket][after.bucket]++;
    if (before.direct === "yes" && after.direct === "no") certain++;
    else if (
      before.direct !== "no" &&
      after.direct !== "yes" &&
      (before.direct === "yes" ||
        after.direct === "no" ||
        unresolvedRefusalExposure(bundle, plan))
    )
      possible++;
  }
  const before = current.result(included);
  const after = retireNow.result(included);
  const exactScope = inventory.snapshot.scope.length === 1;
  return {
    kind: "result",
    schemaVersion: schemaRevision,
    command: "assess",
    basis: "point-in-time-model",
    asOf: plan.current.asOf,
    inventorySource: inventory.snapshot.sourceClass,
    cutoff: plan.cutoff,
    policy: {
      current: policyBasis(plan.current),
      retireNow: policyBasis(plan.retireNow),
    },
    population: {
      included,
      declared: exactScope ? inventory.declaredUniverse : null,
      omitted: exactScope ? inventory.unobservedAccounts : null,
      excludedObserved: inventory.observedAccounts - included,
      coverage: inventory.snapshot.coverage.accounts,
      paths,
    },
    current: before,
    retireNow: after,
    transitions,
    loss: {
      certain,
      possible,
      alreadyWithoutDirect: before.direct.no,
      retireNowWithoutDirect: {
        min: after.direct.no,
        max: after.direct.no + after.direct.unknown,
      },
    },
    migration: campaign.result(after.buckets.T - before.buckets.T),
    credentials,
  };
}

/** Return at most `limit` path entries per view, for one local account in policy scope. */
export function explainAccount(
  input: AssessmentInput,
  account: string,
  limit = 20,
): AccountExplanation | null {
  if (!Number.isInteger(limit) || limit < 0 || limit > 100)
    throw new AssessmentError("INVALID_EXPLANATION_LIMIT");
  const plan = prepareAssessment(input);
  const bundle = input.inventory.accounts.find(
    ({ account: row }) => row.rp === plan.rp && row.account === account,
  );
  if (!bundle) return null;
  const evidence = scopedEvidence(input.inventory, plan.rp);
  const incompleteLists = coverageKeys.filter(
    (kind) => bundle.coverage[kind] !== "complete",
  );
  const view = (context: AssessmentContext): AccountExplanation["current"] => {
    const paths: PathEvaluation[] = [];
    let omittedPaths = 0;
    const flags = access(
      bundle,
      evidence,
      context,
      credentialPossibilities(context),
      (path) => {
        if (paths.length < limit) paths.push(path);
        else omittedPaths++;
      },
    );
    return { ...flags, paths, omittedPaths, incompleteLists };
  };
  return {
    rp: plan.rp,
    account,
    asOf: plan.current.asOf,
    current: view(plan.current),
    retireNow: view(plan.retireNow),
  };
}
