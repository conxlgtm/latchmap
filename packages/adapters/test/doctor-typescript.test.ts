import { expect, test } from "vitest";
import { SourceScanLimit, type SourceScanInput } from "../src/source/scan.ts";
import { inspectDoctorTypescript } from "../src/source/typescript.ts";

const better = `import { betterAuth as server } from "better-auth";
import { passkey as pk } from "@better-auth/passkey";`;
const simple =
  'import { verifyAuthenticationResponse as verify } from "@simplewebauthn/server";';
const usage =
  "void v.authenticationInfo.credentialID; void v.authenticationInfo.userVerified;";
const all = ["present", "present", "present", "present"];
const noHook = ["present", "not-seen", "not-checked", "not-checked"];
const noReads = ["present", "present", "not-seen", "not-seen"];

function scan(text: string, options: Partial<SourceScanInput> = {}) {
  return inspectDoctorTypescript({
    text,
    language: "typescript",
    jsx: false,
    patterns: [],
    fields: [],
    ...options,
  });
}
function states(text: string) {
  return scan(text).map(({ state }) => state);
}
function config(options = "") {
  return (
    better +
    "\nexport const auth = server({ appName: 'Synthetic', plugins: [pk(" +
    options +
    ")] });"
  );
}
function hook(body: string) {
  return config(
    `{ authentication: { afterVerification({ verification: v }) { ${body} } } }`,
  );
}

test("a server plugin, callback and two result reads answer different questions", () => {
  expect(states(config())).toEqual(noHook);
  expect(
    states(
      config(
        "{ registration: { afterVerification({ verification: v }) { " +
          usage +
          " } } }",
      ),
    ),
  ).toEqual(noHook);
  expect(states(hook(""))).toEqual(noReads);
  expect(states(hook(usage))).toEqual(all);
  expect(scan(config())).toMatchObject([
    { id: "server-passkey", span: { startLine: 3 } },
    { id: "auth-hook", span: { startLine: 3 } },
    { id: "credential-use", span: { startLine: 3 } },
    { id: "uv-use", span: { startLine: 3 } },
  ]);
});

test.each([
  "afterVerification: async ({ verification }) => { void verification.authenticationInfo.credentialID; void verification.authenticationInfo.userVerified }",
  "async afterVerification({ verification: v, clientData }) { " + usage + " }",
  "afterVerification: function(ctx) { void ctx.verification.authenticationInfo.credentialID; void ctx.verification.authenticationInfo.userVerified; }",
  'afterVerification({ "verification": v }) { ' + usage + " }",
  "afterVerification({ verification: v, ...rest }) { " + usage + " }",
])("reads the bound result in a literal callback %s", (callback) => {
  const text = config(
    '{ rpName: "Synthetic", authentication: { ' + callback + " } }",
  );
  expect(
    scan(text, { language: "javascript" }).map(({ state }) => state),
  ).toEqual(all);
});

test("looks through lexical scopes but never substitutes a same-spelled identifier", () => {
  expect(
    states(
      hook(`
    function shadow(v: unknown) { ${usage} }
    const unrelated = { v: {} };
    void unrelated.v.authenticationInfo.userVerified;
    type T = typeof v.authenticationInfo.credentialID;
    { ${usage} const v = unrelated; }
    try {} catch (v) { ${usage} }
    for (const v of others) { ${usage} }
    void clientData.id;
    void v.verified;
    // v.authenticationInfo.credentialID
    const bait = "v.authenticationInfo.userVerified";
  `),
    ),
  ).toEqual(noReads);
  expect(states(hook("function later() { " + usage + " }"))).toEqual(all);
  expect(
    states(
      config(
        "{ authentication: { afterVerification({ clientData: v }) { " +
          usage +
          " } } }",
      ),
    ),
  ).toEqual(noReads);
});

test.each([
  "options",
  "{ ...options }",
  "{ [name]: options }",
  "{ authentication: { afterVerification() {} }, ...other }",
  "{ authentication: { afterVerification() {}, [name]() {} } }",
  "{ authentication: { afterVerification() {}, afterVerification() {} } }",
  "{ authentication: {}, authentication: {} }",
  "{ authentication: { afterVerification: handler } }",
  "{ authentication: getSettings() }",
])("keeps the server call when its hook is unresolved in %s", (options) => {
  expect(states(config(options))).toEqual([
    "present",
    "unknown",
    "unknown",
    "unknown",
  ]);
});

