import { drawRevision } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { compareAliases } from "./canonical.ts";
import { documentKind, validated } from "./checked.ts";
import { ContractError } from "./error.ts";
import { parseScenarioYaml } from "./scenario-yaml.ts";
import { alias, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

export function decodeScenarioYaml(
  bytes: Uint8Array,
  options: { maxBytes?: number; maxDepth?: number } = {},
): z.output<typeof scenario> {
  const input = parseScenarioYaml(bytes, options, scenarioIntegerPath);
  if (documentKind(input) !== "scenario")
    throw new ContractError("INVALID_DOCUMENT", "/kind");
  return validated(scenario, input);
}

const dayMs = 86_400_000;
const horizonDays = 730;
const maxAttempts = 20;
const maxGroups = 256;
const maxInstants = 4096;
const basisPoints = count.max(10_000);
const delay = count.min(1).max(horizonDays * 86_400);
const artifactFields = {
  file: z
    .string()
    .max(128)
    .regex(
      /^(?!(?:[Cc][Oo][Nn]|[Pp][Rr][Nn]|[Aa][Uu][Xx]|[Nn][Uu][Ll]|[Cc][Oo][Mm][1-9]|[Ll][Pp][Tt][1-9])\.)[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.json$/,
    ),
  digest: sha256Hex,
};
const artifact = z.strictObject(artifactFields);
const capabilityArtifact = z.strictObject({
  ...artifactFields,
  kind: z.enum(["registry", "capabilities"]),
});
const selectorFields = {
  rp: alias.optional(),
  cohort: alias.optional(),
  criticality: alias.optional(),
  operationalGroup: alias.optional(),
};
const profileDimensions = [
  "cohort",
  "criticality",
  "operationalGroup",
] as const;
const dimensions = ["rp", ...profileDimensions] as const;
const selector = z
  .strictObject(selectorFields)
  .refine((value) => dimensions.some((key) => value[key] !== undefined));

const activity = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("never") }),
  z.strictObject({
    kind: z.literal("oneOpportunity"),
    opportunityAt: utc,
    returnBps: basisPoints,
  }),
  z.strictObject({
    kind: z.literal("schedule"),
    opportunities: z.array(utc).min(1).max(maxInstants),
    returnBps: basisPoints,
  }),
  z.strictObject({
    kind: z.literal("perDay"),
    start: utc,
    endExclusive: utc,
    dailyReturnBps: basisPoints,
  }),
]);
const enrollment = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("disabled") }),
  z.strictObject({
    mode: z.literal("enabled"),
    compatibleBps: basisPoints,
    consentBps: basisPoints,
    createBps: basisPoints,
    commitBps: basisPoints,
    proveBps: basisPoints,
    proofDelaySeconds: delay,
    visibilityDelaySeconds: count.max(horizonDays * 86_400),
    coexistence: z.enum(["assumedGuaranteed", "capabilities"]),
    maxCapabilityAgeSeconds: delay.optional(),
    retirementConsentBps: basisPoints.optional(),
    abandonBps: basisPoints.optional(),
    commitDelaySeconds: count.max(horizonDays * 86_400).optional(),
    secondaryDeviceAvailabilityBps: basisPoints.optional(),
    unsafeCounterfactual: z
      .strictObject({ localOverwriteBps: basisPoints })
      .optional(),
  }),
]);
const recovery = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("disabled") }),
  z.strictObject({
    mode: z.literal("enabled"),
    eligibleBps: basisPoints,
    contactBps: basisPoints,
    completeBps: basisPoints,
    contactDelaySeconds: delay,
    completionDelaySeconds: delay,
  }),
]);
const profile = z.strictObject({
  activity,
  enrollment,
  recovery,
  independentDirectBps: basisPoints,
  dependence: z.literal("explicitIndependentDraws"),
});
const retry = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("disabled") }),
  z.strictObject({
    mode: z.literal("bounded"),
    maxAttempts: count.min(2).max(maxAttempts),
    cooldownSeconds: delay,
  }),
]);
const strategy = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("opportunistic"), campaign: alias }),
  z.strictObject({ kind: z.literal("phased"), campaign: alias }),
  z.strictObject({
    kind: z.literal("deadline-driven"),
    campaign: alias,
    cutoff: utc,
    lateEnrollment: z.enum(["disabled", "independent-authority"]),
  }),
  z.strictObject({
    kind: z.literal("emergency"),
    campaign: alias,
    incidentAt: utc,
    replacement: z.enum(["disabled", "independent-authority"]),
  }),
  z.strictObject({ kind: z.literal("no-change") }),
]);
const rolloutContinuation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reviewed-schedule"), review: alias }),
  z.strictObject({ kind: z.literal("counterfactual") }),
]);
const rollout = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("expand"),
    at: utc,
    stratum: alias,
    basisPoints,
  }),
  z.strictObject({
    action: z.literal("hold"),
    at: utc,
    stratum: alias,
    pausePrompts: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("resume"),
    at: utc,
    stratum: alias,
    basisPoints,
    continuation: rolloutContinuation,
  }),
]);
const capacity = z.strictObject({
  kind: z.literal("dailyBacklog"),
  unit: z.literal("recoveryCase"),
  initialBacklog: count.max(2_000_000),
  casesPerDay: count.max(2_000_000),
});
const granularity = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("observations") }),
  z.strictObject({
    kind: z.literal("fixedBins"),
    seconds: count.min(1).max(horizonDays * 86_400),
  }),
]);
const limits = z.strictObject({
  maxAccounts: count.min(1).max(2_000_000),
  maxPendingEventsPerAccount: count.min(1).max(256),
  maxExecutedEvents: count.min(1).max(250_000_000),
  maxWallSeconds: count.min(1).max(3600),
  replicates: count.min(1).max(128),
});

