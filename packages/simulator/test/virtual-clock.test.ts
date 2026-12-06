import { expect, test } from "vitest";
import type { EventOrder } from "../src/event-order.ts";
import {
  observationPoints,
  opportunities,
  PendingEvents,
  type ObservationPoint,
} from "../src/virtual-clock.ts";

function event(
  atMs: number,
  phase: EventOrder["phase"],
  tie: Partial<Pick<EventOrder, "rp" | "account" | "subject" | "ordinal">> = {},
): EventOrder {
  return {
    atMs,
    phase,
    rp: "demo",
    account: "1",
    subject: "p",
    ordinal: 0,
    ...tie,
  };
}

function point(
  at: string,
  phase: ObservationPoint["phase"],
  ...labels: ObservationPoint["labels"]
): ObservationPoint {
  const atMs = Date.parse(at);
  return {
    atMs,
    evaluateAtMs: phase === "before-boundary" ? atMs - 1 : atMs,
    phase,
    labels,
  };
}

test("keeps scheduled opportunity indices when an earlier slot is skipped", () => {
  const first = "2027-01-01T12:00:00Z";
  const second = "2027-01-02T12:00:00Z";
  expect([...opportunities({ kind: "never" })]).toEqual([]);
  expect([
    ...opportunities({
      kind: "oneOpportunity",
      opportunityAt: first,
      returnBps: 0,
    }),
  ]).toEqual([{ atMs: Date.parse(first), opportunityIndex: 0, returnBps: 0 }]);

  const slots = opportunities({
    kind: "schedule",
    opportunities: [first, second],
    returnBps: 400,
  });
  slots.next(); // The gate skips the first slot.
  expect([...slots]).toEqual([
    { atMs: Date.parse(second), opportunityIndex: 1, returnBps: 400 },
  ]);
});

test("daily opportunity slots use the declared UTC time and exclude the end", () => {
  expect([
    ...opportunities({
      kind: "perDay",
      start: "2028-02-28T15:30:00Z",
      endExclusive: "2028-03-02T15:30:00Z",
      dailyReturnBps: 250,
    }),
  ]).toEqual([
    {
      atMs: Date.parse("2028-02-28T15:30:00Z"),
      opportunityIndex: 0,
      returnBps: 250,
    },
    {
      atMs: Date.parse("2028-02-29T15:30:00Z"),
      opportunityIndex: 1,
      returnBps: 250,
    },
    {
      atMs: Date.parse("2028-03-01T15:30:00Z"),
      opportunityIndex: 2,
      returnBps: 250,
    },
  ]);
});

test("merges rollout milestones only into normal views at a policy cutoff", () => {
  const start = "2027-02-01T08:00:00Z";
  const midnight = "2027-02-02T00:00:00Z";
  const milestone = "2027-02-02T11:00:00Z";
  const cutoff = "2027-02-02T13:00:00Z";
  const endExclusive = "2027-02-03T00:00:00Z";
  expect(
    observationPoints(
      {
        start,
        endExclusive,
        observe: [start, midnight],
        granularity: { kind: "observations" },
      },
      [
        cutoff,
        midnight,
        start,
        "2027-02-02T00:00:00.000Z",
        "2027-02-01T00:00:00Z",
        endExclusive,
      ],
      {
        maxPoints: 10,
        rolloutTimes: [
          start,
          midnight,
          milestone,
          "2027-02-02T11:00:00.000Z",
          endExclusive,
        ],
      },
    ),
  ).toEqual([
    point(start, "after-boundary", "policy-cutoff"),
    point(
      start,
      "observation",
      "start",
      "requested",
      "policy-cutoff",
      "rollout-milestone",
    ),
    point(midnight, "before-boundary", "policy-cutoff"),
    point(midnight, "after-boundary", "policy-cutoff"),
    point(
      midnight,
      "observation",
      "daily",
      "requested",
      "policy-cutoff",
      "rollout-milestone",
    ),
    point(milestone, "observation", "rollout-milestone"),
    point(cutoff, "before-boundary", "policy-cutoff"),
    point(cutoff, "after-boundary", "policy-cutoff"),
    point(cutoff, "observation", "policy-cutoff"),
    point("2027-02-02T23:59:59.999Z", "observation", "horizon"),
  ]);
});

test("anchors fixed bins at start and merges the last bin with the horizon", () => {
  const start = "2027-02-01T08:00:00.500Z";
  const requested = "2027-02-01T08:00:01.500Z";
  expect(
    observationPoints(
      {
        start,
        endExclusive: "2027-02-01T08:00:02.501Z",
        observe: [requested],
        granularity: { kind: "fixedBins", seconds: 1 },
      },
      [],
    ),
  ).toEqual([
    point(start, "observation", "start", "fixed-bin"),
    point(requested, "observation", "fixed-bin", "requested"),
    point("2027-02-01T08:00:02.500Z", "observation", "fixed-bin", "horizon"),
  ]);
});

