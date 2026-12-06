import { expect, test } from "vitest";
import { SourceScanLimit, type SourceScanInput } from "../src/source/scan.ts";
import { inspectTypescript } from "../src/source/typescript.ts";

const serverImport = `import { generateRegistrationOptions, verifyRegistrationResponse } from '@simplewebauthn/server';`;
const options = `{ supportedAlgorithmIDs: [-7] }`;
const browserOptions = `{ publicKey: { pubKeyCredParams: [{ type: "public-key", alg: -7 }] } }`;
const browserCall = `navigator.credentials.create(${browserOptions})`;
const credential = {
  kind: "identifier",
  name: "credential",
  field: "credential-bytes",
  operation: "registration",
  representation: "credential-id",
  encoding: "binary",
  unit: "bytes",
} satisfies SourceScanInput["fields"][number];
const encoded = {
  kind: "identifier",
  name: "encoded",
  field: "credential-text",
  operation: "registration",
  representation: "credential-id",
  encoding: "base64url",
  unit: "characters",
} satisfies SourceScanInput["fields"][number];

function scan(
  text: string,
  options: Partial<Omit<SourceScanInput, "text">> = {},
) {
  return inspectTypescript({
    text,
    language: "typescript",
    jsx: false,
    patterns: ["webauthn-offers", "verifier-allowlist", "length-guard"],
    fields: [credential, encoded],
    ...options,
  });
}

test("reads ordered registration offers and the verifier list from unaliased imports", () => {
  const found = scan(
    `${serverImport}\r\n  generateRegistrationOptions({supportedAlgorithmIDs:[-7, -8, -48]});\r\nverifyRegistrationResponse({supportedAlgorithmIDs:[-8]});`,
  );
  expect(found.gaps).toEqual([]);
  expect(found.observations).toEqual([
    {
      kind: "configuration",
      pattern: "webauthn-offers",
      key: "registration-offers",
      value: [-7, -8, -48],
      span: { startLine: 2, startColumn: 3, endLine: 2, endColumn: 69 },
    },
    {
      kind: "configuration",
      pattern: "verifier-allowlist",
      key: "registration-allowlist",
      value: [-8],
      span: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 57 },
    },
  ]);
});

test("reads direct browser registration in JS and ignores password creation and source text", () => {
  const found = scan(
    `// navigator.credentials.create({publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -48}]}});\nconst bait = "verifyRegistrationResponse({ supportedAlgorithmIDs: [-48] })";\nconst object = { supportedAlgorithmIDs: [-48], pubKeyCredParams: [{type: 'public-key', alg: -48}] };\nconst re = /([(){}\\[\\]])+/;\nthrow new Error('source must not run');\nnavigator.credentials.create({password: password});\nnavigator.credentials.create({publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -8}, {'type': 'public-key', 'alg': -7}]}});`,
    { language: "javascript" },
  );
  expect(found.gaps).toEqual([]);
  expect(found.observations).toMatchObject([
    {
      key: "registration-offers",
      value: [-8, -7],
      span: { startLine: 7 },
    },
  ]);
});

test("selects JSX syntax and does not read JSX text as code", () => {
  const source = `${serverImport}\nconst view: unknown = <div title="verifyRegistrationResponse()">generateRegistrationOptions() {generateRegistrationOptions(${options})}</div>;`;
  expect(scan(source, { jsx: true })).toMatchObject({
    gaps: [],
    observations: [{ key: "registration-offers", value: [-7] }],
  });
  expect(scan(source).observations).toEqual([]);
});

test.each([
  ["settings", "dynamic-value"],
  ["makeOptions()", "dynamic-value"],
  ["{ userName: name }", "dynamic-value"],
  ["{ supportedAlgorithmIDs }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [alg] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [1 + 2] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [7.0] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [7e0] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [-2147483649] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [2147483648] }", "dynamic-value"],
  ["{ supportedAlgorithmIDs: [7n] }", "dynamic-value"],
  ["{ ...override, supportedAlgorithmIDs: [-7] }", "unsupported-syntax"],
  ["{ supportedAlgorithmIDs: [-7], ...override }", "unsupported-syntax"],
  [`{ ['supportedAlgorithmIDs']: [-7] }`, "unsupported-syntax"],
  [
    "{ supportedAlgorithmIDs: [-7], supportedAlgorithmIDs: [-8] }",
    "unsupported-syntax",
  ],
  ["{ supportedAlgorithmIDs: [-7, ...more] }", "unsupported-syntax"],
  ["{ supportedAlgorithmIDs: [-7, , -8] }", "unsupported-syntax"],
  ["{ supportedAlgorithmIDs: [-7, -7] }", "unsupported-syntax"],
])("does not claim a library list for %s", (argument, reason) => {
  expect(
    scan(`${serverImport}\ngenerateRegistrationOptions(${argument});`),
  ).toEqual({
    observations: [],
    gaps: [expect.objectContaining({ pattern: "webauthn-offers", reason })],
  });
});