test.each([
  better + " const plugin = pk();",
  better + " function make() { return server({plugins:[pk()]}); }",
  better + " server({ plugins:[pk()], plugins: [] });",
  better + " server({ plugins:[pk()], ...config });",
  better + " server({ plugins:[someFactory()] });",
  better + " server({ plugins:external });",
  better + " server({ plugins:[pk()] }); const pk = () => ({});",
  simple + " const check = verify; const v = await check(opts); " + usage,
])("indirect server selection cannot earn a witness in %s", (text) => {
  expect(states(text)).toContain("unknown");
  expect(states(text)).not.toContain("present");
});

test.each([
  'import type { verifyAuthenticationResponse as verify } from "@simplewebauthn/server"; const v = await verify(opts); ' +
    usage,
  'import { type passkey as pk } from "@better-auth/passkey"; import {betterAuth as server} from "better-auth";server({plugins:[pk()]});',
  "const verifyAuthenticationResponse = () => ({}); const v = await verifyAuthenticationResponse(opts); " +
    usage,
  "const view = <div>verifyAuthenticationResponse(opts)</div>;",
  simple +
    " async function login(verify) { const v = await verify(opts); " +
    usage +
    " }",
  better + " function test(server, pk) { return server({plugins: [pk()]}) }",
  simple + ' // verify(opts)\n const text = "verify(opts)";',
])("ignores type-only, shadowed and unrelated calls in %s", (text) => {
  expect(
    scan(text, { jsx: true }).some(({ state }) => state === "present"),
  ).toBe(false);
});

test.each([
  [
    'import {passkeyClient} from "@better-auth/passkey/client"; passkeyClient();',
    "client-only",
  ],
  [
    'import {verifyRegistrationResponse} from "@simplewebauthn/server"; verifyRegistrationResponse(opts);',
    "registration-only",
  ],
  [simple, "import-only"],
])(
  "explains the unsupported subject without inventing a location for %s",
  (text, reason) => {
    const facts = scan(text);
    expect(facts).toHaveLength(4);
    for (const fact of facts)
      expect(fact).toMatchObject({ state: "not-checked", span: null, reason });
  },
);

test("a direct verifier read need not be in a successful branch", () => {
  const start =
    simple + " async function authenticate() { const v = await verify(opts); ";
  expect(states(start + "if (!v.verified) { " + usage + " } }")).toEqual([
    "present",
    "not-checked",
    "present",
    "present",
  ]);
  expect(states(start + "void v.verified; void response.id; }")).toEqual([
    "present",
    "not-checked",
    "not-seen",
    "not-seen",
  ]);
  expect(states(start + "function f(v) { " + usage + " } }")).toEqual([
    "present",
    "not-checked",
    "not-seen",
    "not-seen",
  ]);
});

test.each([
  "const v = verify(opts);",
  "let v = await verify(opts);",
  "const { result: v } = await verify(opts);",
  "verify(opts);",
])("does not assign a verified result to %s", (binding) => {
  expect(states(simple + binding + usage)).toEqual([
    "present",
    "not-checked",
    "unknown",
    "unknown",
  ]);
});

test.each([
  "const other = v; void other.authenticationInfo.credentialID;",
  "void v.authenticationInfo[field];",
  "v = other; " + usage,
  "({ v } = unrelated); " + usage,
  "v.authenticationInfo = other; " + usage,
])("does not trust indirect or modified result fields in %s", (body) => {
  expect(states(hook(body))).toEqual([
    "present",
    "present",
    "unknown",
    "unknown",
  ]);
});

test("a write to one field is not a read and leaves the other field independent", () => {
  expect(
    states(
      hook(
        "v.authenticationInfo.userVerified = true; void v.authenticationInfo.credentialID;",
      ),
    ),
  ).toEqual(["present", "present", "present", "unknown"]);
});

test("gives each app and verifier its own answers even when the names coincide", () => {
  const first = config();
  const second = hook(usage)
    .slice(better.length)
    .replace("const auth", "const second");
  expect(states(first + second)).toEqual([...noHook, ...all]);
  expect(
    states(
      simple +
        "{ const v = await verify(a); void v.authenticationInfo.credentialID; }" +
        "{ const v = await verify(b); void v.authenticationInfo.userVerified; }",
    ),
  ).toEqual([
    "present",
    "not-checked",
    "present",
    "not-seen",
    "present",
    "not-checked",
    "not-seen",
    "present",
  ]);
});

