import {
  accountAccess,
  accountAccessWithEvidence,
  campaignEligibility,
  directRefusalLoss,
  type AccountAccess,
  type AccountBundle,
  type AssessmentContext,
  type Evidence,
  type RefusalChange,
} from "@latchmap/auditor/account-view";
import type { Status } from "@latchmap/auditor/public-result";
import { policyInstant } from "@latchmap/core/policy-history";
import type { ReplacementCredential } from "@latchmap/core/replacement-types";
import { decidePolicy } from "@latchmap/policy/actions";
import type {
  SimulationObservationMetrics,
  SimulationRate,
} from "./public-result.ts";
import { candidateKeys } from "./simulation-facts.ts";
import type { Observation, SimulationPlan } from "./simulation-plan.ts";

export type TimelineCredential = Pick<
  ReplacementCredential,
  | "rp"
  | "account"
  | "subject"
  | "key"
  | "usable"
  | "authority"
  | "assurance"
  | "lifecycle"
  | "persistedAt"
> & {
  readonly recordedPersistence?: boolean | null;
  readonly recordedAssertion?: string | null;
};

export interface TimelineModel {
  readonly bundle: AccountBundle & {
    readonly account: {
      readonly lastActivity?: string | null | undefined;
      readonly deviceProfile?: string | null | undefined;
      readonly environment?: string | null | undefined;
    };
  };
  readonly evidence: Pick<ReadonlyMap<string, Evidence>, "get">;
  readonly state: { readonly credentials: readonly TimelineCredential[] };
}

const dayMs = 86_400_000;
export const activeWindowMs = 30 * dayMs;

const buckets = () => ({ T: 0, O: 0, R: 0, N: 0, U: 0 });
const statuses = () => ({ yes: 0, no: 0, unknown: 0 });
const uncertainty = () => ({ directOnly: 0, recoveryOnly: 0, both: 0 });
const transitions = () => ({
  T: buckets(),
  O: buckets(),
  R: buckets(),
  N: buckets(),
  U: buckets(),
});

function rate(
  basis: SimulationRate["basis"],
  numerator: number,
  denominator: number,
  unknownOutcomes: number,
): SimulationRate {
  return {
    basis,
    numerator,
    denominator,
    unknownOutcomes,
    reason: denominator === 0 ? "zero-denominator" : null,
  };
}

function countUncertainty(
  access: AccountAccess,
  tally: ReturnType<typeof uncertainty>,
) {
  if (access.bucket !== "U") return;
  if (access.direct === "no") tally.recoveryOnly++;
  else if (access.recovery === "unknown") tally.both++;
  else tally.directOnly++;
}

function partition() {
  const counts = {
    buckets: buckets(),
    direct: statuses(),
    recovery: statuses(),
    uncertainty: uncertainty(),
  };
  let targetUnknown = 0;
  return {
    count(access: AccountAccess) {
      counts.buckets[access.bucket]++;
      counts.direct[access.direct]++;
      counts.recovery[access.recovery]++;
      countUncertainty(access, counts.uncertainty);
      if (access.target === "unknown") targetUnknown++;
    },
    result(basis: SimulationRate["basis"], denominator: number) {
      return {
        ...counts,
        targetCoverage: rate(
          basis,
          counts.buckets.T,
          denominator,
          targetUnknown,
        ),
      };
    },
  };
}

type AccountReasons = Map<
  string,
  {
    code: string;
    status: "no" | "unknown";
    accounts: number;
    lastAccount: number;
  }
>;
function noteReason(
  records: AccountReasons,
  account: number,
  status: "no" | "unknown",
  code: string,
) {
  const key = `${status}:${code}`;
  const entry = records.get(key);
  if (!entry)
    records.set(key, { code, status, accounts: 1, lastAccount: account });
  else if (entry.lastAccount !== account) {
    entry.lastAccount = account;
    entry.accounts++;
  }
}

function results(records: AccountReasons) {
  return [...records.values()]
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
    .map(({ code, status, accounts }) => ({ code, status, accounts }));
}

export interface TimelineAccount {
  readonly model: TimelineModel;
  readonly baseline: AccountAccess;
  readonly sourceBearing: Status;
  readonly independentAlternatives: ReadonlySet<string> | undefined;
  readonly modeledCompatible: boolean | null;
  lastActivityMs: number | null;
  firstNewProofAt: number | null;
  modeledProofs?: Set<string>;
  replacements?: Set<string>;
  mappedSources?: Set<string>;
}

