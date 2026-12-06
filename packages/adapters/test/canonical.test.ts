import { describe, expect, it } from "vitest";
import vectors from "../../../fixtures/contracts/digest-vectors.json" with { type: "json" };
import {
  canonicalJson,
  compareAliases,
  payloadDigest,
  recordStreamDigest,
} from "../src/contracts/canonical.ts";
import { ContractError } from "../src/contracts/error.ts";

function expectNonJson(operation: () => unknown): void {
  let failure: unknown;
  try {
    operation();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ContractError);
  expect(failure).toMatchObject({ code: "NON_JSON_VALUE", path: "" });
  expect(String(failure)).not.toContain("private-marker");
}

describe("independent RFC 8785 and SHA-256 vectors", () => {
  it.each(vectors.payloads)(
    "$name",
    ({ input, canonicalUtf8Hex, policySha256 }) => {
      const payload: unknown = JSON.parse(input);
      expect(Buffer.from(canonicalJson(payload)).toString("hex")).toBe(
        canonicalUtf8Hex,
      );
      expect(payloadDigest("policy", payload)).toBe(policySha256);
    },
  );

  // All keys of this fixed object are digest domains.
  const domains = Object.keys(
    vectors.domains,
  ) as (keyof typeof vectors.domains)[];
  it.each(domains)("separates the %s domain", (domain) => {
    expect(payloadDigest(domain, vectors.domainInput)).toBe(
      vectors.domains[domain],
    );
  });

  it.each(vectors.streams)(
    "hashes $name records as yielded",
    ({ records, sha256 }) => {
      // A streaming adapter can reuse one row object after each yield.
      function* rows() {
        const current = { table: "", row: { account: "", rp: "" } };
        for (const record of records) {
          current.table = record.table;
          Object.assign(current.row, record.row);
          yield current;
        }
      }
      expect(
        recordStreamDigest("inventory", vectors.streamHeader, rows()),
      ).toBe(sha256);
    },
  );
});

it("keeps aliases in ASCII byte order and preserves leading zeroes", () => {
  const aliases = ["a", "1", "01", "_", "A", "-", "AA", "0"];
  expect(aliases.toSorted(compareAliases)).toEqual([
    "-",
    "0",
    "01",
    "1",
    "A",
    "AA",
    "_",
    "a",
  ]);
  expect(compareAliases("01", "01")).toBe(0);
});

it("normalizes signed zero and preserves shared acyclic values", () => {
  const value: object = Object.freeze(
    Object.assign(Object.create(null) as object, { x: -0 }),
  );
  expect(canonicalJson([value, value])).toBe('[{"x":0},{"x":0}]');
});

it("hashes only the selected payload and does not strip fields by name", () => {
  const runs = [
    { payload: vectors.domainInput, receipt: { elapsedMs: 10 } },
    { payload: vectors.domainInput, receipt: { elapsedMs: 90 } },
  ];
  for (const run of runs) {
    expect(payloadDigest("result", run.payload)).toBe(vectors.domains.result);
    expect(
      payloadDigest("result", { ...run.payload, receipt: run.receipt }),
    ).not.toBe(vectors.domains.result);
  }
});

it("distinguishes stream framing from a bounded inventory with the same header", () => {
  expect(recordStreamDigest("inventory", vectors.streamHeader, [])).not.toBe(
    payloadDigest("inventory", vectors.streamHeader),
  );
});

it("refuses values that would disappear or change type in JSON", () => {
  const cycle: { child?: unknown } = {};
  cycle.child = [cycle];
  const bad: unknown[] = [
    undefined,
    Symbol("private-marker"),
    1n,
    NaN,
    Infinity,
    -Infinity,
    "\ud800",
    { ["\udc00"]: true },
    [undefined],
    { item: undefined },
    { item: () => true },
    new Date(0),
    new Map(),
    new Uint8Array(1),
    new (class Row {})(),
    Object.assign([0], { extra: true }),
    Object.defineProperty({}, "hidden", { value: true }),
    { [Symbol()]: 1 },
    Array<number>(1),
    cycle,
  ];
  for (const value of bad) expectNonJson(() => canonicalJson(value));
});

it("rejects accessors, proxies and serialization hooks without calling them", () => {
  let calls = 0;
  const hook = () => {
    calls++;
    throw new Error("private-marker");
  };
  for (const value of [
    Object.defineProperty({}, "private-marker", {
      get: hook,
      enumerable: true,
    }),
    new Proxy({}, { ownKeys: hook }),
    { toJSON: hook },
  ]) {
    expectNonJson(() => payloadDigest("policy", value));
  }
  expect(calls).toBe(0);
});

it("refuses invalid headers and records without exposing the data", () => {
  const invalid = { "private-marker": NaN };
  expectNonJson(() => recordStreamDigest("inventory", invalid, []));
  expectNonJson(() => recordStreamDigest("inventory", {}, [invalid]));
});
