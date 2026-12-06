import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  capabilities,
  registry,
  registryDigest,
  type CapabilitiesDocument,
  type RegistryDocument,
} from "../src/contracts/capabilities.ts";
import { validated } from "../src/contracts/checked.ts";
import { decodeDocument } from "../src/contracts/read.ts";

const ajv = new Ajv2020({ strict: true, ownProperties: true });
const portableEvidence = ajv.compile(
  z.toJSONSchema(capabilities, { target: "draft-2020-12", io: "input" }),
);
const portableRegistry = ajv.compile(
  z.toJSONSchema(registry, { target: "draft-2020-12", io: "input" }),
);
const rsaKey = { type: "RSA", modulusBits: 2048, exponent: 65537 } as const;
const row: CapabilitiesDocument["entries"][number] = {
  id: "e1",
  alg: -7,
  operation: "verify-assertion",
  lane: "software-protocol",
  key: { type: "EC2", curve: "P-256" },
  peer: null,
  scope: {
    environment: "test-rp",
    browser: { state: "not-applicable" },
    browserBuild: { state: "not-applicable" },
    os: "synthetic",
    osBuild: "1.0",
    provider: "test-provider",
    authenticator: "protocol-test",
    firmware: { state: "not-applicable" },
    transport: "test-channel",
    uv: "required",
    discoverability: "not-required",
    backupRequirement: "not-required",
    assertionMode: "allowlisted",
    verifier: "test-verifier",
    verifierBuild: "2.0",
  },
  class: "observed",
  subtype: "software-protocol",
  source: "lab",
  at: "2028-02-29T00:00:00Z",
  expiresAt: null,
  confidence: "low",
  rationale: "Synthetic local test.",
  outcome: "positive",
  reason: "completed",
  steps: ["verified-signature", "fresh-assertion"],
  supersedes: null,
};
const oldPath = {
  alg: -257,
  lane: row.lane,
  key: rsaKey,
  scope: { ...row.scope, environment: "old-lab" },
};
const header = {
  kind: "capabilities",
  schemaVersion: "1.0",
  revision: "r1",
} as const;
const payload = {
  revision: "r1",
  sources: [
    { id: "lab", reference: "project:test-lab" },
    { id: "book", reference: "https://example.invalid/ref#sec-1.2" },
  ],
  algorithms: [
    { alg: -7, label: "ES256", source: "book" },
    { alg: -257, label: "RS256", source: "book" },
  ],
  capabilities: [row, { ...row, id: "E2", alg: -257, key: rsaKey }],
};
const snapshot: RegistryDocument = {
  kind: "registry",
  schemaVersion: "1.0",
  ...payload,
  contentDigest: registryDigest(payload),
};

function structural(patch: Record<string, unknown>, expected: boolean) {
  const entry = { ...row, ...patch };
  const file = { ...header, entries: [entry] };
  expect(portableEvidence(file)).toBe(expected);
  expect(capabilities.safeParse(file).success).toBe(expected);
  expect(portableRegistry({ ...snapshot, capabilities: [entry] })).toBe(
    expected,
  );
}

test("key constraints agree in the portable and runtime readers on each side", () => {
  for (const [alg, key, valid] of [
    [-257, row.key, false],
    [-257, { ...rsaKey, modulusBits: 1024 }, false],
    [-257, rsaKey, true],
    [-9, { type: "EC2", curve: "P-384" }, false],
    [-9, row.key, true],
    [-7, rsaKey, false],
    [-48, row.key, false],
    [-48, { type: "other", family: "AKP", parameterSet: "ML-DSA-44" }, true],
    [123456, rsaKey, true],
  ] as const) {
    structural({ alg, key }, valid);
    structural(
      {
        operation: "coexist",
        peer: { ...oldPath, alg, key },
        steps: ["old-retested", "new-retested"],
      },
      valid,
    );
  }
  structural({ alg: -257, key: null }, true);
});