const scenarioWire = z.strictObject({
  kind: z.literal("scenario"),
  schemaVersion,
  id: alias,
  population: artifact.extend({
    kind: z.enum(["inventory", "provider-totals"]).optional(),
  }),
  policy: artifact,
  capabilities: capabilityArtifact,
  capabilityChanges: z
    .array(
      z.strictObject({
        at: utc,
        capabilities: capabilityArtifact,
      }),
    )
    .max(maxGroups),
  seed: alias,
  drawVersion: z.literal(drawRevision),
  modelVersion: z.literal("1"),
  scope: z.array(alias).min(1).max(maxGroups),
  snapshot: utc,
  start: utc,
  endExclusive: utc,
  preWindow: z.enum(["matchingSnapshot", "frozenPopulation"]),
  observe: z.array(utc).min(1).max(maxInstants),
  strategy,
  goal: z.strictObject({
    metric: z.literal("targetCoverage"),
    denominator: z.enum(["snapshotAccounts", "inScopeAccounts"]),
    basisPoints,
  }),
  retry: z.strictObject({ enrollment: retry, recovery: retry }),
  rollout: z.array(rollout).max(maxInstants),
  defaultProfile: z.strictObject({ id: alias, profile }),
  strata: z
    .array(
      z.strictObject({
        id: alias,
        priority: count.max(maxGroups),
        selector,
        profile,
      }),
    )
    .max(maxGroups),
  outages: z
    .array(
      z.strictObject({
        id: alias,
        kind: z.literal("sharedInterval"),
        affected: z.enum([
          "opportunity",
          "enrollment",
          "recovery",
          "offer",
          "consent",
          "create",
          "commit",
          "proof",
          "retirement",
          "recovery-contact",
          "recovery-complete",
        ]),
        strata: z
          .array(alias)
          .min(1)
          .max(maxGroups + 1),
        start: utc,
        endExclusive: utc,
      }),
    )
    .max(maxGroups),
  capacity: capacity.optional(),
  granularity,
  limits,
});

type Path = (string | number)[];
type Stratum = z.output<typeof scenarioWire>["strata"][number];

function ambiguousPriority(
  first: Stratum,
  second: Stratum,
  strata: readonly Stratum[],
  scopes: ReadonlySet<string>,
): boolean {
  const a = first.selector;
  const b = second.selector;
  if (
    first.priority !== second.priority ||
    dimensions.some(
      (key) =>
        a[key] !== undefined && b[key] !== undefined && a[key] !== b[key],
    )
  )
    return false;

  const rp = a.rp ?? b.rp;
  if (rp !== undefined && !scopes.has(rp)) return false;
  let coveredRps: Set<string> | undefined;
  for (const { priority, selector } of strata) {
    if (priority <= first.priority) continue;
    // An unconstrained profile field can avoid all narrower matches.
    if (
      profileDimensions.some(
        (key) =>
          selector[key] !== undefined && selector[key] !== (a[key] ?? b[key]),
      )
    )
      continue;
    if (selector.rp === undefined || selector.rp === rp) return false;
    if (rp === undefined && scopes.has(selector.rp)) {
      (coveredRps ??= new Set()).add(selector.rp);
      if (coveredRps.size === scopes.size) return false;
    }
  }
  return true;
}

