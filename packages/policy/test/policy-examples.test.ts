import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  HistoryAnchor,
  PolicyAction,
  PolicyContext,
  PolicyKey,
} from "@latchmap/core/policy-types";
import { expect, test } from "vitest";
import anchors from "../../../fixtures/policy/head-oracles.json" with { type: "json" };
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { decidePolicy } from "../src/actions.ts";
import { compilePolicy } from "../src/compile.ts";

function load(name: keyof typeof anchors, anchor: HistoryAnchor | undefined) {
  const input = decodeDocument(
    readFileSync(new URL(`../../../examples/${name}.json`, import.meta.url)),
  );
  assert(input.kind === "policy");
  return compilePolicy(input, policyDigests, anchor);
}
const planned = load("cutoff", anchors.cutoff);
const emergency = load("emergency-policy", anchors["emergency-policy"]);
const source: PolicyKey = {
  alg: -7,
  type: "EC2",
  curve: "P-256",
  modulusBits: null,
  exponent: null,
};
const target: PolicyKey = {
  alg: -257,
  type: "RSA",
  curve: null,
  modulusBits: 2048,
  exponent: 65537,
};
const incident = "2027-01-31T23:59:59.000Z";
const cutoff = "2027-02-01T00:00:00.000Z";
function ctx(action: PolicyAction, at: string): PolicyContext {
  const key =
    action === "recover"
      ? null
      : action === "register" || action === "proof"
        ? target
        : source;
  return {
    rp: "demo",
    at,
    action,
    mode: action === "recover" ? "model" : "execute",
    profile: "standard",
    cohort: "synthetic",
    key,
    ...(action === "recover" ? { recoveryMethod: "noncredential" } : {}),
    lifecycle:
      action === "register"
        ? "new"
        : action === "proof"
          ? "pendingProof"
          : "active",
    assurance: {
      at: new Date(Date.parse(at) - 1000).toISOString(),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    authority: { complete: true, links: [] },
    verifier: "simplewebauthn-14.1.0",
    binding: null,
    retirement: { consented: true, provedReplacement: true, continuity: true },
  };
}
function offset(at: string, ms: number) {
  return new Date(Date.parse(at) + ms).toISOString();
}

// Columns: before either refusal, after the planned refusal, after the emergency freeze.
const decisions = [
  ["register", "allow", "allow", "deny"],
  ["authenticate", "allow", "deny", "deny"],
  ["proof", "allow", "allow", "allow"],
  ["enroll-authority", "allow", "deny", "deny"],
  ["sensitive-session", "allow", "deny", "deny"],
  ["retire", "allow", "allow", "deny"],
  ["recover", "allow", "allow", "allow"],
] as const;

test.each(decisions)(
  "%s changes at the effective instant, never early",
  (action, before, ordinary, urgent) => {
    const start = "2027-01-01T00:00:00.000Z";
    for (const [plan, boundary, after] of [
      [planned, cutoff, ordinary],
      [emergency, incident, urgent],
    ] as const) {
      expect(
        decidePolicy(plan, ctx(action, offset(start, -1))).verdict,
      ).not.toBe("allow");
      for (const ms of [0, 1])
        expect(decidePolicy(plan, ctx(action, offset(start, ms))).verdict).toBe(
          before,
        );
      expect(
        decidePolicy(plan, ctx(action, offset(boundary, -1))).verdict,
      ).toBe(before);
      for (const ms of [0, 1])
        expect(
          decidePolicy(plan, ctx(action, offset(boundary, ms))).verdict,
        ).toBe(after);
    }
  },
);

test("old bindings and an earlier file cannot restore a distrusted source", () => {
  expect(planned.policyDigest).toBe(anchors.cutoff.policyDigest);
  expect(emergency.head).toBe(anchors["emergency-policy"].head);
  const decision = decidePolicy(
    planned,
    ctx("authenticate", offset(incident, -1)),
  );
  expect(decision.verdict).toBe("allow");
  assert(decision.binding);
  const resumed = {
    ...ctx("sensitive-session", incident),
    binding: decision.binding,
  };
  expect(decidePolicy(emergency, resumed).verdict).not.toBe("allow");
  const restored = structuredClone(planned);
  expect(
    decidePolicy(restored, ctx("authenticate", incident)).verdict,
  ).not.toBe("allow");
  for (const anchor of [undefined, anchors["emergency-policy"]]) {
    const stale = load("cutoff", anchor);
    expect(decidePolicy(stale, ctx("authenticate", incident)).verdict).not.toBe(
      "allow",
    );
  }
});

test("the incident can quarantine a target without changing its own algorithm", () => {
  const request = { ...ctx("authenticate", incident), key: target };
  expect(decidePolicy(emergency, request).verdict).toBe("allow");
  const suspect = {
    ...request,
    authority: {
      complete: true,
      links: [{ key: source, at: "2027-01-15T00:00:00.000Z" }],
    },
  };
  expect(decidePolicy(planned, suspect).verdict).toBe("allow");
  expect(decidePolicy(emergency, suspect).verdict).toBe("deny");
  expect(
    decidePolicy(emergency, {
      ...request,
      authority: { complete: false, links: [] },
    }).verdict,
  ).not.toBe("allow");
  const recovery = ctx("recover", incident);
  expect(
    decidePolicy(emergency, {
      ...recovery,
      assurance: { ...recovery.assurance, independent: null },
    }).verdict,
  ).not.toBe("allow");
});