test.each([
  [`{publicKey: getOptions()}`, "dynamic-value"],
  [`{publicKey: {pubKeyCredParams: params}}`, "dynamic-value"],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'public-key', alg: id}]}}`,
    "dynamic-value",
  ],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'password', alg: -7}]}}`,
    "unsupported-syntax",
  ],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -7, ...extra}]}}`,
    "unsupported-syntax",
  ],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -7, alg: -8}]}}`,
    "unsupported-syntax",
  ],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'public-key', ['alg']: -7}]}}`,
    "unsupported-syntax",
  ],
  [
    `{publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -7}]}, ...extra}`,
    "unsupported-syntax",
  ],
])("does not claim browser offers for %s", (argument, reason) => {
  expect(scan(`navigator.credentials.create(${argument});`)).toEqual({
    observations: [],
    gaps: [expect.objectContaining({ pattern: "webauthn-offers", reason })],
  });
});

test("reports known unsupported library bindings without trusting other packages", () => {
  const source = `import {generateRegistrationOptions} from 'lookalike';
import {verifyRegistrationResponse as check} from '@simplewebauthn/server';
import * as server from '@simplewebauthn/server';
generateRegistrationOptions(${options});
check(${options});
server.generateRegistrationOptions(${options});`;
  const found = scan(source);
  expect(found.observations).toEqual([]);
  expect(
    found.gaps.map(({ pattern, reason, span }) => [
      pattern,
      reason,
      span?.startLine,
    ]),
  ).toEqual([
    ["webauthn-offers", "unsupported-syntax", 4],
    ["verifier-allowlist", "unsupported-syntax", 5],
    ["webauthn-offers", "unsupported-syntax", 6],
  ]);
});

test("does not resolve an indirect factory or type-only import", () => {
  const source = `import {generateRegistrationOptions} from '@simplewebauthn/server';
import type {verifyRegistrationResponse} from '@simplewebauthn/server';
const factory = generateRegistrationOptions;
factory(${options});
let alias;
alias = generateRegistrationOptions;
alias(${options});
verifyRegistrationResponse(${options});`;
  expect(scan(source)).toEqual({
    observations: [],
    gaps: [
      expect.objectContaining({
        pattern: "webauthn-offers",
        reason: "unsupported-syntax",
      }),
      expect.objectContaining({
        pattern: "webauthn-offers",
        reason: "unsupported-syntax",
      }),
      expect.objectContaining({
        pattern: "verifier-allowlist",
        reason: "unsupported-syntax",
      }),
    ],
  });
});

test("honors parameter, block, destructured, and hoisted local bindings", () => {
  const call = `generateRegistrationOptions(${options});`;
  const browser = `navigator.credentials.create({publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -8}]}});`;
  const source = `${serverImport}
function byParameter(generateRegistrationOptions: Function) { ${call} }
function byHoist() { ${call} function generateRegistrationOptions() {} }
{ ${call} const {generateRegistrationOptions} = local; }
function browserByVar() { ${browser} { var navigator = local; } }
${call}
${browser}`;
  const found = scan(source);
  expect(found.observations.map(({ span }) => span.startLine)).toEqual([6, 7]);
  expect(
    found.gaps.map(({ reason, span }) => [reason, span?.startLine]),
  ).toEqual([
    ["unsupported-syntax", 2],
    ["unsupported-syntax", 3],
    ["unsupported-syntax", 4],
    ["unsupported-syntax", 5],
  ]);
});

test("a malformed block import invalidates otherwise recognizable source", () => {
  const malformed = `${serverImport}
generateRegistrationOptions(${options});
if (enabled) {
  import { verifyRegistrationResponse } from '@simplewebauthn/server';
  verifyRegistrationResponse(${options});
}`;
  const result = scan(malformed);
  expect(result.observations).toEqual([]);
  expect(
    result.gaps.map(({ reason, span }) => [reason, span?.startLine]),
  ).toEqual(Array.from({ length: 3 }, () => ["parse-error", 4]));
});

test.each([
  "if (enabled) { import Hidden = require('other'); }",
  "namespace Box { import { Hidden } from 'other'; }",
  "namespace Box { import Hidden = require('other'); }",
])("misplaced imports invalidate earlier configuration: %s", (statement) => {
  const result = scan(
    `${serverImport}
