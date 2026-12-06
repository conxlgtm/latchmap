import { z } from "zod";
import {
  bucketIds,
  buckets,
  invalidArithmetic,
  nestedDisposition,
  reportCode,
  reportText,
  signedCount,
  statuses,
  transitions,
  uncertainty,
} from "./result-fields.ts";
import { scenario } from "./scenario.ts";
import {
  algId,
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

const dayMs = 86_400_000;
const accountCount = count.max(2_000_000);
const phaseIds = ["before-boundary", "after-boundary", "observation"] as const;
const phase = z.enum(phaseIds);
const labels = z.enum([
  "daily",
  "fixed-bin",
  "requested",
  "start",
  "horizon",
  "policy-cutoff",
  "rollout-milestone",
]);
const scenarioFields = scenario.shape;
const {
  strategy,
  defaultProfile,
  strata,
  retry,
  rollout,
  outages,
  capacity,
  granularity,
  observe,
  limits,
} = scenarioFields;
const { activity, enrollment } = defaultProfile.shape.profile.shape;
const { denominator, basisPoints } = scenarioFields.goal.shape;
const policy = z.strictObject({
  digest: sha256Hex,
  branch: z.enum(["prospective", "alternate-history"]),
  continuity: z.enum(["verified", "unverified", "mismatch"]),
});
const capabilities = z.strictObject({
  initial: sha256Hex,
  changes: z.array(z.strictObject({ at: utc, digest: sha256Hex })).max(256),
});
export const simulationAssumptionsShape = {
  defaultProfile,
  strata,
  retry,
  rollout,
  outages,
  capacity,
  granularity,
  observe,
  limits,
  capabilities,
};
export const simulationBasisShape = {
  command: z.literal("simulate"),
  schemaVersion,
  basis: z.literal("modeled"),
  populationDigest: sha256Hex,
  accounts: accountCount,
  scope: scenarioFields.scope.length(1),
  start: utc,
  endExclusive: utc,
  drawVersion: scenarioFields.drawVersion,
  modelVersion: scenarioFields.modelVersion,
};
export const simulationArmShape = { strategy, policy };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const observedDay = z.strictObject({
  day,
  observedMs: count.min(1).max(dayMs),
});
const peak = z.strictObject({ day, count: count.min(1) }).nullable();
export const progressCounts = z.strictObject({
  returns: count,
  offers: count,
  consented: count,
  created: count,
  persisted: count,
  proved: count,
  retired: count,
  censored: count,
});
const progressKeys = progressCounts.keyof().options;
const promptDay = observedDay.extend({
  returnEvents: count,
  returningAccounts: count,
  offers: count,
  promptedAccounts: count,
});
const promptWorkload = z.strictObject({
  days: z.array(promptDay).min(1).max(731),
  peaks: z.strictObject({
    returningAccounts: peak,
    promptedAccounts: peak,
    offers: peak,
  }),
});
const promptPeaks = promptWorkload.shape.peaks.keyof().options;

export const simulationFaults = z.strictObject({
  enrollmentRefusals: count,
  abandonedPrompts: count,
  localSourceLosses: count,
  registrationCommitFailures: count,
  creationFailures: count,
  proofFailures: count,
  uncommittedDeviceCreations: count,
  visibilityWaits: count,
  secondaryDeviceUnavailable: count,
  stageOutages: z
    .strictObject({
      opportunity: count.min(1),
      offer: count.min(1),
      consent: count.min(1),
      create: count.min(1),
      commit: count.min(1),
      proof: count.min(1),
      retirement: count.min(1),
      "recovery-contact": count.min(1),
      "recovery-complete": count.min(1),
    })
    .partial(),
});
const outcome = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("reached"),
    at: utc,
    phase,
    earlierUncertain: z.boolean(),
  }),
  z.strictObject({ status: z.enum(["not-reached-by-end", "unknown"]) }),
]);
const goalShape = {
  metric: scenarioFields.goal.shape.metric,
  basisPoints,
  basis: z.literal("observed-points"),
  first: outcome,
  sustained: outcome,
};
export const simulationGoal = z.strictObject(goalShape);
const replicateGoal = z.strictObject({
  ...goalShape,
  denominator,
  reason: z.literal("INCOMPLETE_ACCOUNT_ROSTER").optional(),
});

const recoveryTotals = z.strictObject({
  firstNeeds: count,
  firstContacts: count,
  repeatContacts: count,
  attempts: count,
  failedAttempts: count,
  completed: count,
  directRestored: count,
  unresolvedAtHorizon: count,
});
const recoveryAccounts = { accountsWithRecoveryModel: accountCount };
export const experimentRecovery = z.strictObject({
  ...recoveryAccounts,
  ...recoveryTotals.pick({
    firstNeeds: true,
    attempts: true,
    completed: true,
    unresolvedAtHorizon: true,
  }).shape,
});
const recoveryWorkload = z.strictObject({
  basis: z.literal("modeled"),
  ...recoveryAccounts,
  totals: recoveryTotals,
  days: z.array(observedDay.extend(recoveryTotals.shape)).min(1).max(731),
  peaks: z.strictObject({ firstContacts: peak, attempts: peak }),
  capacity: capacity
    .unwrap()
    .extend({
      days: z
        .array(
          observedDay.extend({
            coverage: z.enum(["complete-utc-day", "partial-utc-day"]),
            starting: count,
            arrivals: count,
            capacity: count,
            served: count,
            carryover: count,
          }),
        )
        .min(1)
        .max(731),
    })
    .optional(),
});
const recoveryKeys = recoveryTotals.keyof().options;
const recoveryPeaks = recoveryWorkload.shape.peaks.keyof().options;

