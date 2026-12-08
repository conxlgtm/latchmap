import {
  forecastPhaseLabels,
  forecastWorstLossText,
  reportTime,
} from "./report-labels.ts";
import type { ReportCell, SavedAggregate } from "./report-html-markup.ts";
import {
  escape,
  facts,
  list,
  paragraph,
  section,
  table,
  utcLabel,
} from "./report-html-markup.ts";

type Simulation = Extract<SavedAggregate, { kind: "simulation" }>;
type Experiment = Extract<SavedAggregate, { kind: "simulation-experiment" }>;
type Replicate = Simulation["replicates"][number];
type View = Replicate["views"][number];
type Arm = Experiment["settings"][number]["control"];
type Assumptions = Arm["assumptions"];
type Profile = Assumptions["defaultProfile"]["profile"];
type Row = readonly [ReportCell, ...ReportCell[]];

const observationLabels = {
  daily: "UTC midnight",
  "fixed-bin": "Fixed interval",
  requested: "Requested observation",
  start: "Start",
  horizon: "Forecast end",
  "policy-cutoff": "Policy change",
  "rollout-milestone": "Rollout milestone",
} as const;

const bucketLabels = [
  ["T", "Verified target"],
  ["O", "Other direct"],
  ["R", "Recovery only"],
  ["N", "No eligible method"],
  ["U", "Not enough evidence"],
] as const;

const signInMetrics = [
  ["Direct sign-in", (v: View) => v.direct.yes],
  ["No direct sign-in", (v: View) => v.direct.no],
  ["Direct sign-in unknown", (v: View) => v.direct.unknown],
] as const;

const outcomeMetrics = bucketLabels.map(
  ([key, label]) => [label, (view: View) => view.buckets[key]] as const,
);

const remainingMetrics = [
  ["Pending passkey proof", (v: View) => v.pendingProof],
  ["Solely source-dependent", (v: View) => v.metrics.sources.solelyDependent],
  [
    "Source dependence unknown",
    (v: View) => v.metrics.sources.uncertainDependence,
  ],
] as const;

function range(min: number, max: number): string | number {
  return min === max ? min : `${min} to ${max}`;
}

function percent(basisPoints: number): string {
  return `${basisPoints / 100}%`;
}

const denominatorLabels = {
  snapshotAccounts: "Snapshot accounts",
  inScopeAccounts: "In-scope accounts",
} as const;

function goalOutcome(outcome: Replicate["goal"]["first"]): string {
  if (outcome.status !== "reached")
    return outcome.status === "unknown" ? "Unknown" : "Not reached by the end";
  return `${utcLabel(outcome.at)} (${forecastPhaseLabels[outcome.phase]})${outcome.earlierUncertain ? ". Earlier observations uncertain." : ""}`;
}

function at<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  if (row === undefined) throw new TypeError("Missing validated report row");
  return row;
}

