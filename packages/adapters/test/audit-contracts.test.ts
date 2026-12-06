import auditExample from "../../../examples/audit-environment.json" with { type: "json" };
import { expect, test } from "vitest";
import {
  decodeDocument,
  type EnvironmentDocument,
  payloadDigest,
  type RuleConfigurationDocument,
} from "../src/contracts/index.ts";

const component = {
  id: "a",
  kind: "application",
  version: "2.4.1-rc.2",
  coverage: "unknown",
  operations: ["registration", "authentication"],
} satisfies EnvironmentDocument["components"][number];
const scope = {
  id: "offer",
  component: "a",
  operation: "registration",
  coverage: "partial",
  provenance: {
    source: "unopened-file",
    at: "2026-12-05T00:00:00Z",
    kind: "static-source",
    version: null,
    artifactDigest: null,
  },
} as const;
const fact = {
  ...scope,
  kind: "configuration",
  key: "registration-offers",
  value: [-7, -48],
} satisfies EnvironmentDocument["facts"][number];
const environment = {
  kind: "environment",
  schemaVersion: "1.0",
  id: "example",
  rp: "rp",
  asOf: "2026-12-06T00:00:00Z",
  components: [component, { ...component, id: "A" }],
  facts: [fact],
  sources: [{ id: "unopened-file", component: "a", language: "typescript" }],
} satisfies EnvironmentDocument;
const waiver = {
  id: "W1",
  rule: "DATA-CONFIG",
  rp: "rp",
  environment: "example",
  component: "a",
  revision: "1",
  condition: "configuration_registration_registration-offers",
  owner: "app-team",
  issue: "ISSUE-1",
  reason: "Review the observed offers.",
  expiresAt: "2027-01-01T00:00:00Z",
} satisfies RuleConfigurationDocument["waivers"][number];
const rules = {
  kind: "rule-configuration",
  schemaVersion: "1.0",
  rules: [
    { id: "DATA-ROSTER", maxOmittedAccounts: 0 },
    { id: "DATA-CONFIG", requireObserved: true },
  ],
  exclusions: [],
  waivers: [waiver],
} satisfies RuleConfigurationDocument;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

test("normalizes audit tables without reordering offers or collapsing provenance", () => {
  const observed = {
    ...fact,
    id: "Observed",
    value: null,
    provenance: { ...fact.provenance, kind: "observed" },
  };
  const decoded = decodeDocument(
    encode({ ...environment, facts: [fact, observed] }),
  );
  if (decoded.kind !== "environment") throw new Error("Expected environment");
  expect(decoded.components.map(({ id }) => id)).toEqual(["A", "a"]);
  expect(decoded.components[1]?.operations).toEqual([
    "authentication",
    "registration",
  ]);
  expect(decoded.facts).toMatchObject([
    { id: "Observed", value: null, provenance: { kind: "observed" } },
    { id: "offer", value: [-7, -48], provenance: { kind: "static-source" } },
  ]);
  const reordered = decodeDocument(
    encode({
      ...environment,
      components: [...environment.components].reverse(),
      facts: [observed, fact],
    }),
  );
  expect(payloadDigest("environment", reordered)).toBe(
    payloadDigest("environment", decoded),
  );
  const reversedOffers = decodeDocument(
    encode({
      ...environment,
      facts: [observed, { ...fact, value: [-48, -7] }],
    }),
  );
  expect(payloadDigest("environment", reversedOffers)).not.toBe(
    payloadDigest("environment", decoded),
  );
  const configured = decodeDocument(encode(rules));
  expect(configured).toMatchObject({
    rules: [
      { id: "DATA-CONFIG" },
      { id: "DATA-ROSTER", maxOmittedAccounts: 0 },
    ],
    waivers: [{ id: "W1", expiresAt: "2027-01-01T00:00:00.000Z" }],
  });
});

test("accepts exact compatibility declarations and rejects unbound or duplicate claims", () => {
  const synthetic = auditExample.compatibility[0];
  if (!synthetic) throw new Error("Expected synthetic target");
  const target = {
    ...synthetic,
    component: "a",
    request: {
      ...synthetic.request,
      scope: {
        ...synthetic.request.scope,
        environment: "example",
        verifier: "a",
        verifierBuild: component.version,
      },
    },
  };
  const doc = { ...environment, compatibility: [target] };
  expect(decodeDocument(encode(doc))).toMatchObject({
    compatibility: [{ id: target.id, request: { maxAgeMs: 2592000000 } }],
  });
  for (const [compatibility, path] of [
    [[{ ...target, component: "absent" }], "/compatibility/0/component"],
    [[synthetic, target], "/compatibility/0/component"],
    [[target, { ...target, id: "duplicate" }], "/compatibility/1"],
    [
      [
        {
          ...target,
          request: {
            ...target.request,
            scope: { ...target.request.scope, environment: "foreign" },
          },
        },
      ],
      "/compatibility/0/request/scope/environment",
    ],
    [
      [
        {
          ...target,
          request: {
            ...target.request,
            scope: { ...target.request.scope, verifierBuild: "old" },
          },
        },
      ],
      "/compatibility/0/request/scope/verifierBuild",
    ],
    [
      [
        {
          ...target,
          request: {
            ...target.request,
            scope: { ...target.request.scope, verifier: "foreign" },
          },
        },
      ],
      "/compatibility/0/request/scope/verifier",
    ],
  ] as const) {
    expect(() => decodeDocument(encode({ ...doc, compatibility }))).toThrow(
      expect.objectContaining({ code: "INVALID_DOCUMENT", path }),
    );
  }
  const raw = JSON.stringify(doc).replace(
    '"maxAgeMs":2592000000',
    '"maxAgeMs":2592000000.000000000000001',
  );
  expect(() => decodeDocument(Buffer.from(raw))).toThrow(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/compatibility/0/request/maxAgeMs",
    }),
  );
});

