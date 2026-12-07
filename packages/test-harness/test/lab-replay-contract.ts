export const ordinaryReplayCases = [
  "proved",
  "refused",
  "pending",
  "rollback",
  "source-loss",
] as const;
export const distrustReplayCases = [
  "distrust-independent",
  "distrust-dependent",
] as const;
export const replayCases = [
  ...ordinaryReplayCases,
  ...distrustReplayCases,
] as const;
export type ReplayCase = (typeof replayCases)[number];

export interface ReplayFacts {
  readonly direct: "yes" | "no" | "unknown";
  readonly created?: number;
  readonly persisted?: number;
  readonly proved?: number;
  readonly pending: number;
  readonly retired?: number;
  readonly sourceLosses?: number;
}

export interface ReplayObservation {
  readonly case: ReplayCase;
  readonly lane: "observed_virtual" | "observed_software";
  readonly at: string;
  readonly environment: string;
  readonly policyDigest: string;
  readonly facts: ReplayFacts;
}

export interface ReplayPrediction {
  readonly at: string;
  readonly facts: ReplayFacts;
  readonly scenarioDigest: string;
  readonly policyDigest: string;
  readonly seed: string;
  readonly modelVersion: string;
}

export interface ReplayOutcome {
  readonly observed: ReplayObservation;
  readonly modeled: ReplayPrediction;
  readonly comparison: "checkpoints" | "outcome-only";
  readonly limitation?: string;
  readonly differences: readonly (keyof ReplayFacts)[];
}

const ordinaryFields = [
  "direct",
  "created",
  "persisted",
  "proved",
  "pending",
  "retired",
  "sourceLosses",
] as const;
const distrustFields = ["direct", "pending"] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ordinary(id: ReplayCase): boolean {
  return id !== "distrust-independent" && id !== "distrust-dependent";
}

function fieldsFor(id: ReplayCase) {
  return ordinary(id) ? ordinaryFields : distrustFields;
}

function knownCase(value: unknown): value is ReplayCase {
  return replayCases.some((id) => id === value);
}

function utc(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function factsFor(id: ReplayCase, value: unknown): value is ReplayFacts {
  const fields = fieldsFor(id);
  if (!record(value) || Object.keys(value).length !== fields.length)
    return false;
  return fields.every((field) => {
    if (!Object.hasOwn(value, field)) return false;
    const item = value[field];
    return field === "direct"
      ? item === "yes" || item === "no" || item === "unknown"
      : item === 0 || item === 1;
  });
}

export function readReplayObservation(value: unknown): ReplayObservation {
  if (
    !record(value) ||
    Object.keys(value).length !== 6 ||
    !knownCase(value.case) ||
    !utc(value.at) ||
    typeof value.environment !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,191}$/u.test(value.environment) ||
    typeof value.policyDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(value.policyDigest) ||
    !factsFor(value.case, value.facts)
  )
    throw new Error("Invalid synthetic lab observation");
  const lane = ordinary(value.case) ? "observed_virtual" : "observed_software";
  if (value.lane !== lane) throw new Error("Invalid synthetic lab observation");
  return {
    case: value.case,
    lane,
    at: value.at,
    environment: value.environment,
    policyDigest: value.policyDigest,
    facts: value.facts,
  };
}

function compare(
  observed: ReplayObservation,
  modeled: ReplayPrediction,
): ReplayOutcome {
  const limitation =
    observed.case === "source-loss"
      ? "The lab rolls back a save after device loss. The model loses the source before it can authorize the save."
      : observed.case === "refused"
        ? "The lab refuses a disabled algorithm. The model freezes registration."
        : undefined;
  return {
    observed,
    modeled,
    comparison: limitation === undefined ? "checkpoints" : "outcome-only",
    ...(limitation === undefined ? {} : { limitation }),
    differences: fieldsFor(observed.case).filter(
      (field) => observed.facts[field] !== modeled.facts[field],
    ),
  };
}

export function reconcileReplay(
  values: readonly unknown[],
  predict: (id: ReplayCase) => ReplayPrediction,
): ReplayOutcome[] {
  const observations = new Map<ReplayCase, ReplayObservation>();
  for (const value of values) {
    const row = readReplayObservation(value);
    if (observations.has(row.case))
      throw new Error(`Duplicate lab case: ${row.case}`);
    observations.set(row.case, row);
  }
  return replayCases.map((id) => {
    const observed = observations.get(id);
    if (observed === undefined) throw new Error(`Missing lab case: ${id}`);
    const modeled = predict(id);
    if (!utc(modeled.at) || !factsFor(id, modeled.facts))
      throw new Error(`Incomplete model case: ${id}`);
    return compare(observed, modeled);
  });
}

export function alteredReplay(
  results: readonly ReplayOutcome[],
): ReplayOutcome[] {
  return results.map((row) => {
    if (row.observed.case !== "pending") return row;
    const { facts } = row.observed;
    return compare(
      {
        ...row.observed,
        facts: { ...facts, pending: facts.pending === 0 ? 1 : 0 },
      },
      row.modeled,
    );
  });
}