test("incomplete and conflicting observations remain records, not structural failures", () => {
  for (const reason of ["timeout", "cancelled", "incomplete-setup"]) {
    structural(
      { outcome: "inconclusive", reason, steps: ["fresh-assertion"] },
      true,
    );
  }
  structural({ outcome: "positive", steps: [] }, true);
  structural({ class: "vendor-documentation", subtype: null, steps: [] }, true);
  const opposite = {
    ...row,
    id: "e2",
    outcome: "negative",
    reason: "definitive-unsupported",
    steps: ["fresh-assertion"],
  };
  const file = {
    ...header,
    entries: [{ ...row, scope: { ...row.scope, transport: null } }, opposite],
  };
  expect(portableEvidence(file)).toBe(true);
  const decoded = capabilities.parse(file);
  expect(decoded.entries.map((entry) => [entry.id, entry.outcome])).toEqual([
    ["e1", "positive"],
    ["e2", "negative"],
  ]);
  expect(decoded.entries[0]?.scope).toEqual({
    ...row.scope,
    transport: null,
    firmware: { state: "not-applicable" },
  });
});

test("class, subtype, outcome and completed steps cannot tell incompatible stories", () => {
  for (const patch of [
    { class: "standard" },
    { class: "assumption", subtype: null },
    { subtype: null },
    { subtype: "server-only" },
    { outcome: "negative", reason: "timeout", steps: [] },
    { outcome: "inconclusive", reason: "completed", steps: [] },
    { outcome: "negative", reason: "definitive-unsupported" },
    { outcome: "inconclusive", reason: "cancelled" },
    {
      operation: "create",
      scope: { ...row.scope, assertionMode: { state: "not-applicable" } },
      outcome: "negative",
      reason: "definitive-unsupported",
      steps: ["created"],
    },
    {
      operation: "sync",
      outcome: "inconclusive",
      reason: "timeout",
      steps: [
        "source-retested",
        "replica-retested",
        "fresh-assertion",
        "verified-signature",
      ],
    },
  ])
    structural(patch, false);
});

test("two named retests contradict a failed or inconclusive result without generic steps", () => {
  for (const [operation, steps, peer] of [
    ["coexist", ["new-retested", "old-retested"], oldPath],
    [
      "sync",
      ["source-retested", "replica-retested"],
      { ...oldPath, key: row.key, alg: row.alg },
    ],
  ] as const) {
    structural({ operation, steps, peer }, true);
    for (const [outcome, reason] of [
      ["negative", "definitive-unsupported"],
      ["inconclusive", "timeout"],
    ]) {
      structural({ operation, steps, peer, outcome, reason }, false);
      structural({ operation, steps: [steps[0]], peer, outcome, reason }, true);
    }
  }
});

test("the wire separates unrecorded keys and peer paths from malformed claims", () => {
  for (const valid of [
    null,
    { type: "EC2", curve: "P-384" },
    { type: "OKP", curve: "test-curve" },
    { type: "other", family: "example", parameterSet: "set.1" },
    { type: "RSA", modulusBits: 1, exponent: 3 },
    { type: "RSA", modulusBits: 4294967295, exponent: 4294967295 },
  ]) {
    structural({ alg: 123456, key: valid }, true);
    structural(
      { operation: "coexist", peer: { ...oldPath, alg: 123456, key: valid } },
      true,
    );
  }
  for (const invalid of [
    { state: "not-applicable" },
    { type: "EC2" },
    { type: "OKP", curve: "K", modulusBits: 1 },
    { ...rsaKey, modulusBits: 0 },
    { ...rsaKey, modulusBits: 4294967296 },
    { ...rsaKey, modulusBits: "2048" },
    { ...rsaKey, exponent: 1 },
    { ...rsaKey, exponent: 4 },
    { ...rsaKey, exponent: 3.5 },
    { ...rsaKey, exponent: 4294967297 },
    { type: "other", family: "example" },
    { type: "other", family: "example", parameterSet: "*" },
  ]) {
    structural({ alg: 123456, key: invalid }, false);
    structural(
      { operation: "coexist", peer: { ...oldPath, alg: 123456, key: invalid } },
      false,
    );
  }
  structural({ operation: "coexist", peer: null }, true);
  for (const peer of [
    {},
    { ...oldPath, alg: "-257" },
    { ...oldPath, lane: "any" },
    { ...oldPath, private: "input" },
  ])
    structural({ operation: "coexist", peer }, false);
  for (const field of ["key", "peer"]) {
    const incomplete = Object.fromEntries(
      Object.entries(row).filter(([name]) => name !== field),
    );
    const file = { ...header, entries: [incomplete] };
    expect(portableEvidence(file)).toBe(false);
    expect(capabilities.safeParse(file).success).toBe(false);
  }
});