export const scenario = scenarioWire
  .superRefine((doc, ctx) => {
    const issue = (path: Path, message = "INVALID_DOCUMENT") =>
      ctx.addIssue({ code: "custom", path, message });
    const inWindow = (at: string) => at >= doc.start && at < doc.endExclusive;
    function timeList(times: string[], path: Path) {
      let previous: string | undefined;
      for (const [i, time] of times.entries()) {
        if (!inWindow(time) || (previous !== undefined && previous >= time))
          issue([...path, i], "INVALID_CHRONOLOGY");
        previous = time;
      }
    }
    const duration = Date.parse(doc.endExclusive) - Date.parse(doc.start);
    if (doc.start < doc.snapshot) issue(["start"], "INVALID_CHRONOLOGY");
    if (duration <= 0 || duration > horizonDays * dayMs)
      issue(["endExclusive"], "INVALID_CHRONOLOGY");
    if ((doc.preWindow === "matchingSnapshot") !== (doc.start === doc.snapshot))
      issue(["preWindow"], "INVALID_CHRONOLOGY");
    timeList(doc.observe, ["observe"]);
    let previousChange = doc.start;
    for (const [i, change] of doc.capabilityChanges.entries()) {
      if (!inWindow(change.at) || change.at <= previousChange)
        issue(["capabilityChanges", i, "at"], "INVALID_CHRONOLOGY");
      previousChange = change.at;
    }
    if (
      doc.strategy.kind === "deadline-driven" &&
      !inWindow(doc.strategy.cutoff)
    )
      issue(["strategy", "cutoff"], "INVALID_CHRONOLOGY");
    if (doc.strategy.kind === "emergency" && !inWindow(doc.strategy.incidentAt))
      issue(["strategy", "incidentAt"], "INVALID_CHRONOLOGY");
    const scopes = new Set<string>();
    for (const [i, rp] of doc.scope.entries()) {
      if (scopes.has(rp)) issue(["scope", i], "DUPLICATE_SCOPE");
      scopes.add(rp);
    }
    const ids = new Set([doc.defaultProfile.id]);
    // An unmatched account uses the named default. Higher priorities win.
    let hasEnrollment = false;
    let hasRecovery = false;
    function checkProfile(value: z.output<typeof profile>, path: Path) {
      const { activity, enrollment, recovery } = value;
      hasEnrollment ||= enrollment.mode === "enabled";
      hasRecovery ||= recovery.mode === "enabled";
      if (
        enrollment.mode === "enabled" &&
        enrollment.coexistence === "capabilities" &&
        enrollment.maxCapabilityAgeSeconds === undefined
      )
        issue([...path, "enrollment", "maxCapabilityAgeSeconds"]);
      if (
        activity.kind === "oneOpportunity" &&
        !inWindow(activity.opportunityAt)
      )
        issue([...path, "activity", "opportunityAt"], "INVALID_CHRONOLOGY");
      if (activity.kind === "schedule")
        timeList(activity.opportunities, [
          ...path,
          "activity",
          "opportunities",
        ]);
      if (activity.kind === "perDay") {
        if (!inWindow(activity.start))
          issue([...path, "activity", "start"], "INVALID_CHRONOLOGY");
        const span =
          Date.parse(activity.endExclusive) - Date.parse(activity.start);
        if (
          span <= 0 ||
          span % dayMs !== 0 ||
          activity.endExclusive > doc.endExclusive
        )
          issue([...path, "activity", "endExclusive"], "INVALID_CHRONOLOGY");
      }
      if (
        activity.kind === "never" &&
        enrollment.mode === "enabled" &&
        recovery.mode === "disabled"
      )
        issue([...path, "enrollment", "mode"]);
    }
    checkProfile(doc.defaultProfile.profile, ["defaultProfile", "profile"]);
    for (const [i, stratum] of doc.strata.entries()) {
      const path: Path = ["strata", i];
      if (ids.has(stratum.id)) issue([...path, "id"], "DUPLICATE_REFERENCE");
      ids.add(stratum.id);
      if (stratum.selector.rp !== undefined && !scopes.has(stratum.selector.rp))
        issue([...path, "selector", "rp"], "UNDECLARED_RP");
      for (const [j, other] of doc.strata.entries()) {
        if (j === i) break;
        if (ambiguousPriority(stratum, other, doc.strata, scopes)) {
          issue([...path, "priority"]);
          break;
        }
      }
      checkProfile(stratum.profile, [...path, "profile"]);
    }
    if (!hasEnrollment && doc.retry.enrollment.mode !== "disabled")
      issue(["retry", "enrollment"]);
    if (!hasRecovery && doc.retry.recovery.mode !== "disabled")
      issue(["retry", "recovery"]);
    if (!hasRecovery && doc.capacity !== undefined) issue(["capacity"]);
    if (
      doc.strategy.kind === "no-change"
        ? doc.rollout.length !== 0
        : doc.rollout.length === 0
    )
      issue(["rollout"]);
    const waves = new Map<
      string,
      { at: string; basisPoints: number; held: boolean }
    >();
    let previousWave = doc.start;
    for (const [i, step] of doc.rollout.entries()) {
      const prior = waves.get(step.stratum);
      const path: Path = ["rollout", i];
      if (!ids.has(step.stratum)) issue([...path, "stratum"]);
      if (
        !inWindow(step.at) ||
        previousWave > step.at ||
        (prior && prior.at >= step.at)
      )
        issue([...path, "at"], "INVALID_CHRONOLOGY");
      previousWave = step.at;
      if (step.action === "hold") {
        if (!prior || prior.held || doc.strategy.kind !== "phased")
          issue([...path, "action"]);
        else waves.set(step.stratum, { ...prior, at: step.at, held: true });
      } else {
        if ((step.action === "resume") !== (prior?.held === true))
          issue([...path, "action"]);
        if (step.basisPoints < (prior?.basisPoints ?? 0))
          issue([...path, "basisPoints"]);
        waves.set(step.stratum, {
          at: step.at,
          basisPoints: step.basisPoints,
          held: false,
        });
      }
    }
    const outages = new Set<string>();
    for (const [i, outage] of doc.outages.entries()) {
      const path: Path = ["outages", i];
      if (outages.has(outage.id)) issue([...path, "id"], "DUPLICATE_REFERENCE");
      outages.add(outage.id);
      if (!inWindow(outage.start))
        issue([...path, "start"], "INVALID_CHRONOLOGY");
      if (
        outage.endExclusive <= outage.start ||
        outage.endExclusive > doc.endExclusive
      )
        issue([...path, "endExclusive"], "INVALID_CHRONOLOGY");
      const affected = new Set<string>();
      for (const [j, stratum] of outage.strata.entries()) {
        if (!ids.has(stratum)) issue([...path, "strata", j]);
        else if (affected.has(stratum))
          issue([...path, "strata", j], "DUPLICATE_REFERENCE");
        affected.add(stratum);
      }
    }
    if (
      doc.granularity.kind === "fixedBins" &&
      duration > doc.granularity.seconds * 1_000 * maxInstants
    )
      issue(["granularity", "seconds"]);
  })
  .overwrite((doc) => {
    doc.scope.sort(compareAliases);
    doc.strata.sort(
      (a, b) => b.priority - a.priority || compareAliases(a.id, b.id),
    );
    doc.rollout.sort(
      (a, b) =>
        compareAliases(a.at, b.at) || compareAliases(a.stratum, b.stratum),
    );
    doc.outages.sort((a, b) => compareAliases(a.id, b.id));
    for (const outage of doc.outages) outage.strata.sort(compareAliases);
    return doc;
  });