export function beginTimelineAccount(
  model: TimelineModel,
  plan: SimulationPlan,
  modeledCompatible: boolean | null,
): TimelineAccount {
  const { bundle, evidence } = model;
  const { account } = bundle;
  const baseline = accountAccess(bundle, evidence, plan.baseline);
  let sourceBearing: Status =
    bundle.coverage.credentials === "complete" ? "no" : "unknown";
  let initialUnknownAlgorithm = false;
  let independentAlternatives: Set<string> | undefined;
  for (const row of model.state.credentials) {
    const alg = row.key?.alg ?? null;
    if (alg === null) initialUnknownAlgorithm = true;
    else if (plan.refusedSources.has(alg)) sourceBearing = "yes";
    else if (
      !plan.input.policy.document.targets.includes(alg) &&
      row.authority.complete &&
      row.authority.links.length === 0
    )
      (independentAlternatives ??= new Set()).add(row.subject);
  }
  if (sourceBearing === "no" && initialUnknownAlgorithm)
    sourceBearing = "unknown";
  return {
    model,
    baseline,
    sourceBearing,
    independentAlternatives,
    modeledCompatible,
    lastActivityMs:
      account.lastActivity == null ? null : policyInstant(account.lastActivity),
    firstNewProofAt: null,
  };
}

type SourceCounts = {
  registered: number;
  allowedByPolicy: ReturnType<typeof statuses>;
  reachability: ReturnType<typeof statuses>;
  lastProofAge: {
    withinDay: number;
    withinWindow: number;
    older: number;
    unknown: number;
  };
  accountsWithUnknownLineage: number;
  solelyDependent: number;
  uncertainDependence: number;
};

function countSourceRows(
  data: TimelineAccount,
  context: AssessmentContext,
  refused: ReadonlySet<number>,
  tally: SourceCounts,
  confirmedPaths?: ReadonlySet<string>,
) {
  const { model } = data;
  let unknownLineage = false;
  for (const row of model.state.credentials) {
    const { key, authority, assurance } = row;
    if (
      key?.alg == null ||
      !refused.has(key.alg) ||
      !(row.recordedPersistence === undefined
        ? row.persistedAt !== null
        : row.recordedPersistence === true)
    )
      continue;
    tally.registered++;
    tally.reachability[row.usable]++;
    if (!authority.complete) unknownLineage = true;
    const decision = decidePolicy(context.policy, {
      rp: row.rp,
      account: row.account,
      subject: row.subject,
      action: "authenticate",
      mode: "model",
      at: context.asOf,
      profile: model.bundle.account.assurance,
      cohort: model.bundle.account.cohort ?? null,
      key,
      authority,
      assurance,
      lifecycle: row.lifecycle,
      verifier: null,
      use: { kind: "fresh" },
      authorizer: null,
      retirement: null,
    });
    tally.allowedByPolicy[
      confirmedPaths?.has(row.subject) || decision.verdict === "allow"
        ? "yes"
        : decision.verdict === "deny"
          ? "no"
          : "unknown"
    ]++;
    const proofAt =
      row.recordedAssertion === undefined
        ? assurance.at
        : row.recordedAssertion;
    const age = proofAt === null ? null : context.now - policyInstant(proofAt);
    const bin =
      age === null || age < 0
        ? "unknown"
        : age < dayMs
          ? "withinDay"
          : age <= activeWindowMs
            ? "withinWindow"
            : "older";
    tally.lastProofAge[bin]++;
  }
  if (unknownLineage) tally.accountsWithUnknownLineage++;
}

function deviceStatus(
  data: TimelineAccount,
  point: Observation,
  plan: SimulationPlan,
): keyof SimulationObservationMetrics["activity"]["device"] {
  const account = data.model.bundle.account;
  if (
    data.modeledCompatible === null ||
    account.deviceProfile == null ||
    account.environment == null
  )
    return "unknown";
  if (!data.modeledCompatible) return "unsupported";
  const rows = plan.capabilitiesAt(point.view.now);
  for (const alg of plan.input.policy.document.targets)
    if (!candidateKeys(rows, account, alg, point.view.asOf).next().done)
      return "supported";
  return "unknown";
}

