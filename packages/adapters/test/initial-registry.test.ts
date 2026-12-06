import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  resolveCapability,
  type CapabilityRequest,
  type CapabilityScope,
} from "@latchmap/core/capabilities";
import { expect, test } from "vitest";
import { decodeDocument } from "../src/contracts/read.ts";

const file = new URL("../../../data/registry/initial.json", import.meta.url);
const registry = decodeDocument(readFileSync(file));
assert(registry.kind === "registry");
const observations = registry.capabilities;
const na = { state: "not-applicable" } as const;
const virtual: CapabilityScope = {
  environment: "compat-local",
  browser: "Chrome-for-Testing",
  browserBuild: "156.0.8078.4",
  os: "Linux",
  osBuild: "7.3.5-x64",
  provider: "Chrome-DevTools-Protocol",
  authenticator: "CDP-CTAP2",
  firmware: na,
  transport: "internal",
  uv: "required",
  discoverability: "required",
  assertionMode: "allowlisted",
  backupRequirement: "not-required",
  verifier: "SimpleWebAuthn",
  verifierBuild: "14.1.0-node26.14.0",
};
const software: CapabilityScope = {
  ...virtual,
  browser: na,
  browserBuild: na,
  provider: "nid-webauthn-emulator",
  authenticator: "NID-0.2.18",
  transport: "in-process",
};
const base: CapabilityRequest = {
  alg: -7,
  operation: "assert",
  key: { type: "EC2", curve: "P-256" },
  peer: null,
  lane: "virtual-browser",
  scope: virtual,
  asOf: "2026-12-07T00:00:00.000Z",
  maxAgeMs: 7 * 86400000,
  required: "observed",
};
function resolve(change: Partial<CapabilityRequest>) {
  return resolveCapability(observations, { ...base, ...change });
}

test("the reviewed labels and digest identify the offline registry, not a trust policy", () => {
  expect(registry.contentDigest).toBe(
    "3ba7f94d257d6f2bcf3c7417ad52295c58c8e315f157c801e4bc71fc263dd795",
  );
  expect(registry.algorithms.map((a) => [a.alg, a.label])).toEqual([
    [-257, "RS256"],
    [-48, "ML-DSA-44"],
    [-9, "ESP256"],
    [-7, "ES256"],
  ]);
});

test.each([
  "create",
  "verify-registration",
  "assert",
  "verify-assertion",
] as const)(
  "both measured lanes support %s only in their own scope",
  (operation) => {
    const assertionMode =
      operation === "assert" || operation === "verify-assertion"
        ? "allowlisted"
        : na;
    expect(
      resolve({ operation, scope: { ...virtual, assertionMode } }),
    ).toMatchObject({
      state: "supported",
      basis: "observed",
    });
    expect(
      resolve({
        operation,
        alg: -257,
        lane: "software-protocol",
        scope: { ...software, assertionMode },
        key: { type: "RSA", modulusBits: 2048, exponent: 65537 },
      }),
    ).toMatchObject({ state: "supported", basis: "observed" });
    expect(resolve({ operation, alg: -257 }).state).toBe("unknown");
  },
);

test("the tested credentials imply neither physical support, coexistence, synchronization nor ML-DSA completion", () => {
  for (const change of [
    {
      lane: "physical",
      scope: { ...virtual, authenticator: "fixture-hardware", firmware: "1.0" },
    },
    { operation: "coexist" },
    { operation: "sync" },
    { alg: -9 },
    { alg: -48, operation: "verify-assertion" },
    { scope: { ...virtual, browserBuild: "156.0.8078.5" } },
    { scope: { ...virtual, assertionMode: "discoverable" } },
    { key: { type: "EC2", curve: "P-384" } },
    {
      alg: -257,
      lane: "software-protocol",
      scope: software,
      key: { type: "RSA", modulusBits: 3072, exponent: 65537 },
    },
  ] satisfies Partial<CapabilityRequest>[]) {
    expect(resolve(change).state).toBe("unknown");
  }
});

test("the registry cannot exhibit an observation before its recorded cut or beyond the allowed age", () => {
  expect(resolve({ asOf: "2026-12-06T01:43:31.535Z" }).state).toBe("unknown");
  expect(resolve({ asOf: "2026-12-13T01:43:31.536Z" }).state).toBe("unknown");
});

