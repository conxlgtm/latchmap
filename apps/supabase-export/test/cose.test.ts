import { encode } from "cbor2";
import { expect, it } from "vitest";
import { CoseContradiction, mapCose } from "../src/cose.ts";

it("preserves unfamiliar signed IDs without claiming key parameters", () => {
  const unknown = encode(
    new Map([
      [1, 2],
      [3, -65535],
    ]),
  );
  expect(mapCose(unknown)).toEqual({
    algorithm: "unrecognized-algorithm",
    alg: -65535,
    keyType: null,
    curve: null,
  });
});

it.each([
  "a3010203260327", // Duplicate algorithm label
  "a20102032600", // Trailing item
  "a2010203", // Missing value
  "a2010203f9c700", // Floating-point -7
  "a20102033806", // Non-preferred encoding of -7
  "d818a201020326", // Tagged map
])("does not identify an algorithm in malformed key %s", (hex) => {
  expect(mapCose(Buffer.from(hex, "hex"))).toMatchObject({
    algorithm: "unreadable-key",
    alg: null,
  });
});

it("distinguishes ES256 from ESP256 and rejects contradictory parameters", () => {
  const data = new Map<number, number | Uint8Array>([
    [1, 2],
    [3, -7],
    [-1, 2],
    [-2, new Uint8Array(48)],
    [-3, new Uint8Array(48)],
  ]);
  expect(mapCose(encode(data))).toEqual({
    algorithm: "mapped",
    alg: -7,
    keyType: 2,
    curve: 2,
  });
  data.set(3, -9);
  expect(() => mapCose(encode(data))).toThrow(CoseContradiction);
});

it("uses the RSA modulus bit length instead of its padded byte length", () => {
  const modulus = new Uint8Array(256).fill(0xff);
  const exponent = Uint8Array.of(1, 0, 1);
  const data = new Map<number, number | Uint8Array>([
    [1, 3],
    [3, -257],
    [-1, modulus],
    [-2, exponent],
  ]);
  expect(mapCose(encode(data))).toMatchObject({
    algorithm: "mapped",
    alg: -257,
  });
  modulus[0] = 0x7f;
  expect(() => mapCose(encode(data))).toThrow(CoseContradiction);
});
