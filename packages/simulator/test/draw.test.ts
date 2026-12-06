import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import vectors from "../../../examples/draw-v1-vectors.json" with { type: "json" };
import { canonicalJson } from "../../adapters/src/contracts/canonical.ts";
import {
  decisionDraw,
  indexedDraw,
  succeedsAt,
  type DrawDecision,
} from "../src/draw.ts";

const base = { seed: "pml-control-1", replicate: 0, rp: "demo", account: "0" };

test.each(vectors.vectors)(
  "replays the independent $id digest prefix",
  ({ key, leading }) => {
    expect(
      indexedDraw(
        key,
        key.subject,
        key.eventKind,
        key.opportunityIndex,
        key.attemptIndex,
      ),
    ).toBe(BigInt(leading));
  },
);

test.each([
  ["later-return", { kind: "return", opportunityIndex: 2 }],
  ["baseline-alternative", { kind: "alternative" }],
  ["device-compatible", { kind: "compatible", device: "device1" }],
  [
    "create-first",
    { kind: "create", device: "device1", opportunityIndex: 0, attemptIndex: 0 },
  ],
  [
    "create-retry",
    { kind: "create", device: "device1", opportunityIndex: 0, attemptIndex: 1 },
  ],
  ["missing-device", { kind: "compatible", device: null }],
  ["campaign-a", { kind: "rollout", campaign: "campaign-a" }],
  ["campaign-b", { kind: "rollout", campaign: "campaign-b" }],
  [
    "recovery-retry",
    {
      kind: "recovery-contact",
      method: "method-a",
      opportunityIndex: 2,
      attemptIndex: 1,
    },
  ],
] satisfies [string, DrawDecision][])(
  "uses the documented address for %s",
  (id, decision) => {
    const vector = vectors.vectors.find((entry) => entry.id === id);
    if (!vector) throw new Error("Missing independent vector");
    expect(decisionDraw(base, decision)).toBe(BigInt(vector.leading));
  },
);

test.each(vectors.thresholds)(
  "compares draw $draw with $basisPoints basis points exactly",
  ({ draw, basisPoints, wins }) => {
    expect(succeedsAt(BigInt(draw), basisPoints)).toBe(wins);
  },
);

test("rejects invalid draw fields and probability domains rather than coercing them", () => {
  for (const index of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => indexedDraw(base, "account", "return", index, 0)).toThrow(
      RangeError,
    );
    expect(() => indexedDraw(base, "account", "return", 0, index)).toThrow(
      RangeError,
    );
    expect(() =>
      indexedDraw({ ...base, replicate: index }, "account", "return", 0, 0),
    ).toThrow(RangeError);
  }
  expect(() => indexedDraw(base, ":", "return", 0, 0)).toThrow(RangeError);
  expect(() =>
    indexedDraw({ ...base, seed: "s".repeat(97) }, null, "return", 0, 0),
  ).toThrow(RangeError);
  for (const bps of [-1, 10_001, 0.5, Number.NaN]) {
    expect(() => succeedsAt(0n, bps)).toThrow(RangeError);
  }
  for (const outside of [-1n, 18_446_744_073_709_551_616n]) {
    expect(() => succeedsAt(outside, 5000)).toThrow(RangeError);
  }
});

test("replays identical assignments and results after reversing, batching, unused draws, locale and time zone changes", () => {
  const helper = fileURLToPath(new URL("./draw-replay.ts", import.meta.url));
  const expected = `${canonicalJson(vectors.replay)}\n`;
  for (const { flags, language, locale, timeZone } of [
    {
      flags: ["forward", "1"],
      language: "en_US.UTF-8",
      locale: "en-US",
      timeZone: "UTC",
    },
    {
      flags: ["reverse", "17"],
      language: "en_US.UTF-8",
      locale: "en-US",
      timeZone: "UTC",
    },
    {
      flags: ["forward", "1", "unused"],
      language: "en_US.UTF-8",
      locale: "en-US",
      timeZone: "UTC",
    },
    {
      flags: ["reverse", "31", "unused"],
      language: "tr_TR.UTF-8",
      locale: "tr-TR",
      timeZone: "Pacific/Kiritimati",
    },
  ]) {
    const output = spawnSync(process.execPath, [helper, ...flags], {
      env: { ...process.env, LANG: language, LC_ALL: language, TZ: timeZone },
      encoding: "utf8",
    });
    expect(output.status, output.stderr).toBe(0);
    expect(JSON.parse(output.stderr)).toEqual({ locale, timeZone });
    expect(output.stdout).toBe(expected);
  }
});