export type ScenarioDocument = z.output<typeof scenario>;

// Match complete paths and report only fixed field names and array indices.
const integerFields = [
  ["goal", "basisPoints"],
  ...Object.keys(limits.shape).map((key) => ["limits", key]),
  ["granularity", "seconds"],
  ...Object.keys(capacity.shape)
    .filter((key) => key === "initialBacklog" || key === "casesPerDay")
    .map((key) => ["capacity", key]),
  ["rollout", 0, "basisPoints"],
  ["strata", 0, "priority"],
  ...["enrollment", "recovery"].flatMap((group) =>
    ["maxAttempts", "cooldownSeconds"].map((key) => ["retry", group, key]),
  ),
  ...[
    ["defaultProfile", "profile"],
    ["strata", 0, "profile"],
  ].flatMap((prefix) => [
    [...prefix, "independentDirectBps"],
    ...["returnBps", "dailyReturnBps"].map((key) => [
      ...prefix,
      "activity",
      key,
    ]),
    ...[
      "compatibleBps",
      "consentBps",
      "createBps",
      "commitBps",
      "proveBps",
      "proofDelaySeconds",
      "visibilityDelaySeconds",
      "maxCapabilityAgeSeconds",
      "retirementConsentBps",
      "abandonBps",
      "commitDelaySeconds",
      "secondaryDeviceAvailabilityBps",
    ].map((key) => [...prefix, "enrollment", key]),
    [...prefix, "enrollment", "unsafeCounterfactual", "localOverwriteBps"],
    ...[
      "eligibleBps",
      "contactBps",
      "completeBps",
      "contactDelaySeconds",
      "completionDelaySeconds",
    ].map((key) => [...prefix, "recovery", key]),
  ]),
];

export function scenarioIntegerPath(
  path: readonly (string | number)[],
): string | undefined {
  return integerFields.some(
    (pattern) =>
      pattern.length === path.length &&
      pattern.every((part, i) =>
        part === 0 ? typeof path[i] === "number" : part === path[i],
      ),
  )
    ? `/${path.join("/")}`
    : undefined;
}