function policyChangeObservations(
  report: Simulation,
  reference: Replicate,
  changeLabel: (time: string) => string,
): string {
  function counts(point: View, index: number) {
    let min = point.direct.yes;
    let max = min;
    let unknownMin = point.direct.unknown;
    let unknownMax = unknownMin;
    for (const run of report.replicates) {
      if (run === reference) continue;
      const { yes, unknown } = at(run.views, index).direct;
      min = Math.min(min, yes);
      max = Math.max(max, yes);
      unknownMin = Math.min(unknownMin, unknown);
      unknownMax = Math.max(unknownMax, unknown);
    }
    return { direct: range(min, max), unknown: range(unknownMin, unknownMax) };
  }

  let summary = "";
  for (const [index, point] of reference.views.entries()) {
    if (point.phase !== "after-boundary") continue;
    const when = `${changeLabel(point.at).toLowerCase()} (${reportTime(point.at)})`;
    const included = point.metrics.included;
    const scope = `${included} included ${included === 1 ? "account" : "accounts"}`;
    const after = counts(point, index);
    const previous = reference.views[index - 1];
    if (previous?.phase !== "before-boundary" || previous.at !== point.at) {
      summary += paragraph(
        `At the ${when}, modeled direct sign-in is available to ${after.direct} of ${scope} just after the change. The forecast has no observation before this change.${after.unknown === 0 ? "" : ` Direct sign-in unknown just after: ${after.unknown}.`}`,
      );
      continue;
    }

    const before = counts(previous, index - 1);
    const beforeScope =
      previous.metrics.included === included
        ? scope
        : `${previous.metrics.included} included ${previous.metrics.included === 1 ? "account" : "accounts"}`;
    const change =
      previous.metrics.included === included &&
      typeof before.direct === "number" &&
      typeof after.direct === "number"
        ? before.direct === after.direct
          ? `stays at ${after.direct}`
          : `${after.direct < before.direct ? "falls" : "rises"} from ${before.direct} to ${after.direct}`
        : undefined;
    summary += paragraph(
      (change === undefined
        ? `At the ${when}, modeled direct sign-in is available to ${before.direct} of ${beforeScope} just before and ${after.direct} of ${scope} just after.`
        : `Modeled direct sign-in ${change} of ${scope} at the ${when}. The observations share a timestamp but show the counts just before and just after the change.`) +
        (before.unknown === 0 && after.unknown === 0
          ? ""
          : ` Direct sign-in unknown: ${before.unknown} just before and ${after.unknown} just after.`),
    );
  }
  return (
    summary ||
    paragraph("No saved observations mark a policy change in this forecast.")
  );
}

function simulationTimeline(report: Simulation, reference: Replicate): string {
  const strategy =
    "example" in report ? undefined : report.assumptions.strategy;
  const incident =
    strategy?.kind === "emergency"
      ? strategy.incidentAt
      : "example" in report && report.boundary.kind === "emergency"
        ? report.boundary.at
        : undefined;
  const cutoff =
    strategy?.kind === "deadline-driven"
      ? strategy.cutoff
      : "example" in report && report.boundary.kind === "planned"
        ? report.boundary.at
        : undefined;
  const changeLabel = (time: string) =>
    time === incident
      ? "Incident"
      : time === cutoff
        ? "Planned cutoff"
        : observationLabels["policy-cutoff"];
  type Metric = readonly [string, (view: View) => number];

  function observations(
    title: string,
    metrics: readonly Metric[],
    overview = false,
  ) {
    const spans = metrics.map(([, read]) => ({ read, min: 0, max: 0 }));
    function* rows(): Iterable<Row> {
      for (const [index, point] of reference.views.entries()) {
        // The saved result guarantees the same timestamp and phase grid in every replicate.
        for (const span of spans) span.min = span.max = span.read(point);
        for (const run of report.replicates) {
          if (run === reference) continue;
          const sample = at(run.views, index);
          for (const span of spans) {
            const value = span.read(sample);
            span.min = Math.min(span.min, value);
            span.max = Math.max(span.max, value);
          }
        }
        yield [
          utcLabel(point.at),
          forecastPhaseLabels[point.phase],
          ...(overview
            ? [
                point.labels
                  .map((label) =>
                    label !== "policy-cutoff"
                      ? observationLabels[label]
                      : changeLabel(point.at),
                  )
                  .join(", "),
                point.metrics.included,
              ]
            : []),
          ...spans.map(({ min, max }) => range(min, max)),
        ];
      }
    }
    const columns = [
      "Time (UTC)",
      "Phase",
      ...(overview ? ["Milestones", "Included accounts"] : []),
      ...metrics.map(([label]) => label),
    ];
    const numericStart = overview ? 3 : 2;
    return table(
      title,
      columns,
      rows(),
      columns.slice(numericStart).map((_, i) => i + numericStart),
    );
  }

  const repeats = report.replicates.length;
  return (
    policyChangeObservations(report, reference, changeLabel) +
    paragraph(forecastWorstLossText(report)) +
    paragraph(
      (repeats === 1
        ? ""
        : `Ranges show the minimum and maximum counts across ${repeats} modeled replicates. They do not measure confidence about real users. `) +
        "Counts apply only to saved observations, not the time between them.",
    ) +
    observations("Modeled access counts by observation", signInMetrics, true) +
    observations("Modeled paths for the same observations", outcomeMetrics) +
    observations(
      "Proof and source dependence for the same observations",
      remainingMetrics,
    )
  );
}

