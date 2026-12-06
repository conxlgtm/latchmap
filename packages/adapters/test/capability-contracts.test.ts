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
const row: CapabilitiesDocument["entries"][number] = {
  id: "e1",
  alg: -7,
  operation: "verify-assertion",
  lane: "software-protocol",
  scope: {
    environment: "test-rp",
    browser: { state: "not-applicable" },
    browserBuild: { state: "not-applicable" },
    os: "synthetic",
    osBuild: "1.0",
    provider: "test-provider",
    authenticator: "protocol-test",
    firmware: { state: "not-applicable" },
    transport: null,
    uv: "required",
    discoverability: "not-required",
    backupRequirement: "not-required",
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
  capabilities: [row, { ...row, id: "E2", alg: -257 }],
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
  const file = { ...header, entries: [row, opposite] };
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
