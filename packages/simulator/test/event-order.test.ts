import { expect, test } from "vitest";
import { compareEventOrder, type EventOrder } from "../src/event-order.ts";

const cutoff = Date.parse("2027-02-01T00:00:00.000Z");
const base = {
  atMs: cutoff,
  rp: "demo",
  account: "a",
  subject: "p",
  ordinal: 0,
};

test("places the two cutoff observations around boundary changes, before all same-instant activity", () => {
  const atCutoff = [
    "before-boundary",
    "boundary",
    "after-boundary",
    "opportunity",
    "authority",
    "consent",
    "create",
    "commit",
    "proof",
    "retirement",
    "observation",
  ] as const;
  const ordered = [
    { ...base, phase: "observation", atMs: cutoff - 1 },
    ...atCutoff.map((phase) => ({ ...base, phase })),
    { ...base, phase: "opportunity", atMs: cutoff + 1 },
  ] satisfies EventOrder[];
  expect(ordered.toReversed().sort(compareEventOrder)).toEqual(ordered);
});

test("orders ties by ASCII scoped entity identity before ordinal", () => {
  const event = { ...base, phase: "proof" } as const;
  const ordered = [
    { ...event, rp: "Z" },
    { ...event, account: null },
    { ...event, account: "01" },
    { ...event, account: "1" },
    { ...event, account: "Z" },
    { ...event, account: "a", subject: null },
    { ...event, account: "a", subject: "p", ordinal: 1 },
    { ...event, account: "a", subject: "p", ordinal: 2 },
    { ...event, account: "a", subject: "q", ordinal: 0 },
    { ...event, rp: "other", account: null },
  ];
  for (const [i, a] of ordered.entries()) {
    for (const [j, b] of ordered.entries()) {
      expect(Math.sign(compareEventOrder(a, b))).toBe(Math.sign(i - j));
    }
  }
  expect(ordered.toReversed().sort(compareEventOrder)).toEqual(ordered);
});