generateRegistrationOptions(${options});
${statement}`,
    { patterns: ["webauthn-offers"] },
  );
  expect(result).toMatchObject({
    observations: [],
    gaps: [
      {
        pattern: "webauthn-offers",
        reason: "parse-error",
        span: { startLine: 3 },
      },
    ],
  });
});

test("allows namespace aliases and imports in ambient external modules", () => {
  const result = scan(`namespace Box {
  export namespace Inner { export const value = 1; }
  export import Alias = Inner;
}
declare module "virtual" {
  import type { Input } from "other";
  export type Value = Input;
}
${browserCall};`);
  expect(result.gaps).toEqual([]);
  expect(result.observations).toMatchObject([{ value: [-7] }]);
});

test("duplicate lexical declarations invalidate JS configuration evidence", () => {
  const result = scan(
    `${serverImport}
let label = "first";
let label = "second";
generateRegistrationOptions(${options});`,
    { language: "javascript" },
  );
  expect(result.observations).toEqual([]);
  expect(result.gaps.map(({ reason }) => reason)).toEqual([
    "parse-error",
    "parse-error",
    "parse-error",
  ]);
});

test.each([
  "{ let label; var label; }",
  "{ var label; let label; }",
  "{ let label; if (enabled) { var { value: label } = fallback; } }",
  "{ if (enabled) { var label; } let label; }",
])("rejects var names that cross lexical declarations: %s", (statement) => {
  const result = scan(
    `${serverImport}
generateRegistrationOptions(${options});
${statement}`,
    { language: "javascript", patterns: ["webauthn-offers"] },
  );
  expect(result).toMatchObject({
    observations: [],
    gaps: [
      {
        pattern: "webauthn-offers",
        reason: "parse-error",
        span: { startLine: 3 },
      },
    ],
  });
});

test("allows lexical names outside the var hoisting path", () => {
  const result = scan(
    `{
  let label;
  function nested() { var label; }
}
{ var label; }
${browserCall};`,
    { language: "javascript" },
  );
  expect(result.gaps).toEqual([]);
  expect(result.observations).toMatchObject([{ value: [-7] }]);
});

test.each(["javascript", "typescript"] as const)(
  "implicit modules reject with in %s",
  (language) => {
    const source = `${browserCall};\nwith (context) {}`;
    const settings = { language, patterns: ["webauthn-offers"] as const };
    expect(scan(source, settings)).toMatchObject({
      observations: [{ value: [-7] }],
      gaps: [],
    });
    expect(scan(source, { ...settings, strictModule: true })).toMatchObject({
      observations: [],
      gaps: [{ reason: "parse-error", span: { startLine: 2 } }],
    });
  },
);

test("implicit modules do not let eval add local bindings", () => {
  const source = `eval("0");\n${browserCall};`;
  const settings = { language: "javascript" as const };
  expect(scan(source, settings)).toMatchObject({
    observations: [],
    gaps: [{ pattern: "webauthn-offers", reason: "unsupported-syntax" }],
  });
  expect(scan(source, { ...settings, strictModule: true })).toMatchObject({
    observations: [{ value: [-7] }],
    gaps: [],
  });
});

test("strict directives keep block functions from shadowing later browser calls", () => {
  const use = `{ function navigator() {} }\n${browserCall};`;
  const settings = { language: "javascript" as const };
  for (const source of [
    `"custom directive"; 'use strict';\n${use}`,
    `function check() { "use strict";\n${use}\n}`,
  ]) {
    expect(scan(source, settings)).toMatchObject({
      observations: [{ value: [-7] }],
      gaps: [],
    });
  }
  const escaped = String.raw`"use\x20strict";`;
  expect(scan(`${escaped}\n${use}`, settings)).toMatchObject({
    observations: [],
    gaps: [{ pattern: "webauthn-offers", reason: "unsupported-syntax" }],
  });
});

test.each([
  "{ { function navigator() {} } let navigator; }",
  "try {} catch ({ navigator }) { { function navigator() {} } }",
])(
  "a lexical declaration can prevent legacy block-function hoisting: %s",
  (block) => {
    const result = scan(`${block}\n${browserCall};`, {
      language: "javascript",
    });
    expect(result).toMatchObject({
      observations: [{ value: [-7] }],
      gaps: [],
    });
  },
);

test("does not resolve the browser global inside a merged namespace", () => {
  const browser =
    "navigator.credentials.create({publicKey: {pubKeyCredParams: [{type: 'public-key', alg: -7}]}});";
  const result = scan(`namespace Box { export const navigator = local; }