function rate<B extends string>(basis: B) {
  return z
    .strictObject({
      basis: z.literal(basis),
      numerator: count,
      denominator: count,
      unknownOutcomes: count,
      reason: z.literal("zero-denominator").nullable(),
    })
    .superRefine((value, ctx) => {
      if (value.numerator + value.unknownOutcomes > value.denominator)
        invalidArithmetic(ctx, ["denominator"]);
      if ((value.reason === "zero-denominator") !== (value.denominator === 0))
        invalidArithmetic(ctx, ["reason"]);
    });
}
const includedRate = rate("included-accounts");
const eligibleRate = rate("known-initially-eligible-source-accounts");
const accessShape = { buckets, direct: statuses, recovery: statuses };
const access = z.strictObject({ ...accessShape, uncertainty });
const activeAccess = access.extend({
  targetCoverage: rate("recently-active-accounts"),
});
const reasons = z.array(
  z.strictObject({
    code: reportCode,
    status: z.enum(["no", "unknown"]),
    accounts: count.min(1),
  }),
);
const bounds = z.strictObject({ min: count, max: count });
const continuation = rollout.element.options[2].shape.continuation;
const wave = z.strictObject({
  at: utc,
  stratum: alias,
  action: z.enum(["expand", "hold", "resume"]),
  basisPoints,
  pausePrompts: z.boolean(),
  continuation: continuation.optional(),
  stratumAccounts: accountCount,
  admittedAccounts: accountCount,
  threshold: z.strictObject({
    ...scenarioFields.goal.shape,
    numerator: count,
    total: count,
    result: z.enum(["met", "not-met", "not-applicable"]),
  }),
});
const view = z.strictObject({
  at: utc,
  evaluatesAt: utc,
  phase,
  labels: z.array(labels).min(1).max(labels.options.length),
  ...accessShape,
  pendingProof: count,
  sessionImpact: z.strictObject({
    unaffected: count,
    blocked: count,
    review: count,
    expired: count,
    accountsWithoutInventory: count,
  }),
  metrics: z.strictObject({
    included: accountCount,
    targetCoverage: includedRate,
    currentUncertainty: uncertainty,
    retireNow: access.extend({ targetCoverage: includedRate }),
    transitions,
    directLoss: z.strictObject({
      certain: count,
      possible: count,
      alreadyWithoutDirect: count,
      withoutDirect: bounds,
    }),
    activity: z.strictObject({
      recentlyActive: count,
      dormant: count,
      unknown: count,
      device: z.strictObject({
        supported: count,
        unsupported: count,
        unknown: count,
      }),
    }),
    active: z.strictObject({ current: activeAccess, retireNow: activeAccess }),
    campaign: z.strictObject({
      baselineTransitions: transitions,
      alreadyTarget: count,
      newlyQualified: count,
      retained: count,
      lost: count,
      netTargetChange: signedCount,
      excluded: count,
      unknownEligibility: count,
      campaignSuccess: eligibleRate,
      gainsRetainedUnderRefusal: eligibleRate,
      allInitiallySourceBearing: rate(
        "known-initially-source-bearing-accounts",
      ),
    }),
    targetPaths: z.strictObject({
      existing: count,
      modeledReplacements: count,
      both: count,
      accountsWithFirstNewProof: count,
      mappedReplacementRows: count,
      distinctMappedSources: count,
    }),
    sources: z.strictObject({
      registered: count,
      allowedByPolicy: statuses,
      reachability: statuses,
      lastProofAge: z.strictObject({
        withinDay: count,
        withinWindow: count,
        older: count,
        unknown: count,
      }),
      accountsWithUnknownLineage: count,
      solelyDependent: count,
      uncertainDependence: count,
    }),
    alternatives: z.strictObject({
      confirmedAccounts: count,
      onlyConfirmedDirect: count,
      recoveryEligibleAccounts: count,
    }),
    qualifyingVerification: z.strictObject({
      importedSyntheticPaths: count,
      modeledPaths: count,
      authorizedExportPaths: count.optional(),
    }),
    reasons: z.strictObject({ current: reasons, retireNow: reasons }),
  }),
  progress: progressCounts,
});
const replicate = z.strictObject({
  replicate: count.max(127),
  views: z.array(view).min(1).max(32_768),
  waves: z.array(wave).max(4096),
  firstFailedWave: count.nullable(),
  counts: progressCounts,
  activity: promptWorkload,
  goal: replicateGoal,
  faults: simulationFaults,
  recoveryWorkload: recoveryWorkload.optional(),
});