function simulationGoals(
  report: Simulation,
  goal: Replicate["goal"],
  id: string,
): string {
  let first = 0;
  let sustained = 0;
  function* rows(): Iterable<Row> {
    for (const run of report.replicates) {
      if (run.goal.first.status === "reached") first++;
      if (run.goal.sustained.status === "reached") sustained++;
      yield [
        run.replicate,
        goalOutcome(run.goal.first),
        goalOutcome(run.goal.sustained),
      ];
    }
  }
  const outcomes = table(
    "Goal outcomes by replicate",
    ["Replicate", "First met", "Stayed met through forecast end"],
    rows(),
  );
  return section(
    `${id}-goal`,
    "Target coverage goal",
    facts([
      ["Target coverage", percent(goal.basisPoints)],
      ["Goal denominator", denominatorLabels[goal.denominator]],
      ["First met", `${first} of ${report.replicates.length} replicates`],
      [
        "Stayed met through forecast end",
        `${sustained} of ${report.replicates.length} replicates`,
      ],
    ]) +
      paragraph("Goal dates use saved observations only.") +
      (goal.reason
        ? paragraph(
            "The account roster is incomplete. The goal outcome is unknown.",
          )
        : "") +
      outcomes,
    "h3",
  );
}

function simulationWaves(
  report: Simulation,
  reference: Replicate,
  id: string,
): string {
  if (reference.waves.length === 0) return "";
  function* rows(): Iterable<Row> {
    for (const [index, wave] of reference.waves.entries()) {
      let admittedMin = wave.admittedAccounts;
      let admittedMax = admittedMin;
      let targetMin = wave.threshold.numerator;
      let targetMax = targetMin;
      let notMet = 0;
      let firstFailed = 0;
      for (const run of report.replicates) {
        const entry = at(run.waves, index);
        admittedMin = Math.min(admittedMin, entry.admittedAccounts);
        admittedMax = Math.max(admittedMax, entry.admittedAccounts);
        targetMin = Math.min(targetMin, entry.threshold.numerator);
        targetMax = Math.max(targetMax, entry.threshold.numerator);
        if (entry.threshold.result === "not-met") notMet++;
        if (run.firstFailedWave === index) firstFailed++;
      }
      yield [
        index + 1,
        `${range(admittedMin, admittedMax)} of ${wave.stratumAccounts}`,
        `${range(targetMin, targetMax)} of ${wave.threshold.total}`,
        wave.threshold.result === "not-applicable"
          ? "Not applicable"
          : `${notMet} of ${report.replicates.length} below target`,
        firstFailed,
      ];
    }
  }
  return section(
    `${id}-waves`,
    "Rollout reviews",
    table(
      "Scheduled rollout",
      [
        "Wave",
        "Time (UTC)",
        "Stratum",
        "Action",
        "Prompts paused",
        "Continuation",
      ],
      reference.waves.map((wave, index) => [
        index + 1,
        utcLabel(wave.at),
        wave.stratum,
        wave.action,
        wave.pausePrompts ? "Yes" : "No",
        wave.continuation?.kind === "reviewed-schedule"
          ? `Reviewed schedule: ${wave.continuation.review}`
          : wave.continuation
            ? "Counterfactual"
            : "Not applicable",
      ]),
    ) +
      table(
        "Rollout review results",
        [
          "Wave",
          "Admitted accounts",
          "Verified target accounts",
          "Review result",
          "First failed review (replicates)",
        ],
        rows(),
        [1, 2, 4],
      ),
    "h3",
  );
}