test("the physical gap preserves the actual, time-qualified virtual result", () => {
  const requested = {
    lane: "physical",
    scope: { ...virtual, firmware: "1.0" },
  } as const;
  const fresh = resolve(requested);
  expect(fresh.state).toBe("unknown");
  expect(fresh.reasons).toContainEqual({
    id: "chromium-assert",
    code: "LANE_MISMATCH",
    localCode: "OBSERVED_POSITIVE",
  });
  const stale = resolve({ ...requested, asOf: "2026-12-15T00:00:00.000Z" });
  expect(stale.state).toBe("unknown");
  expect(stale.reasons).toContainEqual({
    id: "chromium-assert",
    code: "LANE_MISMATCH",
    localCode: "STALE_EVIDENCE",
  });
});

test("an impossible combination cannot establish support for either tested path", () => {
  const valid = observations.find((row) => row.id === "nid-verify-assertion");
  assert(valid);
  const wrong = { ...valid, key: { type: "EC2", curve: "P-256" } } as const;
  const peer = {
    alg: -257,
    key: wrong.key,
    lane: valid.lane,
    scope: valid.scope,
  };
  const pair = {
    ...valid,
    operation: "coexist",
    peer,
    steps: ["old-retested", "new-retested"],
  } as const;
  for (const [row, path] of [
    [wrong, "/entries/0/key"],
    [pair, "/entries/0/peer/key"],
  ] as const) {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        kind: "capabilities",
        schemaVersion: "1.0",
        revision: "fixture",
        entries: [row],
      }),
    );
    expect(() => decodeDocument(bytes)).toThrowError(
      expect.objectContaining({ code: "INCOMPATIBLE_KEY_PARAMETERS", path }),
    );
    const result = resolveCapability([row], {
      ...base,
      alg: row.alg,
      operation: row.operation,
      scope: row.scope,
      lane: row.lane,
      key: row.key,
      peer: row.peer,
    });
    expect(result.state).toBe("unknown");
    expect(result.reasons).toContainEqual(
      expect.objectContaining({
        id: row.id,
        code: "INCOMPATIBLE_KEY_PARAMETERS",
      }),
    );
  }
  const future = { ...wrong, alg: 123456 };
  expect(
    resolveCapability([future], {
      ...base,
      alg: future.alg,
      key: future.key,
      lane: future.lane,
      scope: future.scope,
      operation: future.operation,
    }).state,
  ).toBe("supported");
});

test("a measured rejection of a short RSA key remains distinct from no experiment", () => {
  const verifier = observations.find((e) => e.id === "nid-verify-assertion");
  assert(verifier);
  const rejected = {
    ...verifier,
    id: "short-rsa",
    key: { type: "RSA", modulusBits: 1024, exponent: 65537 },
    outcome: "negative",
    reason: "definitive-unsupported",
    steps: [],
  } as const;
  const doc = decodeDocument(
    new TextEncoder().encode(
      JSON.stringify({
        kind: "capabilities",
        schemaVersion: "1.0",
        revision: "fixture",
        entries: [rejected],
      }),
    ),
  );
  assert(doc.kind === "capabilities");
  const query = {
    ...base,
    alg: rejected.alg,
    key: rejected.key,
    lane: rejected.lane,
    scope: rejected.scope,
    operation: rejected.operation,
  };
  expect(resolveCapability(doc.entries, query)).toMatchObject({
    state: "unsupported",
    basis: "observed",
  });
  expect(resolveCapability([], query).state).toBe("unknown");
  expect(resolveCapability(doc.entries, { ...query, maxAgeMs: 0 }).state).toBe(
    "unknown",
  );
  const impossible = {
    ...rejected,
    id: "bad-correction",
    at: query.asOf,
    outcome: "positive",
    reason: "completed",
    steps: ["fresh-assertion", "verified-signature"],
    supersedes: { id: rejected.id, rationale: "Synthetic contradiction." },
  } as const;
  expect(resolveCapability([rejected, impossible], query).state).toBe(
    "unsupported",
  );
});