const marginal = z.strictObject({ id: alias, accounts: accountCount });
const populationAllocation = z.strictObject({
  kind: z.literal("assumed-pair-overlap"),
  marginalsDigest: sha256Hex,
  reportedSource: z.enum(["synthetic", "authorized-aggregate"]),
  left: marginal,
  right: marginal,
  relation: z.enum(["unmeasured", "declared-disjoint"]),
  bounds,
  overlap: accountCount,
  counts: z.strictObject({
    both: count,
    "left-only": count,
    "right-only": count,
    neither: count,
  }),
});
const reportShape = {
  ...simulationBasisShape,
  kind: z.literal("simulation"),
  scenario: alias,
  scenarioDigest: sha256Hex,
  strategy: z.enum(strategy.options.map(({ shape }) => shape.kind.value)),
  policy,
  seed: scenarioFields.seed,
  replicates: z.array(replicate).min(1).max(128),
};
const analysisShape = {
  snapshot: utc,
  activeWindowMs: z.literal(30 * dayMs),
  refusal: z.array(algId),
  sampling: z.literal("reported-observations"),
};
const syntheticShape = {
  ...reportShape,
  sourceClass: z.literal("synthetic"),
  analysis: z.strictObject({
    ...analysisShape,
    populationAllocation: populationAllocation.optional(),
  }),
};
const exampleEnrollment = z.discriminatedUnion("mode", [
  enrollment.options[0],
  enrollment.options[1].pick({
    mode: true,
    compatibleBps: true,
    consentBps: true,
    createBps: true,
    commitBps: true,
    proveBps: true,
    proofDelaySeconds: true,
    visibilityDelaySeconds: true,
    coexistence: true,
  }),
]);
const exampleSchema = z.strictObject({
  ...syntheticShape,
  example: z.enum(["deadline", "emergency"]),
  boundary: z.strictObject({ kind: z.enum(["planned", "emergency"]), at: utc }),
  assumptions: z.strictObject({
    calibration: z.literal("none"),
    profiles: z
      .array(
        z.strictObject({
          id: alias,
          return: activity,
          enrollment: exampleEnrollment,
          recovery: z.enum(["disabled", "enabled"]),
        }),
      )
      .min(1)
      .max(257),
  }),
});
const receipt = {
  historyAnchor: z.enum(["not-supplied", "verified-operator-input"]),
};
const expandedInventoryDigest = z.strictObject({
  role: z.literal("expanded-inventory"),
  sha256: sha256Hex,
});
const assumptionsShape = {
  ...simulationAssumptionsShape,
  strategy,
  preWindow: scenarioFields.preWindow,
};
const syntheticSchema = z.strictObject({
  ...syntheticShape,
  inputReceipt: z.strictObject({
    ...receipt,
    population: z.enum(["lazy-synthetic", "expanded-synthetic"]),
    overrides: z.array(expandedInventoryDigest).max(1),
  }),
  assumptions: z.strictObject({
    ...assumptionsShape,
    calibration: z.literal("illustrative"),
  }),
});
const frozenSchema = z.strictObject({
  ...reportShape,
  sourceClass: z.enum(["synthetic", "authorized-export"]),
  analysis: z.strictObject(analysisShape),
  population: z.strictObject({
    included: accountCount,
    declared: count.nullable(),
    omitted: count.nullable(),
    coverage,
  }),
  inputReceipt: z.strictObject({
    ...receipt,
    population: z.literal("frozen-inventory"),
    overrides: z.array(expandedInventoryDigest).max(0),
  }),
  providerRequests: z
    .array(
      z.strictObject({
        code: z.enum([
          "account-roster",
          "credential-mapping",
          "qualifying-sign-in",
          "alternative-methods",
          "approved-recovery",
        ]),
        question: reportText,
      }),
    )
    .min(1)
    .max(5)
    .optional(),
  assumptions: z.strictObject({
    ...assumptionsShape,
    calibration: z.literal("frozen-snapshot"),
  }),
});

type Path = (string | number)[];
type Recheck = (path: Path, valid: boolean) => void;
type View = z.infer<typeof view>;
type Access = z.infer<typeof access>;
type TimelineGoal = z.infer<typeof replicateGoal>;
type Simulation =
  | z.infer<typeof exampleSchema>
  | z.infer<typeof syntheticSchema>
  | z.infer<typeof frozenSchema>;

export function sumCounts(record: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const key in record) total += record[key] ?? 0;
  return total;
}

function checkAccess(
  a: Omit<Access, "uncertainty">,
  u: Access["uncertainty"],
  total: number,
  target: { numerator: number; denominator: number; unknownOutcomes: number },
  check: Recheck,
) {
  const { buckets: b, direct, recovery } = a;
  check(["buckets"], sumCounts(b) === total);
  check(
    ["direct"],
    sumCounts(direct) === total &&
      direct.yes === b.T + b.O &&
      direct.no === b.R + b.N + u.recoveryOnly,
  );
  check(
    ["recovery"],
    sumCounts(recovery) === total &&
      recovery.yes >= b.R &&
      recovery.no >= b.N &&
      recovery.unknown >= u.both + u.recoveryOnly &&
      recovery.unknown <= total - b.R - b.N - u.directOnly,
  );
  check(
    ["uncertainty"],
    sumCounts(u) === b.U && direct.unknown === u.directOnly + u.both,
  );
  check(
    ["targetCoverage"],
    target.numerator === b.T &&
      target.denominator === total &&
      target.unknownOutcomes <= b.O + direct.unknown,
  );
}