const representation = {
  ...scope,
  representation: "header",
  unit: "bytes",
  encoding: "unknown",
  field: "headers",
} as const;
const observation = {
  ...representation,
  kind: "size-observation",
  alg: -7,
  length: 7,
  bound: "lower-bound",
};
const limit = {
  ...representation,
  kind: "schema-limit",
  limit: 7,
  boundary: "inclusive",
};

test.each([
  [
    { ...environment, facts: [fact] },
    "[-7,-48]",
    "[-7.00000000000000001,-48]",
    "/facts/0/value/0",
  ],
  [
    { ...environment, facts: [observation] },
    '"alg":-7',
    '"alg":-7.00000000000000001',
    "/facts/0/alg",
  ],
  [
    { ...environment, facts: [observation] },
    '"length":7',
    '"length":7.00000000000000001',
    "/facts/0/length",
  ],
  [
    { ...environment, facts: [limit] },
    '"limit":7',
    '"limit":7.00000000000000001',
    "/facts/0/limit",
  ],
  [
    rules,
    '"maxOmittedAccounts":0',
    '"maxOmittedAccounts":1e-400',
    "/rules/0/maxOmittedAccounts",
  ],
])(
  "rejects fractional integer tokens at fixed paths %#",
  (input, from, to, path) => {
    expect(() =>
      decodeDocument(Buffer.from(JSON.stringify(input).replace(from, to))),
    ).toThrow(expect.objectContaining({ code: "INVALID_NUMBER", path }));
  },
);

test.each([
  { ...environment, sources: [] },
  { ...environment, sources: [{ ...environment.sources[0], component: "A" }] },
  {
    ...environment,
    sources: [{ ...environment.sources[0], path: "/private/source.ts" }],
  },
  { ...environment, facts: [{ ...fact, operation: "recovery" }] },
  { ...environment, facts: [{ ...fact, component: "other" }] },
  { ...environment, facts: [{ ...fact, key: "secret-config" }] },
  { ...environment, facts: [{ ...fact, value: [-7, -7] }] },
  {
    ...environment,
    facts: [
      {
        ...fact,
        provenance: { ...fact.provenance, at: "2026-12-06T00:00:00.001Z" },
      },
    ],
  },
  { ...environment, asOf: "2026-11-31T00:00:00Z" },
  { ...rules, waivers: [waiver, { ...waiver, id: "W2" }] },
  {
    ...rules,
    waivers: [{ ...waiver, expiresAt: "2027-01-01T00:00:00+00:00" }],
  },
  {
    ...rules,
    exclusions: [
      {
        rule: "DATA-ROSTER",
        rp: "rp",
        component: "a",
        revision: "1",
        reason: "Omit the roster.",
      },
    ],
  },
])("rejects unbound, open, or invalid audit data %#", (input) => {
  expect(() => decodeDocument(encode(input))).toThrow();
});

test("does not expose unknown field names or values in audit diagnostics", () => {
  expect(() =>
    decodeDocument(
      encode({
        ...environment,
        facts: [{ ...fact, "private-key": "private-value" }],
      }),
    ),
  ).toThrow(
    expect.objectContaining({ code: "INVALID_DOCUMENT", path: "/facts/0" }),
  );
});

test("rejects impossible byte identity and rounded round-trip sizes", () => {
  const roundTrip = {
    ...representation,
    kind: "round-trip-observation",
    encoding: "binary",
    before: 7,
    after: 7,
    integrity: "identical",
    leadingZero: "preserved",
    specimen: "inert-padding",
  };
  expect(
    decodeDocument(encode({ ...environment, facts: [roundTrip] })),
  ).toMatchObject({
    facts: [{ before: 7, after: 7, leadingZero: "preserved" }],
  });
  for (const invalid of [
    { ...roundTrip, after: 6 },
    { ...roundTrip, leadingZero: "lost" },
    { ...roundTrip, before: 0, after: 0 },
  ]) {
    expect(() =>
      decodeDocument(encode({ ...environment, facts: [invalid] })),
    ).toThrow(expect.objectContaining({ code: "INVALID_DOCUMENT" }));
  }
  const rounded = JSON.stringify({
    ...environment,
    facts: [roundTrip],
  }).replace('"before":7', '"before":7.00000000000000001');
  expect(() => decodeDocument(Buffer.from(rounded))).toThrow(
    expect.objectContaining({
      code: "INVALID_NUMBER",
      path: "/facts/0/before",
    }),
  );
});

test("source selectors cannot widen component or language scope", () => {
  const declared = auditExample.sources.find(({ id }) => id === "example-code");
  const field = declared?.fields[0];
  if (!declared || !field)
    throw new Error("Expected synthetic source selector");
  const mapped = { ...declared, component: "a", fields: [field] };
  expect(
    decodeDocument(encode({ ...environment, sources: [mapped], facts: [] })),
  ).toMatchObject({
    sources: [{ id: "example-code", fields: [{ field: field.field }] }],
  });
  for (const [source, pointer] of [
    [{ ...mapped, patterns: ["postgres-column"] }, "/sources/0/patterns/0"],
    [
      { ...mapped, fields: [{ ...field, operation: "transport" }] },
      "/sources/0/fields/0",
    ],
    [
      { ...mapped, fields: [field, { ...field, field: "different" }] },
      "/sources/0/fields/1",
    ],
  ] as const)
    expect(() =>
      decodeDocument(encode({ ...environment, sources: [source], facts: [] })),
    ).toThrow(
      expect.objectContaining({ code: "INVALID_DOCUMENT", path: pointer }),
    );
});