test("operation controls assertion mode and whether a second path can be present", () => {
  const na = { state: "not-applicable" };
  for (const operation of [
    "create",
    "verify-registration",
    "assert",
    "verify-assertion",
    "coexist",
    "sync",
  ]) {
    const registration =
      operation === "create" || operation === "verify-registration";
    const pair = operation === "coexist" || operation === "sync";
    for (const mode of [na, null, "allowlisted", "discoverable", "unknown"]) {
      const valid = registration
        ? mode === na
        : mode !== na && mode !== "unknown";
      const scope = { ...row.scope, assertionMode: mode };
      structural({ operation, scope }, valid);
      structural({ operation, scope, peer: oldPath }, valid && pair);
      if (pair) structural({ operation, peer: { ...oldPath, scope } }, valid);
    }
  }
});

test("entries reject unknown fields, invalid scope and coerced values", () => {
  for (const patch of [
    { alg: -2147483649 },
    { alg: 2147483648 },
    { alg: 1.5 },
    { alg: "-7" },
    { alg: null },
    { scope: { ...row.scope, firmware: { state: "unknown" } } },
    {
      scope: {
        ...row.scope,
        browser: { state: "not-applicable", version: "1.0" },
      },
    },
    { scope: { ...row.scope, uv: true } },
    { scope: { ...row.scope, browserBuild: "1.*" } },
    { scope: {} },
    { scope: { ...row.scope, predicate: "test" } },
    { evaluate: "test" },
    { steps: ["offered"] },
    { steps: ["fresh-assertion", "fresh-assertion"] },
    { class: "reported" },
    { confidence: "certain" },
    { operation: "authenticate" },
    { lane: "all" },
    { source: "https://example.invalid" },
    { reason: "not-found" },
    { id: "private id" },
    { supersedes: { id: "e", rationale: " " } },
    { rationale: "\t" },
    { rationale: "𝄞".repeat(257) },
    { at: "2028-02-29T00:00:60Z" },
    { expiresAt: "2028-03-01T00:00:00+01:00" },
  ])
    structural(patch, false);
  structural({ alg: -2147483648 }, true);
  structural({ alg: 2147483647, rationale: "𝄞".repeat(256) }, true);
});

test("saved evidence rejects impossible dates and expiry at the observation instant", () => {
  for (const [fields, path, code] of [
    [{ at: "2027-02-29T00:00:00Z" }, "/entries/0/at", "INVALID_UTC"],
    [
      { expiresAt: "2028-02-29T00:00:00.0Z" },
      "/entries/0/expiresAt",
      "INVALID_CHRONOLOGY",
    ],
    [
      { expiresAt: "2028-02-28T23:59:59.999Z" },
      "/entries/0/expiresAt",
      "INVALID_CHRONOLOGY",
    ],
  ] as const) {
    expect(() =>
      validated(capabilities, { ...header, entries: [{ ...row, ...fields }] }),
    ).toThrowError(expect.objectContaining({ path, code }));
  }
});