function checkView(
  v: View,
  accounts: number,
  authorized: boolean,
  initial: View,
  check: Recheck,
) {
  const m = v.metrics;
  const retired = m.retireNow;
  checkAccess(
    v,
    m.currentUncertainty,
    accounts,
    m.targetCoverage,
    (path, valid) =>
      check(
        path[0] === "targetCoverage"
          ? ["metrics", ...path]
          : path[0] === "uncertainty"
            ? ["metrics", "currentUncertainty"]
            : path,
        valid,
      ),
  );
  check(
    ["sessionImpact", "accountsWithoutInventory"],
    v.sessionImpact.accountsWithoutInventory <= accounts,
  );
  check(["metrics", "included"], m.included === accounts);
  checkAccess(
    retired,
    retired.uncertainty,
    accounts,
    retired.targetCoverage,
    (path, valid) => check(["metrics", "retireNow", ...path], valid),
  );
  const { recentlyActive, dormant, unknown, device } = m.activity;
  check(
    ["metrics", "activity"],
    recentlyActive + dormant + unknown === accounts &&
      sumCounts(device) === accounts,
  );
  for (const [role, all] of [
    ["current", v],
    ["retireNow", retired],
  ] as const) {
    const subset = m.active[role];
    checkAccess(
      subset,
      subset.uncertainty,
      recentlyActive,
      subset.targetCoverage,
      (path, valid) => check(["metrics", "active", role, ...path], valid),
    );
    const fullRate =
      role === "current" ? m.targetCoverage : retired.targetCoverage;
    check(
      ["metrics", "active", role],
      bucketIds.every((id) => subset.buckets[id] <= all.buckets[id]) &&
        (["yes", "no", "unknown"] as const).every(
          (id) =>
            subset.direct[id] <= all.direct[id] &&
            subset.recovery[id] <= all.recovery[id],
        ) &&
        subset.targetCoverage.unknownOutcomes <= fullRate.unknownOutcomes &&
        fullRate.unknownOutcomes - subset.targetCoverage.unknownOutcomes <=
          accounts - recentlyActive,
    );
  }
  const c = m.campaign;
  for (const id of bucketIds) {
    let retireColumn = 0;
    let baselineColumn = 0;
    for (const from of bucketIds) {
      retireColumn += m.transitions[from][id];
      baselineColumn += c.baselineTransitions[from][id];
    }
    check(
      ["metrics", "transitions", id],
      sumCounts(m.transitions[id]) === v.buckets[id] &&
        retireColumn === retired.buckets[id],
    );
    check(
      ["metrics", "campaign", "baselineTransitions", id],
      baselineColumn === v.buckets[id] &&
        sumCounts(c.baselineTransitions[id]) ===
          sumCounts(initial.metrics.campaign.baselineTransitions[id]),
    );
  }
  const { certain, possible, alreadyWithoutDirect, withoutDirect } =
    m.directLoss;
  check(
    ["metrics", "directLoss"],
    alreadyWithoutDirect === v.direct.no &&
      certain <= v.direct.yes &&
      certain <= retired.direct.no &&
      certain + possible <=
        Math.min(accounts - v.direct.no, accounts - retired.direct.yes) &&
      withoutDirect.min === retired.direct.no &&
      withoutDirect.max === retired.direct.no + retired.direct.unknown,
  );
  const {
    sources,
    alternatives,
    targetPaths: t,
    qualifyingVerification: q,
  } = m;
  check(
    ["metrics", "sources"],
    sumCounts(sources.allowedByPolicy) === sources.registered &&
      sumCounts(sources.reachability) === sources.registered &&
      sumCounts(sources.lastProofAge) === sources.registered &&
      sources.accountsWithUnknownLineage <=
        Math.min(accounts, sources.registered) &&
      sources.solelyDependent === certain &&
      sources.uncertainDependence === possible,
  );
  check(
    ["metrics", "alternatives"],
    alternatives.onlyConfirmedDirect <= alternatives.confirmedAccounts &&
      alternatives.confirmedAccounts <= v.direct.yes &&
      alternatives.recoveryEligibleAccounts === v.recovery.yes,
  );
  check(
    ["metrics", "targetPaths"],
    t.both <= Math.min(t.existing, t.modeledReplacements) &&
      t.existing + t.modeledReplacements - t.both === v.buckets.T &&
      t.accountsWithFirstNewProof <= Math.min(accounts, v.progress.proved) &&
      t.distinctMappedSources <= t.mappedReplacementRows &&
      t.modeledReplacements <= t.mappedReplacementRows,
  );
  check(
    ["metrics", "qualifyingVerification"],
    authorized
      ? q.authorizedExportPaths !== undefined && q.importedSyntheticPaths === 0
      : q.authorizedExportPaths === undefined,
  );
  check(
    ["metrics", "campaign"],
    c.alreadyTarget === sumCounts(c.baselineTransitions.T) &&
      c.retained === c.baselineTransitions.T.T &&
      c.lost <= c.alreadyTarget - c.retained &&
      c.newlyQualified <= v.buckets.T - c.retained &&
      c.netTargetChange === v.buckets.T - c.alreadyTarget,
  );
  const success = c.campaignSuccess;
  const gains = c.gainsRetainedUnderRefusal;
  const sourceBearing = c.allInitiallySourceBearing;
  check(
    ["metrics", "campaign", "campaignSuccess"],
    c.excluded + c.unknownEligibility + success.denominator === accounts &&
      success.numerator <= c.newlyQualified &&
      c.excluded >= c.alreadyTarget &&
      c.unknownEligibility === initial.metrics.campaign.unknownEligibility &&
      c.excluded === initial.metrics.campaign.excluded,
  );
  check(
    ["metrics", "campaign", "gainsRetainedUnderRefusal"],
    gains.denominator === success.denominator &&
      gains.numerator <= Math.min(success.numerator, retired.buckets.T),
  );
  check(
    ["metrics", "campaign", "allInitiallySourceBearing"],
    sourceBearing.numerator === success.numerator &&
      sourceBearing.denominator >= success.denominator &&
      sourceBearing.denominator <= accounts &&
      sourceBearing.denominator ===
        initial.metrics.campaign.allInitiallySourceBearing.denominator,
  );
  for (const role of ["current", "retireNow"] as const) {
    const seen = new Set<string>();
    for (const [i, r] of m.reasons[role].entries()) {
      const key = `${r.status}:${r.code}`;
      check(
        ["metrics", "reasons", role, i],
        r.accounts <= accounts && !seen.has(key),
      );
      seen.add(key);
    }
  }
}