function simulationRecovery(
  report: Simulation,
  reference: Replicate,
  id: string,
): string {
  const workload = reference.recoveryWorkload;
  if (!workload) return "";
  type Workload = NonNullable<Replicate["recoveryWorkload"]>;
  const peakLabel = (peak: Workload["peaks"]["attempts"], unit: string) =>
    peak ? `${peak.count} ${unit} on ${peak.day} UTC` : "None";
  function* rows(totalsOnly: boolean): Iterable<Row> {
    for (const run of report.replicates) {
      if (!run.recoveryWorkload)
        throw new TypeError("Missing validated recovery workload");
      const { totals, peaks, accountsWithRecoveryModel, capacity } =
        run.recoveryWorkload;
      yield totalsOnly
        ? [
            run.replicate,
            accountsWithRecoveryModel,
            totals.firstNeeds,
            totals.firstContacts,
            totals.repeatContacts,
            totals.attempts,
            totals.completed,
            totals.unresolvedAtHorizon,
          ]
        : [
            run.replicate,
            peakLabel(peaks.firstContacts, "first contacts"),
            peakLabel(peaks.attempts, "attempts"),
            capacity?.days.at(-1)?.carryover ?? "Not modeled",
          ];
    }
  }
  const capacity = workload.capacity;
  return section(
    `${id}-recovery`,
    "Modeled recovery workload",
    (capacity
      ? facts([
          [
            "Queue capacity per complete UTC day",
            `${capacity.casesPerDay} recovery cases`,
          ],
          ["Initial backlog", `${capacity.initialBacklog} recovery cases`],
        ]) +
        paragraph(
          "The queue serves no cases on partial UTC days. Cases served and modeled recovery completions are separate measures.",
        )
      : "") +
      table(
        "Recovery demand and results by replicate",
        [
          "Replicate",
          "Accounts with recovery model",
          "Accounts needing recovery",
          "First contacts (unique arrivals)",
          "Repeat contacts",
          "Attempts",
          "Completions",
          "Unresolved accounts at forecast end",
        ],
        rows(true),
        [1, 2, 3, 4, 5, 6, 7],
      ) +
      table(
        "Recovery peaks and queue by replicate",
        [
          "Replicate",
          "Peak first contacts",
          "Peak attempts",
          "Queue at forecast end (cases)",
        ],
        rows(false),
        [3],
      ),
    "h3",
  );
}

function strategyFacts(strategy: Arm["strategy"]): string {
  const items: [string, ReportCell][] = [["Strategy", strategy.kind]];
  if ("campaign" in strategy) items.push(["Campaign", strategy.campaign]);
  if (strategy.kind === "deadline-driven") {
    items.push(
      ["Planned cutoff", utcLabel(strategy.cutoff)],
      ["Late enrollment", strategy.lateEnrollment],
    );
  } else if (strategy.kind === "emergency") {
    items.push(
      ["Incident time", utcLabel(strategy.incidentAt)],
      ["Replacement", strategy.replacement],
    );
  }
  return facts(items);
}

function activityLabel(activity: Profile["activity"]): string {
  switch (activity.kind) {
    case "never":
      return "No modeled returns";
    case "oneOpportunity":
      return `${percent(activity.returnBps)} at ${utcLabel(activity.opportunityAt)}`;
    case "schedule":
      return `${percent(activity.returnBps)} per scheduled opportunity (${activity.opportunities.length} opportunities)`;
    case "perDay":
      return `${percent(activity.dailyReturnBps)} per day from ${utcLabel(activity.start)} to ${utcLabel(activity.endExclusive)} (end excluded)`;
  }
}

