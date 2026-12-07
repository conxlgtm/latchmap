export const releaseFaults = [
  "distrust",
  "proof",
  "ownership",
  "transaction-failure",
  "unknown",
  "deduplication",
] as const;

export const replacementHistorySeed = 0x912c8d1f;

type ReleaseFault = (typeof releaseFaults)[number];
interface HistorySpan {
  readonly first: number;
  readonly count: number;
  readonly seed: number;
}

export interface WorkspaceEvidence {
  readonly files: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly inconclusive: number;
  readonly retried: number;
  readonly histories: readonly HistorySpan[];
  readonly faults: readonly ReleaseFault[];
}

declare module "vitest" {
  interface TaskMeta {
    latchmapRelease?:
      | { kind: "histories"; span: HistorySpan }
      | { kind: "fault"; fault: ReleaseFault };
  }
}

const countKeys = [
  "files",
  "passed",
  "failed",
  "skipped",
  "inconclusive",
  "retried",
] as const;
const fields = [...countKeys, "histories", "faults"] as const;
const historyFields = ["first", "count", "seed"] as const;

function exact<key extends string>(
  value: unknown,
  keys: readonly key[],
): value is Record<key, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isHistorySpan(value: unknown): value is HistorySpan {
  return (
    exact(value, historyFields) &&
    count(value.first) &&
    count(value.count) &&
    value.count > 0 &&
    value.seed === replacementHistorySeed
  );
}

function isFault(value: unknown): value is ReleaseFault {
  return releaseFaults.some((fault) => value === fault);
}

export function isWorkspaceEvidence(
  value: unknown,
): value is WorkspaceEvidence {
  return (
    exact(value, fields) &&
    countKeys.every((key) => count(value[key])) &&
    Array.isArray(value.histories) &&
    value.histories.length <= 32 &&
    value.histories.every(isHistorySpan) &&
    Array.isArray(value.faults) &&
    value.faults.length <= releaseFaults.length &&
    value.faults.every(isFault)
  );
}

export function workspacePassed(
  evidence: WorkspaceEvidence,
  minimumHistories: number,
) {
  if (
    evidence.files === 0 ||
    evidence.passed < evidence.files ||
    evidence.failed !== 0 ||
    evidence.skipped !== 0 ||
    evidence.inconclusive !== 0 ||
    evidence.retried !== 0
  )
    return false;
  let next = 0;
  for (const span of evidence.histories) {
    if (span.first !== next) return false;
    next += span.count;
    if (!Number.isSafeInteger(next)) return false;
  }
  return (
    next >= minimumHistories &&
    new Set(evidence.faults).size === releaseFaults.length
  );
}