function order(
  a: { at: string; phase: z.infer<typeof phase> },
  b: typeof a,
): number {
  return a.at < b.at
    ? -1
    : a.at > b.at
      ? 1
      : phaseIds.indexOf(a.phase) - phaseIds.indexOf(b.phase);
}

function checkGoal(
  g: TimelineGoal,
  views: View[],
  incomplete: boolean,
  check: Recheck,
) {
  check(["reason"], (g.reason !== undefined) === incomplete);
  if (incomplete) {
    check(["first"], g.first.status === "unknown");
    check(["sustained"], g.sustained.status === "unknown");
    return;
  }
  let first: View | undefined;
  let sustained: View | undefined;
  let earlierUnknown = false;
  let unknownSinceFailure = false;
  let lastUnknown = false;
  for (const sample of views) {
    const { numerator, denominator, unknownOutcomes } =
      sample.metrics.targetCoverage;
    const required = denominator * g.basisPoints;
    if (denominator !== 0 && numerator * 10_000 >= required) {
      first ??= sample;
      sustained ??= sample;
      lastUnknown = false;
    } else {
      sustained = undefined;
      lastUnknown =
        denominator === 0 || (numerator + unknownOutcomes) * 10_000 >= required;
      if (lastUnknown && first === undefined) earlierUnknown = true;
      unknownSinceFailure = lastUnknown;
    }
  }
  function outcomeMatches(
    outcome: TimelineGoal["first"],
    reached: View | undefined,
    unknown: boolean,
  ) {
    return reached === undefined
      ? outcome.status === (unknown ? "unknown" : "not-reached-by-end")
      : outcome.status === "reached" &&
          order(outcome, reached) === 0 &&
          outcome.earlierUncertain === unknown;
  }
  check(["first"], outcomeMatches(g.first, first, earlierUnknown));
  check(
    ["sustained"],
    outcomeMatches(
      g.sustained,
      sustained,
      sustained ? unknownSinceFailure : lastUnknown,
    ),
  );
}

function checkDay(
  row: z.infer<typeof observedDay>,
  i: number,
  start: number,
  end: number,
) {
  const midnight = (Math.floor(start / dayMs) + i) * dayMs;
  return (
    row.day === new Date(midnight).toISOString().slice(0, 10) &&
    row.observedMs ===
      Math.min(end, midnight + dayMs) - Math.max(start, midnight)
  );
}

function checkPeak<K extends string>(
  rows: readonly (Record<K, number> & { day: string })[],
  key: K,
  reported: z.infer<typeof peak>,
): boolean {
  let highest = 0;
  let day: string | undefined;
  for (const row of rows) {
    if (row[key] <= highest) continue;
    highest = row[key];
    day = row.day;
  }
  return highest === 0
    ? reported === null
    : reported !== null && reported.day === day && reported.count === highest;
}

