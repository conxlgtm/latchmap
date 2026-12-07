import { expect, test } from "vitest";
import { policyInstant } from "../src/policy-history.ts";

const seed = 0x44da7e;

test("accepts only the intended UTC spellings across the four-digit calendar", () => {
  const start = Date.parse("0000-01-01T00:00:00Z");
  const span = Date.parse("9999-12-31T23:59:59Z") - start;
  let state = seed;
  for (let n = 0; n < 1024; n++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const digits = n % 4;
    const resolution = 10 ** (3 - digits);
    const time =
      Math.floor((start + (span * state) / 2 ** 32) / resolution) * resolution;
    const canonical = new Date(time).toISOString();
    const short = canonical.slice(0, digits === 0 ? 19 : 20 + digits) + "Z";
    const label = `seed ${seed}, case ${n}: ${short}`;
    expect(policyInstant(short), label).toBe(time);
    expect(policyInstant(canonical), label).toBe(time);
    const position = n % (short.length - 1);
    expect(
      policyInstant(`${short.slice(0, position)}x${short.slice(position + 1)}`),
      label,
    ).toBeNaN();
    expect(policyInstant(short.slice(0, -1) + "+00:00"), label).toBeNaN();
    expect(policyInstant(short.slice(0, 17) + "60Z"), label).toBeNaN();
  }
});

test.each([
  "0000-02-29T00:00:00Z",
  "1600-02-29T00:00:00Z",
  "1969-12-31T23:59:59.999Z",
  "1970-01-01T00:00:00Z",
  "2000-02-29T00:00:00Z",
  "9999-12-31T23:59:59.999Z",
])("matches the epoch conversion at %s", (value) => {
  expect(policyInstant(value)).toBe(Date.parse(value));
});

test.each([
  "0001-02-29T00:00:00Z",
  "1900-02-29T00:00:00Z",
  "2100-02-29T00:00:00Z",
  "2027-02-30T00:00:00Z",
  "2027-04-31T00:00:00Z",
  "2027-01-01T24:00:00Z",
  "2027-01-01T00:60:00Z",
  "2027-01-01T00:00:00.0000Z",
  "2027-01-01T00:00:00Ｚ",
  "+010000-01-01T00:00:00Z",
])("rejects normalized or out-of-range time %s", (value) => {
  expect(policyInstant(value)).toBeNaN();
});