test("supersession has one strictly later successor for the same scoped claim", () => {
  const newer = {
    ...row,
    id: "next",
    at: "2028-02-29T00:00:00.001Z",
    supersedes: { id: row.id, rationale: "Corrected local evidence." },
  };
  const file = { ...header, entries: [newer, row] };
  expect(capabilities.parse(file).entries.map((entry) => entry.id)).toEqual([
    "next",
    "e1",
  ]);
  for (const fields of [
    { supersedes: { id: "unbound", rationale: "Synthetic." } },
    { supersedes: { id: "next", rationale: "Synthetic." } },
    { scope: { ...row.scope, transport: { state: "not-applicable" } } },
    { scope: { ...row.scope, osBuild: "1.1" } },
    { scope: { ...row.scope, assertionMode: "discoverable" } },
    { key: { type: "EC2", curve: "P-384" } },
    { alg: -9 },
    { operation: "coexist" },
    { lane: "virtual-browser", subtype: "virtual-browser" },
    { class: "vendor-documentation", subtype: null, steps: [] },
    { at: "2028-02-29T00:00:00.000Z" },
    { at: "2028-02-28T23:59:59Z" },
  ]) {
    expect(() =>
      validated(capabilities, {
        ...file,
        entries: [{ ...newer, ...fields }, row],
      }),
    ).toThrowError(
      expect.objectContaining({ path: "/entries/0/supersedes/id" }),
    );
  }
  for (const [third, path] of [
    [{ ...newer, id: "fork" }, "/entries/2/supersedes/id"],
    [row, "/entries/2/id"],
  ] as const) {
    expect(() =>
      validated(capabilities, { ...file, entries: [...file.entries, third] }),
    ).toThrowError(expect.objectContaining({ path }));
  }
});

test("a supersession identifies both paths, even when two unknowns have the same spelling", () => {
  const pair = { ...row, operation: "coexist", peer: oldPath };
  const newer = {
    ...pair,
    id: "revision",
    at: "2028-03-01T00:00:00Z",
    supersedes: { id: row.id, rationale: "Corrected test." },
  };
  expect(
    capabilities.parse({ ...header, entries: [pair, newer] }).entries[1]
      ?.supersedes?.id,
  ).toBe(row.id);
  for (const change of [
    { alg: 123456 },
    { lane: "physical" },
    { key: { ...rsaKey, modulusBits: 3072 } },
    { key: { ...rsaKey, exponent: 3 } },
    { scope: { ...oldPath.scope, assertionMode: "discoverable" } },
    { scope: { ...oldPath.scope, environment: "other-lab" } },
  ]) {
    const file = {
      ...header,
      entries: [pair, { ...newer, peer: { ...oldPath, ...change } }],
    };
    expect(() => validated(capabilities, file)).toThrowError(
      expect.objectContaining({ path: "/entries/1/supersedes/id" }),
    );
  }
  for (const incomplete of [
    { key: null },
    { peer: null },
    { peer: { ...oldPath, key: null } },
    { scope: { ...row.scope, assertionMode: null } },
    { peer: { ...oldPath, scope: { ...oldPath.scope, environment: null } } },
    {
      operation: "sync",
      peer: { alg: row.alg, key: row.key, lane: row.lane, scope: row.scope },
    },
  ]) {
    const file = {
      ...header,
      entries: [
        { ...pair, ...incomplete },
        { ...newer, ...incomplete },
      ],
    };
    expect(() => validated(capabilities, file)).toThrowError(
      expect.objectContaining({ path: "/entries/1/supersedes/id" }),
    );
  }
});

