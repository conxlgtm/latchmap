import { matchesCredential } from "@latchmap/core/inventory-model";
import { expect, test } from "vitest";
import type { InventoryData } from "../src/contracts/inventory-rows.ts";
import {
  isCredentialClaim,
  localRecord,
  supports,
} from "../src/contracts/path-evidence.ts";

type Evidence = InventoryData["evidence"][number];
const record = {
  id: "observation",
  class: "observed",
  subtype: "physical",
  outcome: "positive",
  confidence: "high",
  subject: "c",
  claim: "assert",
  scope: { rp: "r", environment: "env", alg: -7 },
  account: "a",
  source: "local",
  rationale: "Local fixture observation.",
  artifactDigest: null,
  at: "2026-01-01T00:00:00.000Z",
  expiresAt: null,
} satisfies Evidence;
const credential = {
  rp: "r",
  account: "a",
  credential: "c",
  alg: -7,
  environment: "env",
  state: "active",
  usable: "unknown",
  persisted: null,
  lastAssertion: null,
  evidence: [],
} satisfies InventoryData["credentials"][number];
const na = { state: "not-applicable" } as const;

const dynamicClaims = [
  "assert",
  "verify-method",
  "reachable-credential",
  "available-method",
  "independent-method",
  "independent-authority",
] as const;
test.each(dynamicClaims)(
  "%s requires evidence beyond server or storage observations",
  (claim) => {
    for (const subtype of [
      "physical",
      "virtual-browser",
      "software-protocol",
      "server-only",
      "storage-only",
    ] as const) {
      expect(supports({ ...record, claim, subtype }, "r", "c", claim)).toBe(
        subtype !== "storage-only" && subtype !== "server-only",
      );
    }
    expect(
      supports(
        { ...record, claim, class: "imported-account-fact", subtype: null },
        "r",
        "c",
        claim,
      ),
    ).toBe(true);
  },
);

test("persistence and approval prove only the named fact", () => {
  for (const subtype of ["storage-only", "server-only"] as const) {
    const persistence = { ...record, subtype, claim: "persist-credential" };
    expect(supports(persistence, "r", "c", "persist-credential")).toBe(true);
    expect(
      supports(
        { ...persistence, claim: "register" },
        "r",
        "c",
        "persist-credential",
      ),
    ).toBe(false);
    const approved = { ...record, subtype, claim: "approve-method" };
    expect(supports(approved, "r", "c", "approve-method")).toBe(true);
    expect(supports(approved, "r", "c", "available-method")).toBe(false);
    expect(supports(approved, "r", "c", "independent-method")).toBe(false);
  }
  expect(supports({ ...record, claim: "register" }, "r", "c", "assert")).toBe(
    false,
  );
});

test("support requires a local positive record with the same RP, subject and claim", () => {
  for (const kind of [
    "standard",
    "vendor-documentation",
    "experimental",
    "assumption",
    "modeled-outcome",
  ] as const) {
    const other = { ...record, class: kind, subtype: null };
    expect(localRecord(other)).toBe(false);
    expect(supports(other, "r", "c", "assert")).toBe(false);
  }
  for (const rp of ["R", null, na]) {
    expect(
      supports(
        { ...record, scope: { ...record.scope, rp } },
        "r",
        "c",
        "assert",
      ),
    ).toBe(false);
  }
  expect(supports(record, "r", "C", "assert")).toBe(false);
  for (const outcome of ["negative", "inconclusive"] as const) {
    const observation = { ...record, outcome };
    expect(localRecord(observation)).toBe(true);
    expect(supports(observation, "r", "c", "assert")).toBe(false);
  }
});

test("assertion scope never treats an unknown or inapplicable value as a known match", () => {
  for (const alg of [null, 0, na]) {
    expect(
      matchesCredential(
        { ...record, scope: { ...record.scope, alg } },
        credential,
      ),
    ).toBe(false);
  }
  for (const environment of [null, "other", na]) {
    expect(
      matchesCredential(
        { ...record, scope: { ...record.scope, environment } },
        credential,
      ),
    ).toBe(false);
  }
  const unknown = { ...credential, environment: null, alg: null };
  expect(matchesCredential(record, unknown)).toBe(true);
  for (const scope of [
    { ...record.scope, alg: na },
    { ...record.scope, environment: na },
  ]) {
    expect(matchesCredential({ ...record, scope }, unknown)).toBe(false);
  }
  expect(
    matchesCredential(
      { ...record, scope: { ...record.scope, environment: null, alg: null } },
      unknown,
    ),
  ).toBe(true);
  expect(matchesCredential(record, credential)).toBe(true);
});

test("ownership checks distinguish credential claims from methods and unknown claims", () => {
  for (const claim of [
    "assert",
    "register",
    "persist-credential",
    "reachable-credential",
    "independent-authority",
  ]) {
    expect(isCredentialClaim(claim)).toBe(true);
  }
  for (const claim of [
    "available-method",
    "independent-method",
    "approve-method",
    "verify-method",
    "future-claim",
  ]) {
    expect(isCredentialClaim(claim)).toBe(false);
  }
});
