import { compareEventOrder, type EventOrder } from "./event-order.ts";

const dayMs = 86_400_000;

export type ActivitySchedule =
  | { readonly kind: "never" }
  | {
      readonly kind: "oneOpportunity";
      readonly opportunityAt: string;
      readonly returnBps: number;
    }
  | {
      readonly kind: "schedule";
      readonly opportunities: readonly string[];
      readonly returnBps: number;
    }
  | {
      readonly kind: "perDay";
      readonly start: string;
      readonly endExclusive: string;
      readonly dailyReturnBps: number;
    };

export interface ActivityOpportunity {
  readonly atMs: number;
  readonly opportunityIndex: number;
  readonly returnBps: number;
}

/** Yield every slot in a validated activity schedule, before any return or policy decision. */
export function* opportunities(
  activity: ActivitySchedule,
): Generator<ActivityOpportunity, void> {
  switch (activity.kind) {
    case "never":
      return;
    case "oneOpportunity":
      yield {
        atMs: Date.parse(activity.opportunityAt),
        opportunityIndex: 0,
        returnBps: activity.returnBps,
      };
      return;
    case "schedule":
      for (const [opportunityIndex, at] of activity.opportunities.entries()) {
        yield {
          atMs: Date.parse(at),
          opportunityIndex,
          returnBps: activity.returnBps,
        };
      }
      return;
    case "perDay": {
      const end = Date.parse(activity.endExclusive);
      let opportunityIndex = 0;
      for (let atMs = Date.parse(activity.start); atMs < end; atMs += dayMs) {
        yield { atMs, opportunityIndex, returnBps: activity.dailyReturnBps };
        opportunityIndex++;
      }
    }
  }
}

interface ScenarioTimes {
  readonly start: string;
  readonly endExclusive: string;
  readonly observe: readonly string[];
  readonly granularity:
    | { readonly kind: "observations" }
    | { readonly kind: "fixedBins"; readonly seconds: number };
}

export type ObservationLabel =
  "daily" | "requested" | "start" | "horizon" | "policy-cutoff";

export interface ObservationPoint {
  readonly atMs: number;
  readonly evaluateAtMs: number;
  readonly phase: "before-boundary" | "after-boundary" | "observation";
  readonly labels: readonly ObservationLabel[];
}

/**
 * Pass policy boundary times as validated UTC strings. Different spellings of
 * the same millisecond share one point per phase. Normal observations merge labels.
 */
export function observationPoints(
  scenarioTimes: ScenarioTimes,
  policyBoundaryTimes: Iterable<string>,
): ObservationPoint[] {
  const { granularity } = scenarioTimes;
  const start = Date.parse(scenarioTimes.start);
  const end = Date.parse(scenarioTimes.endExclusive);
  const instants = new Map<number, ObservationLabel[]>();
  function mark(atMs: number, label: ObservationLabel) {
    if (atMs < start || atMs >= end) return;
    const labels = instants.get(atMs);
    if (labels === undefined) instants.set(atMs, [label]);
    else if (!labels.includes(label)) labels.push(label);
  }

  mark(start, "start");
  const fixed = granularity.kind === "fixedBins";
  const firstBin = fixed ? start : Math.ceil(start / dayMs) * dayMs;
  const binMs = fixed ? granularity.seconds * 1_000 : dayMs;
  for (let atMs = firstBin; atMs < end; atMs += binMs) mark(atMs, "daily");
  for (const at of scenarioTimes.observe) mark(Date.parse(at), "requested");
  mark(end - 1, "horizon");
  for (const at of policyBoundaryTimes) mark(Date.parse(at), "policy-cutoff");

  const points: ObservationPoint[] = [];
  for (const [atMs, labels] of [...instants].sort(([a], [b]) => a - b)) {
    if (labels.includes("policy-cutoff")) {
      // There is no modeled state before start.
      if (atMs > start) {
        points.push({
          atMs,
          evaluateAtMs: atMs - 1,
          phase: "before-boundary",
          labels: ["policy-cutoff"],
        });
      }
      points.push({
        atMs,
        evaluateAtMs: atMs,
        phase: "after-boundary",
        labels: ["policy-cutoff"],
      });
    }
    points.push({ atMs, evaluateAtMs: atMs, phase: "observation", labels });
  }
  return points;
}

/** Keep at most maxPending unprocessed events in account-local order. */
export class PendingEvents<T extends EventOrder> {
  readonly #events: T[] = [];
  readonly #maxPending: number;
  readonly #endExclusiveMs: number;
  #lastShifted: EventOrder | undefined;

  constructor(maxPending: number, endExclusiveMs: number) {
    this.#maxPending = maxPending;
    this.#endExclusiveMs = endExclusiveMs;
  }

  get length(): number {
    return this.#events.length;
  }

  peek(): T | undefined {
    return this.#events[0];
  }

  shift(): T | undefined {
    const event = this.#events.shift();
    if (event !== undefined) this.#lastShifted = event;
    return event;
  }

  /** Return null if the event, after any deferral, is outside the horizon. */
  schedule(event: T, cause?: EventOrder): T | null {
    const last = this.#lastShifted;
    if (
      (cause && event.atMs < cause.atMs) ||
      (last && event.atMs < last.atMs)
    ) {
      throw new RangeError("RETROGRADE_EVENT");
    }
    if (cause) {
      const order = compareEventOrder(event, cause);
      if (order === 0) throw new RangeError("DUPLICATE_EVENT_ORDER");
      if (order < 0) event = { ...event, atMs: event.atMs + 1 };
    }
    if (last) {
      const order = compareEventOrder(event, last);
      if (order === 0) throw new RangeError("DUPLICATE_EVENT_ORDER");
      if (order < 0) throw new RangeError("RETROGRADE_EVENT");
    }
    if (event.atMs >= this.#endExclusiveMs) return null;

    const index = this.#events.findIndex((pending) => {
      const order = compareEventOrder(event, pending);
      if (order === 0) throw new RangeError("DUPLICATE_EVENT_ORDER");
      return order < 0;
    });
    if (this.length >= this.#maxPending)
      throw new RangeError("PENDING_EVENT_LIMIT");
    if (index === -1) this.#events.push(event);
    else this.#events.splice(index, 0, event);
    return event;
  }
}