test("spans use UTF-16 columns and never quote code or diagnostics", () => {
  const text =
    simple +
    "\r\nconst v = await verify(opts);\r\n/*🍏*/ void v.authenticationInfo.credentialID;";
  expect(scan(text)[2]).toEqual({
    id: "credential-use",
    state: "present",
    reason: "credential-reference",
    span: { startLine: 3, startColumn: 13, endLine: 3, endColumn: 46 },
  });
  const bad = scan(hook(usage) + "\nconst PRIVATE_SENTINEL = ;");
  expect(bad.map(({ state }) => state)).toEqual(Array(4).fill("unknown"));
  expect(JSON.stringify(bad)).not.toContain("PRIVATE_SENTINEL");
});

test("rejects excess observations and AST depth without returning a partial report", () => {
  const many = (count: number) => simple + "verify(opts);".repeat(count);
  expect(scan(many(255))).toHaveLength(1020);
  expect(scan(many(256))).toHaveLength(1024);
  expect(() => scan(many(257))).toThrow(SourceScanLimit);
  expect(() => scan(simple + "(".repeat(260) + "1" + ")".repeat(260))).toThrow(
    SourceScanLimit,
  );
});

test("names the registration callback without crediting it for later authentication", () => {
  const facts = scan(config("{ registration: { afterVerification() {} } }"));
  expect(facts[1]).toMatchObject({
    state: "not-seen",
    reason: "registration-hook-only",
  });
});

test("an unknown property write makes both possible result reads ambiguous", () => {
  expect(states(hook("v.authenticationInfo[key] = true; " + usage))).toEqual([
    "present",
    "present",
    "unknown",
    "unknown",
  ]);
});

test("the callback is still present with an unsupported parameter", () => {
  for (const param of [
    "{ [field]: v }",
    "{ verification: v = dummy }",
    "...v",
    "{...v}",
    "v, extra",
  ]) {
    const facts = scan(
      config(
        "{ authentication: { afterVerification(" +
          param +
          ") { " +
          usage +
          " } } }",
      ),
    );
    expect(facts.map(({ state }) => state)).toEqual([
      "present",
      "present",
      "unknown",
      "unknown",
    ]);
    expect(facts[2]?.reason).toBe("unsupported-parameter");
  }
});

test("a direct browser credentials call points to the server without resolving a shadow", () => {
  expect(scan("navigator.credentials.get({ publicKey });")[0]).toEqual({
    id: "server-passkey",
    state: "not-checked",
    reason: "client-only",
    span: null,
  });
  expect(
    scan("function f(navigator) { navigator.credentials.get({ publicKey }); }"),
  ).toEqual([]);
});

test.each([
  "function f(){ const v = await verify(opts); }",
  "async function f(v = await verify(opts)) {}",
  "async function outer(){ const f = () => await verify(opts); }",
  "class Example { static { const v = await verify(opts); } }",
])("an illegal await leaves syntax unresolved in %s", (body) => {
  const facts = scan(simple + body, {
    language: "javascript",
    strictModule: true,
  });
  expect(facts).toHaveLength(4);
  for (const fact of facts)
    expect(fact).toMatchObject({ state: "unknown", reason: "parse-error" });
});

test.each([
  'v["authenticationInfo"].userVerified = false;',
  'v.authenticationInfo["userVerified"] = false;',
  '(v["authenticationInfo"]).userVerified = false;',
  "delete v[key].userVerified;",
])(
  "a non-dot write to UV cannot become a verified result read in %s",
  (write) => {
    const facts = scan(
      simple + "const v = await verify(opts); " + write + usage,
    );
    expect(facts[3]).toMatchObject({
      state: "unknown",
      reason: "modified-result",
    });
    expect(facts[2]?.state).toBe("present");
  },
);

test("the syntax budget still applies after a parse or binding error", () => {
  for (const bad of ["const broken: = 1;", "const x={key?: 1};"]) {
    expect(() => scan(bad + ";".repeat(100001))).toThrow(SourceScanLimit);
    expect(() => scan(bad + "(".repeat(260) + "1" + ")".repeat(260))).toThrow(
      SourceScanLimit,
    );
  }
});
