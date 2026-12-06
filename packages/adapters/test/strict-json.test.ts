import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { expect, test } from "vitest";
import { ContractError } from "../src/contracts/error.ts";
import {
  declaredJsonKind,
  probeJsonBytes,
  probeJsonKind,
} from "../src/contracts/json-kind.ts";
import { parseStrictJson } from "../src/contracts/json.ts";

const encode = (text: string) => Buffer.from(text, "utf8");
const specimens = new URL("../../../fixtures/contracts/json/", import.meta.url);

function rejection(
  bytes: Uint8Array,
  limits?: Parameters<typeof parseStrictJson>[1],
): ContractError {
  try {
    parseStrictJson(bytes, limits);
  } catch (error) {
    if (error instanceof ContractError) return error;
    throw error;
  }
  throw new Error("Expected the parser to reject the document");
}

test("preserves scalar types, nested scopes and escaped strings", () => {
  const document = encode(
    String.raw` {"id":"001","nested":[{"id":false},{"id":null}],"v":[1.25,-2e1,true,0,"false","\ud83d\ude80","a\"{[,]\\z"]} `,
  );
  expect(parseStrictJson(document)).toEqual({
    id: "001",
    nested: [{ id: false }, { id: null }],
    v: [1.25, -20, true, 0, "false", "\u{1f680}", 'a"{[,]\\z'],
  });
  expect(parseStrictJson(encode("-0"))).toBe(-0);
  expect(parseStrictJson(encode("null"), { maxDepth: 0 })).toBeNull();
});

test("keeps prototype names as own data properties", () => {
  const value = parseStrictJson(
    encode('{"__proto__":{"marker":true},"constructor":2,"toString":false}'),
  );
  if (typeof value !== "object" || value === null)
    throw new Error("Expected object");
  expect(Object.hasOwn(value, "__proto__")).toBe(true);
  expect("marker" in value).toBe(false);
  expect(Object.entries(value)).toEqual([
    ["__proto__", { marker: true }],
    ["constructor", 2],
    ["toString", false],
  ]);
});

test("rejects duplicate decoded keys within one object", () => {
  for (const bytes of [
    readFileSync(new URL("duplicate.input", specimens)),
    encode(String.raw`{"\ud83d\ude80":1,"🚀":2}`),
    encode('{"":false,"":null}'),
  ]) {
    expect(rejection(bytes)).toMatchObject({ code: "DUPLICATE_KEY", path: "" });
  }
});

test.each([
  "",
  " \t\n",
  "{}[]",
  "[false,]",
  '{"a":0,}',
  '[1, {"tail":',
  "1 /* comment */",
  "// comment\n1",
  "\ufeffnull",
  "01",
  "1e",
  "+1",
  "NaN",
  "Infinity",
  "true\u00a0",
  '"raw\tcontrol"',
  String.raw`"\q"`,
])("rejects invalid JSON syntax (case %#)", (text) => {
  expect(rejection(encode(text))).toMatchObject({
    code: "INVALID_JSON",
    path: "",
  });
});

test("rejects nonfinite results from JSON number literals", () => {
  for (const text of ["1e309", "[-1e9999]"]) {
    expect(rejection(encode(text)).code).toBe("INVALID_NUMBER");
  }
});

test("keeps binary64 semantics outside selected integer fields", () => {
  expect(parseStrictJson(encode("[1.25,1.0000000000000001,1e-400]"))).toEqual([
    1.25, 1, 0,
  ]);
  const policy = {
    onUnsafeInteger(path: readonly (string | number)[]) {
      if (path.length === 1 && path[0] === "n")
        throw new ContractError("INVALID_NUMBER", "/n");
    },
  };
  expect(
    parseStrictJson(
      encode('{"n":-9007199254740991.00,"fraction":0.25}'),
      policy,
    ),
  ).toEqual({ n: Number.MIN_SAFE_INTEGER, fraction: 0.25 });
  for (const literal of ["-9007199254740991.1", "-9007199254740992"]) {
    expect(rejection(encode(`{"n":${literal}}`), policy)).toMatchObject({
      code: "INVALID_NUMBER",
      path: "/n",
    });
  }
});

test("rejects malformed UTF-8 and invalid Unicode in keys and values", () => {
  for (const bytes of [
    Uint8Array.of(0x22, 0xc0, 0xaf, 0x22),
    encode(String.raw`["\ude80"]`),
    encode(String.raw`{"\ud83d":1}`),
    encode(String.raw`"\ud83da\ude80"`),
    encode(String.raw`"\u12zz"`),
  ]) {
    expect(rejection(bytes)).toMatchObject({
      code: "INVALID_UNICODE",
      path: "",
    });
  }
});