export function observationMetrics(
  plan: SimulationPlan,
  point: Observation,
  sourceClass: "synthetic" | "authorized-export" = "synthetic",
) {
  const retire = partition();
  const activeCurrent = partition();
  const activeRetire = partition();
  const currentUncertainty = uncertainty();
  const matrix = transitions();
  const baselineTransitions = transitions();
  const currentReasons: AccountReasons = new Map();
  const retireReasons: AccountReasons = new Map();
  const change: RefusalChange = { refused: plan.refusedSources, incidents: [] };
  const retireContext = { ...point.view, refused: plan.refusedSources };
  const activity = {
    recentlyActive: 0,
    dormant: 0,
    unknown: 0,
    device: { supported: 0, unsupported: 0, unknown: 0 },
  };
  const sources: SourceCounts = {
    registered: 0,
    allowedByPolicy: statuses(),
    reachability: statuses(),
    lastProofAge: { withinDay: 0, withinWindow: 0, older: 0, unknown: 0 },
    accountsWithUnknownLineage: 0,
    solelyDependent: 0,
    uncertainDependence: 0,
  };
  const alternatives = {
    confirmedAccounts: 0,
    onlyConfirmedDirect: 0,
    recoveryEligibleAccounts: 0,
  };
  const qualifyingVerification = { importedSyntheticPaths: 0, modeledPaths: 0 };
  let authorizedExportPaths = 0;
  const targetPaths = {
    existing: 0,
    modeledReplacements: 0,
    both: 0,
    accountsWithFirstNewProof: 0,
    mappedReplacementRows: 0,
    distinctMappedSources: 0,
  };
  let included = 0;
  let afterTarget = 0;
  let afterUnknown = 0;
  let certain = 0;
  let possible = 0;
  let alreadyWithoutDirect = 0;
  let alreadyTarget = 0;
  let newlyQualified = 0;
  let retained = 0;
  let lost = 0;
  let eligible = 0;
  let sourceBearing = 0;
  let unknownEligibility = 0;
  let eligibleGained = 0;
  let eligibleUnknown = 0;
  let gainsRetained = 0;
  let retentionUnknown = 0;
  let allSourceUnknown = 0;
  return {
    count(data: TimelineAccount) {
      const { model, baseline } = data;
      const { bundle, evidence } = model;
      included++;
      let alternativesConfirmed = 0;
      let otherPossible =
        bundle.coverage.credentials !== "complete" ||
        bundle.coverage.alternatives !== "complete";
      let existing = false;
      let replacement = false;
      let confirmedPaths: Set<string> | undefined;
      const current = accountAccessWithEvidence(bundle, evidence, point.view, {
        change,
        onReason: (status, code) =>
          noteReason(currentReasons, included, status, code),
        onPath(path) {
          if (path.status === "yes") {
            const modeled =
              path.pathType === "credential"
                ? data.modeledProofs?.has(path.subject)
                : point.view.mode === "modeled" &&
                  path.subject === "sim-direct";
            if (modeled) qualifyingVerification.modeledPaths++;
            else if (sourceClass === "authorized-export")
              authorizedExportPaths++;
            else qualifyingVerification.importedSyntheticPaths++;
            if (
              point.view.mode !== "modeled" &&
              data.sourceBearing === "yes" &&
              path.pathType === "credential"
            )
              (confirmedPaths ??= new Set()).add(path.subject);
          }
          if (path.kind === "recovery") return;
          const alt =
            path.kind === "other" &&
            (path.pathType === "method" ||
              data.independentAlternatives?.has(path.subject));
          if (alt && path.status === "yes") alternativesConfirmed++;
          else if (path.status !== "no") otherPossible = true;
          if (path.kind !== "target" || path.status !== "yes") return;
          if (data.replacements?.has(path.subject)) replacement = true;
          else existing = true;
        },
      });
      const retired = accountAccessWithEvidence(
        bundle,
        evidence,
        retireContext,
        {
          onReason: (status, code) =>
            noteReason(retireReasons, included, status, code),
        },
      );
      retire.count(retired);
      countUncertainty(current, currentUncertainty);
      matrix[current.bucket][retired.bucket]++;
      baselineTransitions[baseline.bucket][current.bucket]++;
      const loss = directRefusalLoss(current, retired);
      if (loss === "certain") {
        certain++;
        sources.solelyDependent++;
      } else if (loss === "possible") {
        possible++;
        sources.uncertainDependence++;
      }
      if (current.direct === "no") alreadyWithoutDirect++;
      if (current.target === "yes") afterTarget++;
      else if (current.target === "unknown") afterUnknown++;

      if (data.lastActivityMs === null) activity.unknown++;
      else if (point.view.now - data.lastActivityMs <= activeWindowMs) {
        activity.recentlyActive++;
        activeCurrent.count(current);
        activeRetire.count(retired);
      } else activity.dormant++;
      activity.device[deviceStatus(data, point, plan)]++;
      countSourceRows(
        data,
        point.view,
        plan.refusedSources,
        sources,
        confirmedPaths,
      );
      if (alternativesConfirmed > 0) {
        alternatives.confirmedAccounts++;
        if (alternativesConfirmed === 1 && !otherPossible)
          alternatives.onlyConfirmedDirect++;
      }
      if (current.recovery === "yes") alternatives.recoveryEligibleAccounts++;
      if (existing) targetPaths.existing++;
      if (replacement) targetPaths.modeledReplacements++;
      if (existing && replacement) targetPaths.both++;
      if (data.firstNewProofAt !== null)
        targetPaths.accountsWithFirstNewProof++;
      targetPaths.mappedReplacementRows += data.replacements?.size ?? 0;
      targetPaths.distinctMappedSources += data.mappedSources?.size ?? 0;

      if (baseline.target === "yes") {
        alreadyTarget++;
        if (current.target === "yes") retained++;
        if (current.target === "no") lost++;
      } else if (baseline.target === "no" && current.target === "yes")
        newlyQualified++;
      const eligibility = campaignEligibility(
        data.sourceBearing,
        baseline.target,
      );
      if (eligibility === "unknown") unknownEligibility++;
      if (data.sourceBearing !== "yes") return current;
      sourceBearing++;
      if (
        baseline.target !== "yes" &&
        current.target !== "no" &&
        (baseline.target === "unknown" || current.target === "unknown")
      )
        allSourceUnknown++;
      if (eligibility !== "eligible") return current;
      eligible++;
      if (current.target === "yes") eligibleGained++;
      if (current.target === "unknown") eligibleUnknown++;
      if (current.target === "yes" && retired.target === "yes") gainsRetained++;
      if (
        current.target !== "no" &&
        retired.target !== "no" &&
        (current.target === "unknown" || retired.target === "unknown")
      )
        retentionUnknown++;
      return current;
    },
    finish(): SimulationObservationMetrics {
      const retireNow = retire.result("included-accounts", included);
      return {
        included,
        targetCoverage: rate(
          "included-accounts",
          afterTarget,
          included,
          afterUnknown,
        ),
        currentUncertainty,
        retireNow,
        transitions: matrix,
        directLoss: {
          certain,
          possible,
          alreadyWithoutDirect,
          withoutDirect: {
            min: retireNow.direct.no,
            max: retireNow.direct.no + retireNow.direct.unknown,
          },
        },
        activity,
        active: {
          current: activeCurrent.result(
            "recently-active-accounts",
            activity.recentlyActive,
          ),
          retireNow: activeRetire.result(
            "recently-active-accounts",
            activity.recentlyActive,
          ),
        },
        campaign: {
          baselineTransitions,
          alreadyTarget,
          newlyQualified,
          retained,
          lost,
          netTargetChange: afterTarget - alreadyTarget,
          excluded: included - eligible - unknownEligibility,
          unknownEligibility,
          campaignSuccess: rate(
            "known-initially-eligible-source-accounts",
            eligibleGained,
            eligible,
            eligibleUnknown,
          ),
          gainsRetainedUnderRefusal: rate(
            "known-initially-eligible-source-accounts",
            gainsRetained,
            eligible,
            retentionUnknown,
          ),
          allInitiallySourceBearing: rate(
            "known-initially-source-bearing-accounts",
            eligibleGained,
            sourceBearing,
            allSourceUnknown,
          ),
        },
        targetPaths,
        sources,
        alternatives,
        qualifyingVerification:
          sourceClass === "authorized-export"
            ? { ...qualifyingVerification, authorizedExportPaths }
            : qualifyingVerification,
        reasons: {
          current: results(currentReasons),
          retireNow: results(retireReasons),
        },
      };
    },
  };
}
