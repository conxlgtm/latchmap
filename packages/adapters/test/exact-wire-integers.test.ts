import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { decodeDocument } from "../src/contracts/read.ts";

const specimens = new URL(
  "../../../fixtures/contracts/documents/",
  import.meta.url,
);
const manifest = readFileSync(
  new URL("valid-manifest.json", specimens),
  "utf8",
);
const receipt = readFileSync(new URL("valid-receipt.json", specimens), "utf8");

function withUniverse(literal: string): Uint8Array {
  return Buffer.from(
    manifest.replace(
      '"accountUniverse": null',
      `"accountUniverse": ${literal}`,
    ),
  );
}

test.each([
  ["1.000", 1],
  ["1e2", 100],
  ["1.25E+2", 125],
  ["12000e-3", 12],
  ["0e-99999999999999", 0],
  ["90071992547409910e-1", Number.MAX_SAFE_INTEGER],
] as const)("accepts exact account universe %s", (literal, expected) => {
  expect(decodeDocument(withUniverse(literal))).toMatchObject({
    snapshot: { accountUniverse: expected },
  });
});

test.each([
  "1.0000000000000001",
  "9007199254740991.01",
  "9007199254740992",
  "90071992547409909e-1",
  "1e-400",
  "-1e-400",
  `1e-${"9".repeat(8192)}`,
])("rejects a rounded or unsafe account universe (case %#)", (literal) => {
  expect(() => decodeDocument(withUniverse(literal))).toThrowError(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/snapshot/accountUniverse",
    }),
  );
});

test("checks original numeric tokens in receipts", () => {
  const bytes = Buffer.from(
    receipt.replace('"elapsedMs": 8', '"elapsedMs": 8.0000000000000001'),
  );
  expect(() => decodeDocument(bytes)).toThrowError(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/resources/elapsedMs",
    }),
  );
});

test("a validation summary cannot round a fractional declared count into a whole scope", () => {
  const saved = readFileSync(
    new URL("valid-validation.json", specimens),
    "utf8",
  );
  expect(decodeDocument(Buffer.from(saved))).toMatchObject({
    kind: "validation",
    summary: { declaredScopes: 2 },
  });
  const fractional = saved.replace(
    '"declaredScopes": 2',
    '"declaredScopes": 2.0000000000000001',
  );
  expect(() => decodeDocument(Buffer.from(fractional))).toThrowError(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/summary/declaredScopes",
    }),
  );
});

test("applies the integer policy only to the selected contract version", () => {
  const future = Buffer.from(withUniverse("1.0000000000000001"))
    .toString()
    .replace('"schemaVersion": "1.0"', '"schemaVersion": "2.0"');
  expect(() => decodeDocument(Buffer.from(future))).toThrowError(
    expect.objectContaining({
      code: "UNSUPPORTED_VERSION",
      path: "/schemaVersion",
    }),
  );
});