function checkWorkloads(
  rep: z.infer<typeof replicate>,
  accounts: number,
  start: number,
  end: number,
  check: Recheck,
) {
  const days = Math.ceil(end / dayMs) - Math.floor(start / dayMs);
  const prompt = rep.activity;
  check(["activity", "days"], prompt.days.length === days);
  let returns = 0;
  let offers = 0;
  for (const [i, row] of prompt.days.entries()) {
    check(
      ["activity", "days", i],
      checkDay(row, i, start, end) &&
        row.returningAccounts <= Math.min(accounts, row.returnEvents) &&
        row.promptedAccounts <= Math.min(accounts, row.offers) &&
        row.returningAccounts > 0 === row.returnEvents > 0 &&
        row.promptedAccounts > 0 === row.offers > 0,
    );
    returns += row.returnEvents;
    offers += row.offers;
  }
  check(
    ["activity", "days"],
    rep.counts.returns === returns && rep.counts.offers === offers,
  );
  for (const key of promptPeaks)
    check(
      ["activity", "peaks", key],
      checkPeak(prompt.days, key, prompt.peaks[key]),
    );
  const recovery = rep.recoveryWorkload;
  if (!recovery) return;
  const { totals, capacity } = recovery;
  check(
    ["recoveryWorkload", "accountsWithRecoveryModel"],
    recovery.accountsWithRecoveryModel <= accounts,
  );
  check(["recoveryWorkload", "days"], recovery.days.length === days);
  for (const [i, row] of recovery.days.entries()) {
    check(
      ["recoveryWorkload", "days", i],
      checkDay(row, i, start, end) &&
        (i === days - 1 || row.unresolvedAtHorizon === 0),
    );
  }
  for (const key of recoveryKeys) {
    let total = 0;
    for (const row of recovery.days) total += row[key];
    check(["recoveryWorkload", "totals", key], totals[key] === total);
  }
  check(
    ["recoveryWorkload", "totals"],
    totals.firstNeeds <= recovery.accountsWithRecoveryModel &&
      totals.firstContacts <= totals.firstNeeds &&
      totals.attempts <= totals.firstContacts + totals.repeatContacts &&
      totals.failedAttempts + totals.completed <= totals.attempts &&
      totals.completed <= totals.firstContacts &&
      totals.directRestored <= totals.firstNeeds &&
      totals.completed + totals.unresolvedAtHorizon <= totals.firstNeeds,
  );
  for (const key of recoveryPeaks)
    check(
      ["recoveryWorkload", "peaks", key],
      checkPeak(recovery.days, key, recovery.peaks[key]),
    );
  if (!capacity) return;
  let starting = capacity.initialBacklog;
  check(
    ["recoveryWorkload", "capacity", "days"],
    capacity.days.length === days,
  );
  for (const [i, row] of capacity.days.entries()) {
    const workload = recovery.days[i];
    const full = row.observedMs === dayMs;
    check(
      ["recoveryWorkload", "capacity", "days", i],
      workload !== undefined &&
        row.day === workload.day &&
        row.observedMs === workload.observedMs &&
        row.coverage === (full ? "complete-utc-day" : "partial-utc-day") &&
        row.starting === starting &&
        row.arrivals === workload.firstContacts &&
        row.capacity === (full ? capacity.casesPerDay : 0) &&
        row.served === Math.min(row.starting + row.arrivals, row.capacity) &&
        row.carryover === row.starting + row.arrivals - row.served,
    );
    starting = row.carryover;
  }
}