test("registry digest ignores order, timestamp precision and header, but binds each semantic field", () => {
  const reordered = {
    ...snapshot,
    algorithms: snapshot.algorithms.toReversed(),
    sources: snapshot.sources.toReversed(),
    capabilities: snapshot.capabilities.toReversed().map((entry) => ({
      ...entry,
      at: "2028-02-29T00:00:00.000Z",
      steps: entry.steps.toReversed(),
    })),
  };
  expect(registryDigest(reordered)).toBe(snapshot.contentDigest);
  expect(registry.parse(reordered).contentDigest).toBe(snapshot.contentDigest);
  const otherHeader = {
    ...reordered,
    kind: "not-a-registry",
    schemaVersion: "2",
    contentDigest: "ignored",
  };
  expect(registryDigest(otherHeader)).toBe(snapshot.contentDigest);
  for (const change of [
    { revision: "r2" },
    {
      algorithms: [
        { alg: -7, label: "ESP256", source: "book" },
        snapshot.algorithms[1],
      ],
    },
    {
      sources: [
        { id: "lab", reference: "project:other-test" },
        snapshot.sources[1],
      ],
    },
    {
      capabilities: snapshot.capabilities.map((entry) => ({
        ...entry,
        scope: { ...entry.scope, transport: { state: "not-applicable" } },
      })),
    },
  ]) {
    expect(() => validated(registry, { ...snapshot, ...change })).toThrowError(
      expect.objectContaining({ path: "/contentDigest" }),
    );
  }
});

test("registry rejects undeclared and duplicate identities without exposing their values", () => {
  const missing = "synthetic-private-id";
  for (const [change, path] of [
    [
      {
        sources: [
          ...snapshot.sources,
          { id: "lab", reference: "project:other" },
        ],
      },
      "/sources/2/id",
    ],
    [
      {
        algorithms: [
          ...snapshot.algorithms,
          { alg: -7, label: "other", source: "lab" },
        ],
      },
      "/algorithms/2/alg",
    ],
    [
      { algorithms: [{ alg: -7, label: "ES256", source: missing }] },
      "/algorithms/0/source",
    ],
    [{ capabilities: [{ ...row, source: missing }] }, "/capabilities/0/source"],
    [{ capabilities: [{ ...row, alg: -9 }] }, "/capabilities/0/alg"],
    [
      {
        capabilities: [
          {
            ...row,
            operation: "coexist",
            peer: { ...oldPath, alg: -9, key: row.key },
          },
        ],
      },
      "/capabilities/0/peer/alg",
    ],
    [{ capabilities: [row, row] }, "/capabilities/1/id"],
  ] as const) {
    const run = () => validated(registry, { ...snapshot, ...change });
    expect(run).toThrowError(expect.objectContaining({ path }));
    expect(run).not.toThrowError(missing);
  }
});

test("registry citations are bounded data and algorithms use signed integers", () => {
  expect(portableRegistry(snapshot)).toBe(true);
  for (const change of [
    { sources: [{ id: "lab", reference: "../input" }] },
    { sources: [{ id: "lab", reference: "http://example.invalid/source" }] },
    {
      sources: [
        { id: "lab", reference: "https://user:pass@example.invalid/source" },
      ],
    },
    {
      sources: [
        { id: "lab", reference: `https://example.invalid/${"A".repeat(512)}` },
      ],
    },
    { sources: [{ id: "lab", reference: "project:../../source" }] },
    { algorithms: [{ alg: "-7", label: "ES256", source: "lab" }] },
    { algorithms: [{ alg: -2147483649, label: "ES256", source: "lab" }] },
    { algorithms: [{ alg: -7, label: "", source: "lab" }] },
    { contentDigest: "A".repeat(64) },
    { contentDigest: "0".repeat(63) },
    { predicate: "return true" },
  ]) {
    const invalid = { ...snapshot, ...change };
    expect(portableRegistry(invalid)).toBe(false);
    expect(registry.safeParse(invalid).success).toBe(false);
  }
});

test("capability and registry readers reject rounded algorithm tokens at a fixed path", () => {
  const file = { ...header, entries: [row] };
  for (const [document, id, path] of [
    [file, '"alg":-7', "/entries/0/alg"],
    [snapshot, '"alg":-7', "/algorithms/0/alg"],
    [snapshot, `"id":"e1","alg":-7`, "/capabilities/0/alg"],
  ] as const) {
    const bytes = Buffer.from(
      JSON.stringify(document).replace(
        id,
        id.replace("-7", "-7.0000000000000001"),
      ),
    );
    expect(() => decodeDocument(bytes)).toThrowError(
      expect.objectContaining({ code: "INVALID_NUMBER", path }),
    );
  }
});
