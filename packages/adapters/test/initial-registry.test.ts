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
    "ee605088344f8dc98715ef65e787c71c596f6b24b44d78b4b741d73a9bcc745d",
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
    expect(resolve({ operation })).toMatchObject({
      state: "supported",
      basis: "observed",
    });
    expect(
      resolve({
        operation,
        alg: -257,
        lane: "software-protocol",
        scope: software,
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
  ] satisfies Partial<CapabilityRequest>[]) {
    expect(resolve(change).state).toBe("unknown");
  }
});

test("the registry cannot exhibit an observation before its recorded cut or beyond the allowed age", () => {
  expect(resolve({ asOf: "2026-12-06T01:34:13.968Z" }).state).toBe("unknown");
  expect(resolve({ asOf: "2026-12-13T01:34:13.969Z" }).state).toBe("unknown");
});