function checkSimulation(doc: Simulation, ctx: z.RefinementCtx) {
  const check: Recheck = (path, valid) => {
    if (!valid) invalidArithmetic(ctx, path);
  };
  const start = Date.parse(doc.start);
  const end = Date.parse(doc.endExclusive);
  if (
    end <= start ||
    end - start > 730 * dayMs ||
    doc.analysis.snapshot > doc.start
  ) {
    invalidArithmetic(ctx, ["endExclusive"]);
    return;
  }
  const frozen = "population" in doc;
  const included = doc.accounts;
  const example = "example" in doc;
  const allocation =
    "populationAllocation" in doc.analysis
      ? doc.analysis.populationAllocation
      : undefined;
  if (allocation) {
    const { left, right, bounds, overlap, counts } = allocation;
    check(
      ["analysis", "populationAllocation"],
      left.id < right.id &&
        Math.max(left.accounts, right.accounts) <= included &&
        bounds.min === Math.max(0, left.accounts + right.accounts - included) &&
        bounds.max === Math.min(left.accounts, right.accounts) &&
        overlap >= bounds.min &&
        overlap <= bounds.max &&
        (allocation.relation !== "declared-disjoint" || overlap === 0) &&
        counts.both === overlap &&
        counts["left-only"] === left.accounts - overlap &&
        counts["right-only"] === right.accounts - overlap &&
        sumCounts(counts) === included,
    );
  }
  if (frozen) {
    const { declared, omitted, coverage } = doc.population;
    check(
      ["population"],
      doc.population.included === included &&
        (declared === null
          ? omitted === null
          : omitted === declared - included &&
            (coverage !== "complete" || omitted === 0)),
    );
    const { defaultProfile, strata, outages, capacity, limits } =
      doc.assumptions;
    check(
      ["assumptions"],
      !capacity &&
        outages.length === 0 &&
        limits.replicates === 1 &&
        doc.strategy !== "opportunistic" &&
        doc.strategy !== "phased" &&
        [defaultProfile, ...strata].every(
          ({ profile }) =>
            profile.activity.kind === "never" &&
            profile.recovery.mode === "disabled" &&
            profile.enrollment.mode === "disabled" &&
            profile.independentDirectBps === 0,
        ),
    );
    if (doc.providerRequests)
      check(
        ["providerRequests"],
        new Set(doc.providerRequests.map(({ code }) => code)).size ===
          doc.providerRequests.length,
      );
  } else if (!example) {
    check(
      ["inputReceipt", "overrides"],
      doc.inputReceipt.overrides.length ===
        Number(doc.inputReceipt.population === "expanded-synthetic"),
    );
  }
  if (example) {
    check(
      ["example"],
      doc.example === "emergency"
        ? doc.strategy === "emergency" && doc.boundary.kind === "emergency"
        : doc.strategy === "deadline-driven" && doc.boundary.kind === "planned",
    );
    check(
      ["boundary", "at"],
      doc.boundary.at >= doc.start && doc.boundary.at < doc.endExclusive,
    );
  } else {
    check(
      ["assumptions", "strategy"],
      doc.assumptions.strategy.kind === doc.strategy,
    );
    check(
      ["assumptions", "preWindow"],
      (doc.assumptions.preWindow === "matchingSnapshot") ===
        (doc.analysis.snapshot === doc.start),
    );
    check(
      ["replicates"],
      doc.replicates.length === doc.assumptions.limits.replicates &&
        included <= doc.assumptions.limits.maxAccounts,
    );
  }
  const incomplete =
    frozen &&
    (doc.population.coverage !== "complete" || doc.population.omitted !== 0);
  const expectedRecovery = example
    ? doc.assumptions.profiles.some((profile) => profile.recovery === "enabled")
    : [doc.assumptions.defaultProfile, ...doc.assumptions.strata].some(
        ({ profile }) => profile.recovery.mode === "enabled",
      );
  const observations = example ? undefined : doc.assumptions.observe;
  const requested = observations ? new Set(observations) : undefined;
  if (observations)
    check(
      ["assumptions", "observe"],
      observations.every(
        (at, i) =>
          at >= doc.start &&
          at < doc.endExclusive &&
          (i === 0 || at > (observations[i - 1] ?? "")),
      ),
    );
  const expectedBins =
    example || doc.assumptions.granularity.kind !== "fixedBins"
      ? undefined
      : doc.assumptions.granularity.seconds * 1000;
  // Ordinary admission schedules are not reported as phased reviews.
  const phased =
    !example && doc.strategy === "phased" ? doc.assumptions : undefined;
  const schedule = phased?.rollout;
  const enrollmentByProfile = phased
    ? new Map(
        [phased.defaultProfile, ...phased.strata].map(({ id, profile }) => [
          id,
          profile.enrollment.mode,
        ]),
      )
    : undefined;
  for (const [i, rep] of doc.replicates.entries()) {
    const prefix: Recheck = (path, valid) =>
      check(["replicates", i, ...path], valid);
    prefix(["replicate"], rep.replicate === i);
    const reference = doc.replicates[0];
    prefix(["views"], rep.views.length === reference?.views.length);
    prefix(
      ["recoveryWorkload"],
      (rep.recoveryWorkload !== undefined) === expectedRecovery,
    );
    const cap = rep.recoveryWorkload?.capacity;
    if (!example) {
      const expected = doc.assumptions.capacity;
      prefix(
        ["recoveryWorkload", "capacity"],
        cap?.initialBacklog === expected?.initialBacklog &&
          cap?.casesPerDay === expected?.casesPerDay,
      );
    }
    const initial = rep.views[0];
    const horizon = rep.views.at(-1);
    if (!initial || !horizon) continue;
    const first = Date.parse(initial.at);
    const last = Date.parse(horizon.at);
    prefix(
      ["views"],
      first === start && last === end - 1 && horizon.phase === "observation",
    );
    const waveTimes = new Set(rep.waves.map(({ at }) => at));
    const waveViews = new Map<string, View>();
    let prior: View | undefined;
    let requestedCount = 0;
    let dailyCount = 0;
    let binCount = 0;
    for (const [j, v] of rep.views.entries()) {
      const viewCheck: Recheck = (path, valid) =>
        prefix(["views", j, ...path], valid);
      const time = Date.parse(v.at);
      const known = reference?.views[j];
      if (i > 0)
        viewCheck(
          ["labels"],
          known !== undefined &&
            known.at === v.at &&
            known.phase === v.phase &&
            known.labels.length === v.labels.length &&
            known.labels.every((label) => v.labels.includes(label)),
        );
      viewCheck(
        ["at"],
        time >= start && time < end && (!prior || order(prior, v) < 0),
      );
      viewCheck(
        ["evaluatesAt"],
        Date.parse(v.evaluatesAt) ===
          time - Number(v.phase === "before-boundary"),
      );
      const points = new Set(v.labels);
      viewCheck(["labels"], points.size === v.labels.length);
      if (v.phase === "observation") {
        const cutoff = prior?.at === v.at && prior.phase === "after-boundary";
        viewCheck(
          ["labels"],
          points.has("policy-cutoff") === cutoff &&
            points.has("start") === (time === start) &&
            points.has("horizon") === (time === end - 1) &&
            points.has("daily") === (time % dayMs === 0) &&
            points.has("rollout-milestone") === waveTimes.has(v.at),
        );
        if (requested)
          viewCheck(
            ["labels"],
            points.has("requested") === requested.has(v.at),
          );
        if (!example)
          viewCheck(
            ["labels"],
            points.has("fixed-bin") ===
              (expectedBins !== undefined &&
                (time - start) % expectedBins === 0),
          );
        if (points.has("requested")) requestedCount++;
        if (points.has("daily")) dailyCount++;
        if (points.has("fixed-bin")) binCount++;
        if (points.has("rollout-milestone")) waveViews.set(v.at, v);
      } else {
        const next = rep.views[j + 1];
        viewCheck(
          ["labels"],
          points.size === 1 &&
            points.has("policy-cutoff") &&
            next?.at === v.at &&
            (v.phase === "before-boundary"
              ? time > start && next.phase === "after-boundary"
              : next.phase === "observation" &&
                (time === start ||
                  (prior?.at === v.at && prior.phase === "before-boundary"))),
        );
      }
      viewCheck(
        ["progress"],
        progressKeys.every(
          (key) =>
            v.progress[key] >= (prior?.progress[key] ?? 0) &&
            v.progress[key] <= rep.counts[key],
        ),
      );
      checkView(
        v,
        included,
        doc.sourceClass === "authorized-export",
        initial,
        viewCheck,
      );
      prior = v;
    }
    prefix(
      ["views"],
      dailyCount === Math.ceil(end / dayMs) - Math.ceil(start / dayMs) &&
        (requested === undefined || requestedCount === requested.size) &&
        (expectedBins === undefined ||
          binCount === Math.ceil((end - start) / expectedBins)),
    );
    prefix(
      ["counts"],
      progressKeys.every(
        (key) =>
          rep.counts[key] === horizon.progress[key] &&
          (!frozen || rep.counts[key] === 0),
      ),
    );
    prefix(
      ["faults", "uncommittedDeviceCreations"],
      rep.faults.uncommittedDeviceCreations ===
        rep.counts.created - rep.counts.persisted,
    );
    checkGoal(rep.goal, rep.views, incomplete, (path, valid) =>
      prefix(["goal", ...path], valid),
    );
    checkWorkloads(rep, included, start, end, prefix);
    prefix(["waves"], rep.waves.length === (schedule?.length ?? 0));
    const previousWaves = new Map<string, (typeof rep.waves)[number]>();
    let scheduledAccounts = 0;
    for (const [j, row] of rep.waves.entries()) {
      // Profile selection does not use the replicate draw.
      if (i > 0)
        prefix(
          ["waves", j, "stratumAccounts"],
          row.stratumAccounts === reference?.waves[j]?.stratumAccounts,
        );
      const t = row.threshold;
      const sampled = waveViews.get(row.at);
      const previous = previousWaves.get(row.stratum);
      const enrollment = enrollmentByProfile?.get(row.stratum);
      if (!previous) scheduledAccounts += row.stratumAccounts;
      // The same per-account draw is used at every wave. Partial rates are not quotas.
      const eligible =
        enrollment !== undefined &&
        (row.basisPoints === 0 || enrollment === "disabled"
          ? row.admittedAccounts === 0
          : row.basisPoints !== 10_000 ||
            row.admittedAccounts === row.stratumAccounts);
      prefix(
        ["waves", j],
        row.admittedAccounts <= row.stratumAccounts &&
          row.stratumAccounts <= included &&
          eligible &&
          scheduledAccounts <= included &&
          (!previous ||
            (row.at > previous.at &&
              row.stratumAccounts === previous.stratumAccounts &&
              row.basisPoints >= previous.basisPoints &&
              row.admittedAccounts >= previous.admittedAccounts &&
              (row.basisPoints !== previous.basisPoints ||
                row.admittedAccounts === previous.admittedAccounts))) &&
          (j === 0 || (rep.waves[j - 1]?.at ?? "") <= row.at) &&
          (row.action === "resume") === (row.continuation !== undefined) &&
          (row.action === "hold" || !row.pausePrompts),
      );
      if (schedule) {
        const step = schedule[j];
        const continuation = row.continuation;
        prefix(
          ["waves", j],
          step !== undefined &&
            step.at === row.at &&
            step.stratum === row.stratum &&
            step.action === row.action &&
            (step.action === "hold"
              ? row.pausePrompts === step.pausePrompts &&
                row.basisPoints === previous?.basisPoints
              : row.basisPoints === step.basisPoints) &&
            (step.action !== "resume" ||
              (continuation?.kind === step.continuation.kind &&
                (continuation.kind !== "reviewed-schedule" ||
                  (step.continuation.kind === "reviewed-schedule" &&
                    continuation.review === step.continuation.review)))),
        );
      }
      previousWaves.set(row.stratum, row);
      prefix(
        ["waves", j, "threshold"],
        t.total === included &&
          t.numerator === sampled?.buckets.T &&
          t.basisPoints === rep.goal.basisPoints &&
          t.denominator === rep.goal.denominator &&
          t.result ===
            (included === 0
              ? "not-applicable"
              : t.numerator * 10_000 >= included * t.basisPoints
                ? "met"
                : "not-met"),
      );
    }
    if (enrollmentByProfile && previousWaves.size === enrollmentByProfile.size)
      prefix(["waves"], scheduledAccounts === included);
    const failed = rep.waves.findIndex(
      ({ threshold }) => threshold.result === "not-met",
    );
    prefix(
      ["firstFailedWave"],
      rep.firstFailedWave === (failed < 0 ? null : failed),
    );
  }
}