namespace Box { ${browser} }
${browser}`);
  expect(result.observations.map(({ span }) => span.startLine)).toEqual([3]);
  expect(result.gaps).toMatchObject([
    {
      pattern: "webauthn-offers",
      reason: "unsupported-syntax",
      span: { startLine: 2 },
    },
  ]);
});

test("keeps body variables separate from default parameter initializers", () => {
  const result = scan(`const credential = outerValue;
function inspect(value = (() => { if (credential.byteLength > 16) throw 0; })()) {
  var credential = bodyValue;
  if (credential.byteLength > 32) throw 0;
}`);
  expect(result.observations).toEqual([]);
  expect(
    result.gaps.map(({ reason, span }) => [reason, span?.startLine]),
  ).toEqual([
    ["unbound-field", 2],
    ["unbound-field", 4],
  ]);
});

test("evaluates a computed method name outside the method's parameter scope", () => {
  const result = scan(`const credential = outer;
const methods = {
  [(() => { if (credential.byteLength > 16) throw 0; return "check"; })()](credential) {
    if (credential.byteLength > 32) throw 0;
  }
};`);
  expect(result.observations).toEqual([]);
  expect(
    result.gaps.map(({ reason, span }) => [reason, span?.startLine]),
  ).toEqual([
    ["unbound-field", 3],
    ["unbound-field", 4],
  ]);
});

test("method keys and decorators see the enclosing bindings", () => {
  const result = scan(`class Box {
  @decorate(${browserCall})
  [getName(${browserCall})](
    @decorate(${browserCall}) navigator: Navigator,
  ) {
    ${browserCall};
  }
}`);
  expect(result.observations.map(({ span }) => span.startLine)).toEqual([
    2, 3, 4,
  ]);
  expect(result.gaps).toMatchObject([
    {
      pattern: "webauthn-offers",
      reason: "unsupported-syntax",
      span: { startLine: 6 },
    },
  ]);
});

test.each([
  `navigator.credentials[("create")]`,
  `navigator[("credentials")][("create")]`,
  `navigator.credentials[method]`,
  `navigator[key].create`,
])("reports computed member calls as uncovered: %s", (callee) => {
  const result = scan(`${callee}(${browserOptions});`);
  expect(result).toMatchObject({
    observations: [],
    gaps: [{ pattern: "webauthn-offers", reason: "unsupported-syntax" }],
  });
});

test.each([
  `import * as api from '@simplewebauthn/server';`,
  `import api = require('@simplewebauthn/server');`,
])(
  "an unknown member of the known server package cannot clear either pattern: %s",
  (declaration) => {
    const call = `api[method](${options});`;
    expect(scan(`${declaration}\n${call}`)).toMatchObject({
      observations: [],
      gaps: [
        { pattern: "webauthn-offers", reason: "unsupported-syntax" },
        { pattern: "verifier-allowlist", reason: "unsupported-syntax" },
      ],
    });
    expect(scan(`import * as api from 'other';\n${call}`)).toEqual({
      observations: [],
      gaps: [],
    });
  },
);

test.each(["?", "!"])(
  "object property marker %s invalidates the inspected offer",
  (marker) => {
    const result = scan(`${browserCall};