function enrollmentLabel(
  enrollment:
    | Profile["enrollment"]
    | Extract<
        Simulation,
        { example: string }
      >["assumptions"]["profiles"][number]["enrollment"],
): string {
  if (enrollment.mode === "disabled") return "Disabled";
  return `Compatibility ${percent(enrollment.compatibleBps)}, consent ${percent(enrollment.consentBps)}, creation ${percent(enrollment.createBps)}, commit ${percent(enrollment.commitBps)}, proof ${percent(enrollment.proveBps)}. Proof delay ${enrollment.proofDelaySeconds} s. Visibility delay ${enrollment.visibilityDelaySeconds} s. Coexistence: ${enrollment.coexistence === "capabilities" ? "uses capability evidence" : "assumed"}`;
}

function recoveryLabel(recovery: Profile["recovery"]): string {
  if (recovery.mode === "disabled") return "Disabled";
  return `Eligibility ${percent(recovery.eligibleBps)}, contact ${percent(recovery.contactBps)}, completion ${percent(recovery.completeBps)}. Contact delay ${recovery.contactDelaySeconds} s. Completion delay ${recovery.completionDelaySeconds} s`;
}

function retryLabel(retry: Assumptions["retry"]["enrollment"]): string {
  return retry.mode === "disabled"
    ? "Disabled"
    : `${retry.maxAttempts} attempts maximum. ${retry.cooldownSeconds} s between attempts.`;
}

function assumptionsDetails(assumptions: Assumptions): string {
  const {
    defaultProfile,
    strata,
    retry,
    outages,
    capacity,
    capabilities,
    granularity,
  } = assumptions;
  function profileRow({ id, profile }: Assumptions["defaultProfile"]): Row {
    return [
      id,
      `Returns: ${activityLabel(profile.activity)}. Enrollment: ${enrollmentLabel(profile.enrollment)}. Recovery: ${recoveryLabel(profile.recovery)}. Independent direct sign-in rate: ${percent(profile.independentDirectBps)}.`,
    ];
  }
  return (
    facts([
      ["Default profile", defaultProfile.id],
      ["Enrollment retries", retryLabel(retry.enrollment)],
      ["Recovery retries", retryLabel(retry.recovery)],
      [
        "Observation grid",
        granularity.kind === "fixedBins"
          ? `Fixed intervals of ${granularity.seconds} s`
          : "Saved observations",
      ],
      ["Capability evidence changes", capabilities.changes.length],
      ["Shared outages", outages.length],
      ...(capacity
        ? ([
            [
              "Recovery capacity",
              `${capacity.casesPerDay} cases per complete UTC day`,
            ],
            ["Initial recovery backlog", `${capacity.initialBacklog} cases`],
          ] as const)
        : []),
    ]) +
    table(
      "Activity, enrollment, and recovery assumptions",
      ["Profile", "Model assumptions"],
      [profileRow(defaultProfile), ...strata.map(profileRow)],
    ) +
    (outages.length
      ? table(
          "Modeled outages (end excluded)",
          ["Outage", "Affected stage", "Strata", "Start (UTC)", "End (UTC)"],
          outages.map(
            ({ id, affected, strata, start, endExclusive }) =>
              [
                id,
                affected,
                strata.join(", "),
                utcLabel(start),
                utcLabel(endExclusive),
              ] as const,
          ),
        )
      : "")
  );
}