export function frozenHasVisibleEvidenceGap(
  doc: z.output<typeof frozenSchema>,
) {
  return (
    doc.providerRequests !== undefined ||
    doc.population.coverage !== "complete" ||
    doc.population.omitted !== 0 ||
    doc.replicates.some(({ views }) =>
      views.some(
        ({ sessionImpact, direct, recovery, metrics }) =>
          sessionImpact.accountsWithoutInventory > 0 ||
          direct.unknown > 0 ||
          recovery.unknown > 0 ||
          metrics.targetCoverage.unknownOutcomes > 0 ||
          metrics.retireNow.direct.unknown > 0 ||
          metrics.retireNow.recovery.unknown > 0 ||
          metrics.retireNow.targetCoverage.unknownOutcomes > 0,
      ),
    )
  );
}

export const simulationPayload = z
  .union([exampleSchema, syntheticSchema, frozenSchema])
  .superRefine(checkSimulation);
export const frozenSimulationReport = frozenSchema
  .extend({ disposition: nestedDisposition })
  .superRefine((doc, ctx) => {
    checkSimulation(doc, ctx);
    if (
      doc.disposition.evidence === "complete" &&
      frozenHasVisibleEvidenceGap(doc)
    )
      invalidArithmetic(ctx, ["disposition", "evidence"]);
  });