navigator.credentials.create({publicKey: {pubKeyCredParams: [{type: 'public-key', alg${marker}: -7}]}});
`);
    expect(result.observations).toEqual([]);
    expect(
      result.gaps.map(({ reason, span }) => [reason, span?.startLine]),
    ).toEqual(Array.from({ length: 3 }, () => ["parse-error", 2]));
  },
);

test("a comma-wrapped verifier call is uncovered", () => {
  const result = scan(
    `${serverImport}\n(0, verifyRegistrationResponse)(${options});`,
  );
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([
    {
      pattern: "verifier-allowlist",
      reason: "unsupported-syntax",
      span: { startLine: 2 },
    },
  ]);
});

test("each recognized API in a conditional callee stays uncovered", () => {
  const result = scan(
    `${serverImport}\n(enabled ? verifyRegistrationResponse : generateRegistrationOptions)(${options});`,
  );
  expect(result.observations).toEqual([]);
  expect(result.gaps.map(({ pattern, reason }) => [pattern, reason])).toEqual([
    ["verifier-allowlist", "unsupported-syntax"],
    ["webauthn-offers", "unsupported-syntax"],
  ]);
});

test("reports exact size limits with manifest-compatible units and constraints", () => {
  const found = scan(`function check(credential: Uint8Array, encoded: string) {
  if (credential.byteLength > 1_024) { throw new Error('too large'); }
  if (encoded.length !== 0) throw new Error('wrong width');
  if (16 !== credential.byteLength) throw new Error('wrong width');
  if (other.length > 2000) throw new Error('unmapped');
}`);
  expect(found.gaps).toEqual([]);
  expect(found.observations).toEqual([
    expect.objectContaining({
      field: "credential-bytes",
      limit: 1024,
      unit: "bytes",
      constraint: "maximum",
    }),
    expect.objectContaining({
      field: "credential-text",
      limit: 0,
      unit: "characters",
      constraint: "fixed-width",
    }),
    expect.objectContaining({
      field: "credential-bytes",
      limit: 16,
      unit: "bytes",
      constraint: "fixed-width",
    }),
  ]);
});

test("does not equate an unconstrained UTF-16 length to a general character limit", () => {
  const result = scan("if (encoded.length > 15) throw 0;", {
    fields: [{ ...encoded, encoding: "utf8" }],
  });
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([
    { pattern: "length-guard", reason: "unbound-field" },
  ]);
});

test.each([
  ["if (credential.length > 15) throw 0;", "unbound-field"],
  ["if (credential.byteLength > limit) throw 0;", "dynamic-value"],
  ["if (credential.byteLength > 9007199254740992) throw 0;", "dynamic-value"],
  ["if (credential.byteLength > -1) throw 0;", "dynamic-value"],
  ["if (credential['byteLength'] > 15) throw 0;", "unsupported-syntax"],
  ["if (credential.byteLength >= 15) throw 0;", "unsupported-syntax"],
  ["if (credential.byteLength > 15 && enabled) throw 0;", "unsupported-syntax"],
  ["if (credential.byteLength > 15) { log(); throw 0; }", "unsupported-syntax"],
])("reports a gap for an unresolved guard: %s", (source, reason) => {
  expect(scan(source)).toEqual({
    observations: [],
    gaps: [expect.objectContaining({ pattern: "length-guard", reason })],
  });
});

test("does not attach a size limit to distinct lexical bindings of the mapped name", () => {
  const source = `function declared(credential: Uint8Array) { if (credential.byteLength > 16) throw 0; }
function other(credential: ArrayBuffer) { if (credential.byteLength > 32) throw 0; }`;
  const found = scan(source);
  expect(found.observations).toEqual([]);
  expect(
    found.gaps.map(({ reason, span }) => [reason, span?.startLine]),
  ).toEqual([
    ["unbound-field", 1],
    ["unbound-field", 2],
  ]);
  expect(
    scan(source.split("\n")[0] ?? "", {
      fields: [credential, { ...credential, field: "other" }],
    }),
  ).toMatchObject({
    observations: [],
    gaps: [{ reason: "unbound-field" }],
  });
});

test("invalid syntax invalidates earlier facts and emits only safe spans", () => {
  const source = `${serverImport}\ngenerateRegistrationOptions(${options});\nconst broken =`;
  expect(
    scan(source, {
      patterns: ["webauthn-offers", "postgres-column", "length-guard"],
    }),
  ).toEqual({
    observations: [],
    gaps: [
      {
        pattern: "webauthn-offers",
        reason: "parse-error",
        span: { startLine: 3, startColumn: 15, endLine: 3, endColumn: 15 },
      },
      {
        pattern: "length-guard",
        reason: "parse-error",
        span: { startLine: 3, startColumn: 15, endLine: 3, endColumn: 15 },
      },
    ],
  });
});

test("accepts signed algorithm endpoints and the largest safe size", () => {
  const found = scan(`${serverImport}
generateRegistrationOptions({supportedAlgorithmIDs: [-2147483648, 2147483647, 0x10, 0b11, 0o7]});
if (credential.byteLength > 9_007_199_254_740_991) throw 0;`);
  expect(found.gaps).toEqual([]);
  expect(found.observations).toEqual([
    expect.objectContaining({ value: [-2147483648, 2147483647, 16, 3, 7] }),
    expect.objectContaining({ limit: 9007199254740991 }),
  ]);
});

test("fails closed on AST depth, parser recursion, node count, and excess evidence", () => {
  const deep = (depth: number) =>
    `const x = ${"(".repeat(depth)}0${")".repeat(depth)};`;
  expect(() => scan(deep(300))).toThrow(SourceScanLimit);
  expect(() => scan(deep(12_000))).toThrow(SourceScanLimit);
  expect(() => scan("let x;\n".repeat(30_000))).toThrow(SourceScanLimit);
  const receipts = `${serverImport}\n${`generateRegistrationOptions(${options});\n`.repeat(1024)}`;
  expect(scan(receipts).observations).toHaveLength(1024);
  expect(() =>
    scan(`${receipts}generateRegistrationOptions(${options});`),
  ).toThrow(SourceScanLimit);
});