function simulationAssumptions(report: Simulation, id: string): string {
  if ("example" in report) {
    return section(
      `${id}-assumptions`,
      "Model assumptions",
      paragraph(
        "This example uses synthetic accounts and uncalibrated assumptions.",
      ) +
        facts([
          ["Strategy", report.strategy],
          [
            report.boundary.kind === "emergency"
              ? "Incident time"
              : "Planned cutoff",
            utcLabel(report.boundary.at),
          ],
        ]) +
        table(
          "Example profiles",
          ["Profile", "Returns", "Enrollment", "Recovery"],
          report.assumptions.profiles.map(
            (profile) =>
              [
                profile.id,
                activityLabel(profile.return),
                enrollmentLabel(profile.enrollment),
                profile.recovery,
              ] as const,
          ),
        ),
      "h3",
    );
  }
  const allocation =
    "populationAllocation" in report.analysis
      ? report.analysis.populationAllocation
      : undefined;
  return section(
    `${id}-assumptions`,
    "Model assumptions",
    ("population" in report
      ? paragraph(
          "The model holds the inventory fixed. It does not simulate returns, enrollment, or recovery work.",
        ) +
        facts([
          ["Inventory coverage", report.population.coverage],
          ["Accounts declared", report.population.declared],
          ["Accounts omitted", report.population.omitted],
        ])
      : paragraph(
          "The model uses illustrative assumptions, not rates measured on real users.",
        )) +
      strategyFacts(report.assumptions.strategy) +
      (report.assumptions.preWindow === "frozenPopulation"
        ? paragraph(
            "The model holds the population fixed between the snapshot and the forecast start.",
          )
        : "") +
      facts([
        ["Policy branch", report.policy.branch],
        ["Policy continuity", report.policy.continuity],
      ]) +
      (allocation
        ? facts([
            [
              "Population construction",
              "Assumed overlap from aggregate counts",
            ],
            ["Assumed overlap (accounts)", allocation.overlap],
            [
              "Possible overlap (accounts)",
              range(allocation.bounds.min, allocation.bounds.max),
            ],
          ])
        : "") +
      assumptionsDetails(report.assumptions),
    "h3",
  );
}

export function simulationDetails(report: Simulation, id: string): string {
  const reference = at(report.replicates, 0);
  return section(
    id,
    "Forecast under stated assumptions",
    simulationTimeline(report, reference) +
      simulationWaves(report, reference, id) +
      simulationGoals(report, reference.goal, id) +
      simulationRecovery(report, reference, id) +
      simulationAssumptions(report, id),
  );
}

type Setting = Experiment["settings"][number];
type MemberSummary = Setting["controlSummary"];
type MemberRun = Setting["perSeed"][number]["control"];
type Across = Experiment["acrossAssumptions"]["control"];

const runLimit = {
  "event-limit": "Event limit",
  "time-limit": "Time limit",
} as const;

function memberDetails(
  role: string,
  arm: Arm,
  summary: MemberSummary,
  id: string,
): string {
  const timing = summary.goal.firstConfirmationMs;
  return section(
    id,
    `${role}: ${arm.id}`,
    facts([
      ["Requested runs", summary.requested],
      ["Completed runs", summary.completed],
      ["Missing runs", summary.missing],
      ["First met", summary.goal.reached],
      ["Not reached by the end", summary.goal.censored],
      ["Unknown goal outcome", summary.goal.unknown],
      [
        "Time to first confirmation among runs that met the goal (ms from start)",
        timing ? range(timing.min, timing.max) : "None",
      ],
    ]) +
      table(
        `${role} horizon counts among completed runs`,
        ["Access outcome", "Minimum accounts", "Maximum accounts"],
        bucketLabels.map(
          ([key, label]) =>
            [
              label,
              summary.buckets[key]?.min ?? null,
              summary.buckets[key]?.max ?? null,
            ] as const,
        ),
        [1, 2],
      ) +
      `<h4>${escape(role)} assumptions</h4>` +
      strategyFacts(arm.strategy) +
      assumptionsDetails(arm.assumptions),
    "h3",
  );
}