test("counts UTF-8 bytes, including trailing whitespace", () => {
  expect(parseStrictJson(encode('"é"'), { maxBytes: 4 })).toBe("é");
  expect(rejection(encode('"é" '), { maxBytes: 4 }).code).toBe(
    "INPUT_TOO_LARGE",
  );
  const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 0x20);
  oversized[0] = 0x30;
  expect(rejection(oversized).code).toBe("INPUT_TOO_LARGE");
});

test("counts open containers, including an empty innermost object", () => {
  const nested = (arrays: number) =>
    encode("[".repeat(arrays) + "{}" + "]".repeat(arrays));
  expect(parseStrictJson(nested(1), { maxDepth: 2 })).toEqual([{}]);
  expect(rejection(nested(1), { maxDepth: 1 }).code).toBe("MAX_DEPTH");
  expect(JSON.stringify(parseStrictJson(nested(31)))).toBe(
    nested(31).toString(),
  );
  expect(rejection(nested(32)).code).toBe("MAX_DEPTH");
});

test("rejects unsafe or unsupported limits before parsing", () => {
  for (const limits of [
    { maxBytes: -1 },
    { maxBytes: Number.NaN },
    { maxDepth: Infinity },
    { maxDepth: 1.5 },
    { maxDepth: 33 },
    { maxBytes: 2 * 1024 * 1024 + 1 },
  ]) {
    expect(rejection(encode("0"), limits).code).toBe("INVALID_LIMIT");
  }
});

test("does not expose input names or values in diagnostics", () => {
  const error = rejection(readFileSync(new URL("hostile.input", specimens)));
  expect(error).toMatchObject({ code: "INVALID_JSON", path: "" });
  const diagnostic = inspect(error, { showHidden: true });
  expect(diagnostic).not.toMatch(/synthetic-private|extra line|trailing-data/u);
  expect(diagnostic).not.toContain("\u001b");
});

test.each([
  ['{"kind":"policy","extra":{"kind":"inventory"}}', false],
  ['{"extra":{"kind":"inventory"},"kind":"policy"}', false],
  [JSON.stringify({ extra: '"kind":"inventory"', kind: "policy" }), false],
  ['{"kind":["inventory"]}', false],
  ['{"kind" "inventory"}', false],
  ['{"kind"::"inventory"}', false],
  ['{"other"{},"kind":"inventory"}', false],
  ['{"other":0, : "kind":"inventory"}', false],
  ['{"other":0,// "kind":"inventory"\n "kind":"policy"}', false],
  ['{"other":0,/*"kind":"inventory"*/"kind":"policy"}', false],
  ['{"other":"raw\nline","kind":"inventory"}', false],
  ['{"ki\\qnd":"policy","kind":"inventory"}', false],
  ['{"other":"\\u00q0","kind":"inventory"}', false],
  ['{"kind":"inventory" "schemaVersion":"1.0"}', false],
  ['{"outer":{"x":0],"kind":"inventory"}}', false],
  ['{"outer":[true false],"kind":"inventory"}', false],
  ['{"outer":"\\uD800","kind":"inventory"}', false],
  ['{"outer":"\\uDC00","kind":"inventory"}', false],
  ['{"outer":"\\uD83D\\uDE80","kind":"inventory"}', true],
  ['{"outer":1e+,"kind":"inventory"}', false],
  ['{"outer":[-0,1.25E-2,true,false,null,{}],"kind":"inventory"}', true],
  ['{"other":"é\\\\u0000","kind":"inventory"}', true],
  ['{"extra":[{},{"kind":"policy"}],"k\\u0069nd":"inventor\\u0079"}', true],
] as const)(
  "probes only the root kind across byte boundaries: %s",
  async (source, expected) => {
    const bytes = encode(source);
    const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
    const declaration = declaredJsonKind(source);
    expect(declaration === "inventory").toBe(expected);
    expect(await probeJsonKind(chunks)).toBe(declaration);
    expect(probeJsonBytes(bytes)).toBe(declaration);
  },
);

test("a bad UTF-8 suffix does not select the inventory budget at any byte boundary", async () => {
  const prefix = encode('{"kind":"inventory",');
  for (const bad of [Uint8Array.of(0xff), Uint8Array.of(0xe2, 0x82)]) {
    const wide = Buffer.concat([prefix, bad]);
    expect(probeJsonBytes(wide)).toBe("invalid");
    expect(await probeJsonKind([wide])).toBe("invalid");
    expect(await probeJsonKind([prefix, bad])).toBe("invalid");
    expect(
      await probeJsonKind(Array.from(wide, (byte) => Uint8Array.of(byte))),
    ).toBe("invalid");
  }
});