test("fixed bins do not replace UTC day boundaries", () => {
  const start = "2027-02-01T23:30:00Z";
  const points = observationPoints(
    {
      start,
      endExclusive: "2027-02-02T01:30:00Z",
      observe: [],
      granularity: { kind: "fixedBins", seconds: 3600 },
    },
    [],
  );
  expect(points).toEqual([
    point(start, "observation", "start", "fixed-bin"),
    point("2027-02-02T00:00:00Z", "observation", "daily"),
    point("2027-02-02T00:30:00Z", "observation", "fixed-bin"),
    point("2027-02-02T01:29:59.999Z", "observation", "horizon"),
  ]);
});

test("rejects a dense grid before opening its boundary iterator", () => {
  const boundaries: Iterable<string> = {
    [Symbol.iterator]() {
      throw new Error("The view budget must fail before visiting boundaries");
    },
  };
  expect(() =>
    observationPoints(
      {
        start: "2027-02-01T00:00:00Z",
        endExclusive: "2027-02-02T00:00:00Z",
        observe: [],
        granularity: { kind: "fixedBins", seconds: 1 },
      },
      boundaries,
      { maxPoints: 16 },
    ),
  ).toThrow("SIMULATION_VIEW_LIMIT");
});

test("can stop while preparing dense fixed bins", () => {
  let calls = 0;
  expect(() =>
    observationPoints(
      {
        start: "2027-02-01T00:00:00Z",
        endExclusive: "2027-02-01T00:04:00Z",
        observe: [],
        granularity: { kind: "fixedBins", seconds: 1 },
      },
      [],
      {
        checkpoint() {
          if (++calls === 2) throw new RangeError("CONTROLLED_TIME_LIMIT");
        },
      },
    ),
  ).toThrow("CONTROLLED_TIME_LIMIT");
});

test("removes pending events by time, phase, RP, account, subject, and ordinal", () => {
  const ordered = [
    event(99, "observation"),
    event(100, "before-boundary"),
    event(100, "boundary"),
    event(100, "after-boundary"),
    event(100, "opportunity"),
    event(100, "proof", { rp: "Z" }),
    event(100, "proof", { account: null }),
    event(100, "proof", { account: "01" }),
    event(100, "proof", { subject: null }),
    event(100, "proof", { ordinal: 1 }),
    event(100, "proof", { ordinal: 2 }),
    event(100, "proof", { subject: "q" }),
    event(100, "observation"),
  ];
  const queue = new PendingEvents<EventOrder>(ordered.length, 101);
  for (const pending of ordered.toReversed()) queue.schedule(pending);
  expect(ordered.map(() => queue.shift())).toEqual(ordered);
  expect(queue.shift()).toBeUndefined();
});

test("defers same-time children that would sort before their cause", () => {
  const queue = new PendingEvents<EventOrder>(3, 102);
  const cause = event(100, "commit", { ordinal: 1 });
  queue.schedule(cause);
  expect(queue.shift()).toEqual(cause);

  queue.schedule(event(100, "commit"), cause);
  expect(queue.schedule(event(100, "authority"), cause)).toEqual(
    event(101, "authority"),
  );
  expect(() => queue.schedule(event(101, "authority"))).toThrow(
    "DUPLICATE_EVENT_ORDER",
  );
  queue.schedule(event(100, "proof"), cause);

  expect([queue.shift(), queue.shift(), queue.shift()]).toEqual([
    event(100, "proof"),
    event(101, "authority"),
    event(101, "commit"),
  ]);
});

test("rejects duplicate order keys and events before the current time", () => {
  const queue = new PendingEvents<EventOrder>(2, 103);
  const pending = event(100, "commit");
  queue.schedule(pending);
  expect(() => queue.schedule({ ...pending })).toThrow("DUPLICATE_EVENT_ORDER");
  expect(queue.shift()).toEqual(pending);
  expect(queue.shift()).toBeUndefined();
  expect(() => queue.schedule({ ...pending })).toThrow("DUPLICATE_EVENT_ORDER");
  expect(() => queue.schedule({ ...pending }, pending)).toThrow(
    "DUPLICATE_EVENT_ORDER",
  );
  expect(() => queue.schedule(event(99, "proof"))).toThrow("RETROGRADE_EVENT");
  expect(() => queue.schedule(event(100, "consent"))).toThrow(
    "RETROGRADE_EVENT",
  );
  expect(() =>
    queue.schedule(event(100, "proof"), event(101, "commit")),
  ).toThrow("RETROGRADE_EVENT");
});

test("censors events at the exclusive end without taking queue capacity", () => {
  const queue = new PendingEvents<EventOrder>(1, 101);
  const cause = event(100, "proof");
  queue.schedule(cause);
  expect(queue.schedule(event(101, "retirement"))).toBeNull();
  expect(queue.schedule(event(100, "authority"), cause)).toBeNull();
  expect(() => queue.schedule(event(100, "retirement"))).toThrow(
    "PENDING_EVENT_LIMIT",
  );
  expect(queue.length).toBe(1);
  expect(queue.peek()).toEqual(cause);
  expect(queue.shift()).toEqual(cause);

  const last = event(100, "retirement");
  expect(queue.schedule(last, cause)).toEqual(last);
  expect(queue.shift()).toEqual(last);
  expect(queue.peek()).toBeUndefined();
});
