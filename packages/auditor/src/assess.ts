import { policyInstant } from "@latchmap/core/policy-history";
import { schemaRevision } from "@latchmap/core/vocabulary";
import {
  AssessmentError,
  campaignAlgorithmsMatch,
  prepareAssessment,
  type AssessmentInput,
} from "./assessment-plan.ts";
import type { AccountBundle, Evidence } from "./inventory-input.ts";
import {
  aRefusedAlgorithmMayWork,
  credentialPossibilities,
  evaluatePaths,
  type AssessmentContext,
  type PathEvaluation,
  type RefusalChange,
  type RefusalExposure,
} from "./path-status.ts";
import type {
  AccountExplanation,
  AssessmentResult,
  AssessmentView,
  Bucket,
  CampaignUnavailableReason,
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
  onPath: (path: PathEvaluation) => void,
  exposure?: RefusalExposure,
): Omit<
  AccountExplanation["current"],
  "paths" | "omittedPaths" | "incompleteLists"
> {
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

function viewCounter(context: AssessmentContext, change?: RefusalChange) {
  const counts = buckets();
  const direct = states();
  const recovery = states();
  const uncertainty = { directOnly: 0, recoveryOnly: 0, both: 0 };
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
      const cohort = bundle.account.cohort ?? null;
      const couldUseRefused =
        change !== undefined &&
        aRefusedAlgorithmMayWork(change, context, cohort);
      const exposure = change && { change, couldUseRefused, cohort };
      let refusalExposure = false;
      const flags = access(
        bundle,
        evidence,
        context,
        ({ status, reason, refusalExposure: exposed }) => {
          refusalExposure ||= exposed === true;
          if (status !== "yes") note(status, reason);
        },
        exposure,
      );
      counts[flags.bucket]++;
      direct[flags.direct]++;
      recovery[flags.recovery]++;
      if (flags.bucket === "U") {
        if (flags.direct === "no") uncertainty.recoveryOnly++;
        else if (flags.recovery === "unknown") uncertainty.both++;
        else uncertainty.directOnly++;
      }
      if (flags.target === "unknown") targetUnknown++;
      if (change && flags.direct === "unknown" && !refusalExposure) {
        const incomplete =
          bundle.coverage.credentials !== "complete" ||
          bundle.coverage.alternatives !== "complete";
        if (incomplete) {
          const possible = credentialPossibilities(
            context,
            bundle.account.cohort ?? null,
          );
          refusalExposure =
            couldUseRefused ||
            (change.incidents.length > 0 &&
              (bundle.coverage.alternatives !== "complete" ||
                possible.target ||
                possible.other));
        }
      }
      return { ...flags, refusalExposure };
    },
    result(included: number): AssessmentView {
      return {
        buckets: counts,
        direct,
        recovery,
        uncertainty,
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
  unavailable: CampaignUnavailableReason = "missing-baseline",
): ExactRate {
  return {
    numerator: denominator === null ? null : numerator,
    denominator,
    basis,
    reason:
      denominator === null
        ? unavailable
        : denominator === 0
          ? "zero-denominator"
          : null,
    unknownOutcomes: denominator === null ? null : unknownOutcomes,
  };
}

function campaignCounter(input: AssessmentInput, rp: string) {
  const scope = input.inventory.snapshot;
  const baseline = input.campaign;
  let facts:
    | Map<string, NonNullable<AssessmentInput["campaign"]>["accounts"][number]>
    | undefined;
  let baselineAt: string | null = null;
  let unavailable: CampaignUnavailableReason = "missing-baseline";
  if (baseline) {
    const date = policyInstant(baseline.asOf);
    if (
      baseline.aliasNamespace !== scope.aliasNamespace ||
      !Number.isFinite(date) ||
      date > policyInstant(scope.asOf)
    )
      throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
    if (campaignAlgorithmsMatch(input.policy, baseline)) {
      baselineAt = new Date(date).toISOString();
      facts = new Map();
      for (const row of baseline.accounts) {
        if (row.rp !== rp) continue;
        if (facts.has(row.account))
          throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
        facts.set(row.account, row);
      }
    } else unavailable = "incompatible-baseline-policy";
  }
  let newlyQualified = 0;
  let retained = 0;
  let lost = 0;
  let sourceBearing = 0;
  let eligible = 0;
  let gains = 0;
  let gainsRetained = 0;
  let unknownRetention = 0;
  let unknownEligibility = 0;
  let unknownEligibleOutcome = 0;
  let unknownSourceOutcome = 0;
  function count(
    baseline:
      NonNullable<AssessmentInput["campaign"]>["accounts"][number] | undefined,
    target: Status,
    targetUnderRefusal: Status,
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
    if (target === "yes" && targetUnderRefusal === "yes") gainsRetained++;
    if (
      target !== "no" &&
      targetUnderRefusal !== "no" &&
      (target === "unknown" || targetUnderRefusal === "unknown")
    )
      unknownRetention++;
  }
  return {
    count(account: string, target: Status, targetUnderRefusal: Status) {
      if (!facts) return;
      const baseline = facts.get(account);
      facts.delete(account);
      count(baseline, target, targetUnderRefusal);
    },
    result(refusalDelta: number): AssessmentResult["migration"] {
      const { snapshot, declaredUniverse, observedAccounts } = input.inventory;
      if (
        facts?.size &&
        (snapshot.coverage.accounts === "complete" ||
          (declaredUniverse !== null &&
            observedAccounts + facts.size > declaredUniverse))
      )
        throw new AssessmentError("INVALID_CAMPAIGN_BASELINE");
      if (facts)
        for (const baseline of facts.values())
          count(baseline, "unknown", "unknown");
      return {
        baselineAt,
        baselineAccountsOmitted: facts?.size ?? null,
        newlyQualified: facts ? newlyQualified : null,
        retained: facts ? retained : null,
        lost: facts ? lost : null,
        unknownEligibility: facts ? unknownEligibility : null,
        campaignSuccess: rate(
          "known-initially-eligible-source-accounts",
          gains,
          facts ? eligible : null,
          unknownEligibleOutcome,
          unavailable,
        ),
        campaignGainsRetainedUnderRefusal: rate(
          "known-initially-eligible-source-accounts",
          gainsRetained,
          facts ? eligible : null,
          unknownRetention,
          unavailable,
        ),
        allInitiallySourceBearing: rate(
          "known-initially-source-bearing-accounts",
          gains,
          facts ? sourceBearing : null,
          unknownSourceOutcome,
          unavailable,
        ),
        refusalDelta,
      };
    },
  };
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
  const current = viewCounter(plan.current, plan.change);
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
    sourceOnlyOnFile: 0,
    mixedOnFile: 0,
    accountsWithoutRows: 0,
    completeEmptyLists: 0,
    accountsWithUnresolvedAlgorithm: 0,
    unreadableKeyRows: 0,
    unrecognizedAlgorithmRows: 0,
    pendingProofRows: 0,
  };
  let included = 0;
  let certain = 0;
  let possible = 0;
  let oldestVerification: string | null = null;
  let newestVerification: string | null = null;
  function noteVerification(at: string | null | undefined) {
    if (at == null) return;
    if (oldestVerification === null || at < oldestVerification)
      oldestVerification = at;
    if (newestVerification === null || at > newestVerification)
      newestVerification = at;
  }
  for (const bundle of inventory.accounts) {
    if (bundle.account.rp !== plan.rp) continue;
    included++;
    for (const kind of coverageKeys) paths[kind][bundle.coverage[kind]]++;
    let sourceBearing = false;
    let nonSourceBearing = false;
    let unresolvedAlgorithm = false;
    credentials.rows += bundle.credentials.length;
    if (bundle.credentials.length === 0) {
      credentials.accountsWithoutRows++;
      if (bundle.coverage.credentials === "complete")
        credentials.completeEmptyLists++;
    }
    for (const row of bundle.credentials) {
      noteVerification(row.lastAssertion);
      if (row.state === "pendingProof") credentials.pendingProofRows++;
      if (row.storage?.algorithm === "unreadable-key")
        credentials.unreadableKeyRows++;
      if (row.storage?.algorithm === "unrecognized-algorithm") {
        credentials.unrecognizedAlgorithmRows++;
        unresolvedAlgorithm = true;
      }
      if (row.alg === null) {
        credentials.unknownAlgorithmRows++;
        unresolvedAlgorithm = true;
      } else if (plan.sources.has(row.alg)) {
        credentials.sourceRows++;
        sourceBearing = true;
      } else nonSourceBearing = true;
    }
    for (const method of bundle.methods) noteVerification(method.lastVerified);
    if (unresolvedAlgorithm) credentials.accountsWithUnresolvedAlgorithm++;
    if (sourceBearing) {
      credentials.sourceBearingAccounts++;
      if (nonSourceBearing) credentials.mixedOnFile++;
      else if (!unresolvedAlgorithm) credentials.sourceOnlyOnFile++;
    }
    const before = current.count(bundle, evidence, included);
    const after = retireNow.count(bundle, evidence, included);
    campaign.count(bundle.account.account, before.target, after.target);
    transitions[before.bucket][after.bucket]++;
    if (before.direct === "yes" && after.direct === "no") certain++;
    else if (
      before.direct !== "no" &&
      after.direct !== "yes" &&
      (before.direct === "yes" ||
        after.direct === "no" ||
        before.refusalExposure)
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
    scope: { rp: plan.rp, mappingRevision: inventory.snapshot.mappingRevision },
    inventorySource: inventory.snapshot.sourceClass,
    verificationAge: {
      newestMs:
        newestVerification === null
          ? null
          : plan.current.now - policyInstant(newestVerification),
      oldestMs:
        oldestVerification === null
          ? null
          : plan.current.now - policyInstant(oldestVerification),
    },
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
    const flags = access(bundle, evidence, context, (path) => {
      if (paths.length < limit) paths.push(path);
      else omittedPaths++;
    });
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
