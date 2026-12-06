import type {
  AuditCompatibilityTarget,
  AuditEnvironment,
} from "@latchmap/core/audit-input";
import type {
  CapabilityEntry,
  CapabilityScope,
} from "@latchmap/core/capabilities";
import { expect, test } from "vitest";
import { capabilityAuditRules } from "../src/audit-capability.ts";

const asOf = "2027-01-01T00:00:01.000Z";
const na = { state: "not-applicable" } as const;
const scope: CapabilityScope = {
  environment: "synthetic",
  os: "test-host",
  osBuild: "test-1",
  verifier: "backend",
  verifierBuild: "version-1",
  assertionMode: "allowlisted",
  browser: na,
  browserBuild: na,
  provider: na,
  authenticator: na,
  firmware: na,
  transport: na,
  uv: na,
  discoverability: na,
  backupRequirement: na,
};
const claim = {
  alg: -7,
  operation: "verify-assertion",
  lane: "server-only",
  key: { type: "EC2", curve: "P-256" },
  scope,
  peer: null,
} as const;
const target: AuditCompatibilityTarget = {
  id: "assertion-test",
  component: "backend",
  request: { ...claim, maxAgeMs: 1000, required: "documented" },
};
const environment: AuditEnvironment = {
  kind: "environment",
  schemaVersion: "1.0",
  id: "synthetic",
  rp: "rp",
  asOf,
  components: [
    {
      id: "backend",
      kind: "relying-party",
      version: "version-1",
      operations: ["authentication"],
      coverage: "complete",
    },
    {
      id: "store",
      kind: "storage",
      version: "1",
      operations: ["persistence"],
      coverage: "complete",
    },
  ],
  facts: [],
  sources: [],
  compatibility: [target],
};
const positive = {
  ...claim,
  id: "tested",
  class: "observed",
  subtype: "server-only",
  outcome: "positive",
  reason: "completed",
  steps: ["fresh-assertion", "verified-signature"],
  source: "fixture",
  rationale: "Synthetic test input.",
  at: "2027-01-01T00:00:00.001Z",
  expiresAt: null,
  supersedes: null,
  confidence: "high",
} as const satisfies CapabilityEntry;

function check(
  capabilities: readonly CapabilityEntry[],
  rule: "VER" | "CAP" = "VER",
  manifest = environment,
) {
  const { checks } = capabilityAuditRules[rule].evaluate({
    input: { environment: manifest, gateAt: asOf, capabilities },
    at: Date.parse(asOf),
    configExclusions: new Set(),
  });
  return checks;
}

test("only qualifying observed verification for the exact build clears the check", () => {
  const capability = {
    ...positive,
    scope: { ...scope, verifierBuild: "version-2" },
  };
  expect(check([capability])).toMatchObject([
    {
      status: "not-evaluated",
      missingReasons: ["capability-exact-evidence-absent"],
    },
    { status: "not-applicable", component: "store" },
  ]);
  expect(check([positive])[0]).toMatchObject({
    status: "pass",
    evidence: [
      {
        kind: "capability-target",
        operation: "verify-assertion",
        required: "observed",
      },
      { id: "tested", qualification: "OBSERVED_POSITIVE" },
    ],
  });
  const docs = {
    ...positive,
    class: "vendor-documentation",
    subtype: null,
    steps: [],
  } as const;
  expect(check([docs])[0]).toMatchObject({
    status: "not-evaluated",
    evidence: [
      { kind: "capability-target" },
      { qualification: "DOCUMENTED_ONLY" },
    ],
  });
});

test("reports evidence exactly at its maximum age as stale and at expiry as expired", () => {
  for (const [entry, qualification] of [
    [{ ...positive, at: "2027-01-01T00:00:00.000Z" }, "STALE_EVIDENCE"],
    [{ ...positive, expiresAt: asOf }, "EXPIRED_EVIDENCE"],
  ] as const) {
    expect(check([entry])[0]).toMatchObject({
      status: "not-evaluated",
      missingReasons: ["capability-qualification-unknown"],
      evidence: [{ kind: "capability-target" }, { qualification }],
    });
  }
});

test("conflicting observations retain both sides and do not establish support", () => {
  const negative = {
    ...positive,
    id: "not-supported",
    outcome: "negative",
    reason: "definitive-unsupported",
    steps: [],
  } as const;
  expect(check([negative])[0]).toMatchObject({
    status: "confirmed-finding",
    missingReasons: [],
  });
  expect(check([positive, negative])[0]).toMatchObject({
    status: "confirmed-finding",
    missingReasons: ["capability-qualification-unknown"],
    evidence: [
      { kind: "capability-target" },
      { id: "not-supported", qualification: "OBSERVED_NEGATIVE" },
      { id: "tested", qualification: "OBSERVED_POSITIVE" },
    ],
  });
});

test("sync evidence for one peer cannot clear another or stand in for an assertion target", () => {
  const softwareScope = {
    ...scope,
    provider: "sync-provider",
    authenticator: "fixture-auth",
    uv: "required",
    discoverability: "required",
    backupRequirement: "required",
  };
  const pair = {
    ...claim,
    scope: softwareScope,
    operation: "sync",
    lane: "software-protocol",
    peer: {
      alg: -7,
      lane: "software-protocol",
      scope: { ...softwareScope, environment: "replica" },
      key: claim.key,
    },
  } as const;
  const sync: CapabilityEntry = {
    ...positive,
    ...pair,
    subtype: "software-protocol",
    steps: ["source-retested", "replica-retested"],
  };
  const manifest: AuditEnvironment = {
    ...environment,
    compatibility: [
      { ...target, request: { ...pair, maxAgeMs: 1000, required: "observed" } },
    ],
  };
  expect(check([sync], "CAP", manifest)).toMatchObject([
    { condition: "target-assertion-test", status: "pass" },
    {
      condition: "missing-assert",
      status: "not-evaluated",
      missingReasons: ["capability-target-absent"],
    },
    { component: "store", status: "not-applicable" },
  ]);
  const wrongPeer = {
    ...sync,
    peer: {
      ...pair.peer,
      scope: { ...pair.peer.scope, environment: "different-replica" },
    },
  };
  expect(check([wrongPeer], "CAP", manifest)[0]).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["capability-exact-evidence-absent"],
  });
});