function experimentSetting(setting: Setting, id: string): string {
  function runRow(seed: string, role: string, run: MemberRun): Row {
    if (run.status === "missing")
      return [
        seed,
        role,
        runLimit[run.reason],
        "Not available",
        "Not available",
        "Not available",
      ];
    const recovery = run.recoveryWorkload;
    return [
      seed,
      role,
      "Complete",
      goalOutcome(run.goal.first),
      goalOutcome(run.goal.sustained),
      recovery
        ? `${recovery.firstNeeds} accounts needed recovery, ${recovery.attempts} attempts, ${recovery.completed} completions, ${recovery.unresolvedAtHorizon} unresolved accounts.`
        : "Not modeled",
    ];
  }
  function* rows(): Iterable<Row> {
    for (const run of setting.perSeed) {
      yield runRow(run.seed, "Control", run.control);
      if ("variant" in run) yield runRow(run.seed, "Variant", run.variant);
    }
  }
  const paired = setting.pairedSummary;
  return section(
    id,
    `Setting: ${setting.id}`,
    memberDetails(
      "Control",
      setting.control,
      setting.controlSummary,
      `${id}-control`,
    ) +
      (setting.variant && setting.variantSummary
        ? memberDetails(
            "Variant",
            setting.variant,
            setting.variantSummary,
            `${id}-variant`,
          )
        : "") +
      (paired
        ? facts([
            ["Requested pairs", paired.requested],
            ["Complete pairs", paired.paired],
            ["Missing pairs", paired.missing],
          ]) +
          table(
            "Paired horizon differences (variant minus control)",
            [
              "Access outcome",
              "Minimum account difference",
              "Maximum account difference",
            ],
            bucketLabels.map(
              ([key, label]) =>
                [
                  label,
                  paired.buckets[key]?.min ?? null,
                  paired.buckets[key]?.max ?? null,
                ] as const,
            ),
            [1, 2],
          )
        : "") +
      table(
        "Member run outcomes and limits",
        [
          "Seed",
          "Member",
          "Run result",
          "First met",
          "Stayed met through forecast end",
          "Recovery workload",
        ],
        rows(),
      ),
    "h3",
  );
}

function experimentAcross(label: string, across: Across, id: string): string {
  const endpoint = (
    value: { setting: string; sum: number; runs: number } | undefined,
  ) => (value ? `${value.sum} ÷ ${value.runs} (${value.setting})` : "None");
  return section(
    id,
    `${label} across assumption settings`,
    facts([
      ["Included settings", across.includedSettings.join(", ") || "None"],
    ]) +
      (across.excludedSettings.length
        ? list(
            across.excludedSettings.map(
              ({ setting, reason }) =>
                `${setting}: ${reason === "missing" ? "no completed runs" : "some runs missing"}`,
            ),
          )
        : "") +
      table(
        `${label} range of mean horizon counts across complete settings`,
        ["Access outcome", "Lowest mean (accounts)", "Highest mean (accounts)"],
        bucketLabels.map(
          ([key, outcome]) =>
            [
              outcome,
              endpoint(across.buckets[key]?.min),
              endpoint(across.buckets[key]?.max),
            ] as const,
        ),
        [1, 2],
      ),
    "h3",
  );
}

export function experimentDetails(report: Experiment, id: string): string {
  return section(
    id,
    "Forecast under stated assumptions",
    paragraph(
      "This grid uses synthetic accounts and illustrative assumptions. It saves only horizon counts and goal outcomes. A worst direct-loss bound across observations is unavailable.",
    ) +
      paragraph(
        "Member ranges use completed runs only. Paired differences use seeds with both runs complete. These ranges do not measure confidence about real users.",
      ) +
      facts([
        ["Accounts per run", report.accounts],
        [
          "Forecast end observation",
          utcLabel(new Date(Date.parse(report.endExclusive) - 1).toISOString()),
        ],
        ["Requested runs", report.runs.requested],
        ["Completed runs", report.runs.completed],
        ["Missing runs", report.runs.missing],
        ["Target coverage goal", percent(report.goal.basisPoints)],
        ["Goal denominator", denominatorLabels[report.goal.denominator]],
      ]) +
      report.settings
        .map((setting, index) =>
          experimentSetting(setting, `${id}-setting-${index + 1}`),
        )
        .join("") +
      experimentAcross(
        "Control",
        report.acrossAssumptions.control,
        `${id}-across-control`,
      ) +
      (report.acrossAssumptions.variant
        ? experimentAcross(
            "Variant",
            report.acrossAssumptions.variant,
            `${id}-across-variant`,
          )
        : ""),
  );
}
