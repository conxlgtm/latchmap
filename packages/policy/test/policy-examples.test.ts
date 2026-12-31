import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  HistoryAnchor,
  PolicyAction,
  PolicyContext,
  PolicyKey,
  PolicyPath,
} from "@latchmap/core/policy-types";
import { expect, test } from "vitest";
import anchors from "../../../fixtures/policy/head-oracles.json" with { type: "json" };
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { decidePolicy, revisionAt } from "../src/actions.ts";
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
function path(
  subject: string,
  key: PolicyKey | null,
  at: string,
  lifecycle: PolicyPath["lifecycle"] = "active",
): PolicyPath {
  const owner = { rp: "demo", account: "fixture", subject };
  return {
    ...owner,
    key,
    lifecycle,
    assurance: {
      ...owner,
      at: offset(at, -1000),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    authority: { ...owner, complete: true, links: [] },
  };
}

function ctx(action: PolicyAction, at: string): PolicyContext {
  const presented =
    action === "register"
      ? path("candidate", target, at, "new")
      : action === "proof"
        ? path("replacement", target, at, "pendingProof")
        : action === "recover"
          ? path("recovery", null, at)
          : path("source", source, at);
  const replacement = path("replacement", target, at);
  return {
    ...presented,
    at,
    action,
    mode: action === "recover" ? "model" : "execute",
    profile: "standard",
    cohort: "synthetic",
    verifier: "simplewebauthn-14.1.0",
    use: { kind: "fresh" },
    ...(action === "recover" ? { method: "noncredential" } : {}),
    authorizer:
      action === "register"
        ? path("independent", target, at)
        : action === "retire"
          ? replacement
          : null,
    retirement:
      action === "retire"
        ? {
            consented: true,
            continuity: "confirmed",
            replacement: {
              ...replacement,
              persistedAt: offset(at, -2000),
              usable: "yes",
            },
          }
        : null,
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
    for (const [plan, anchor, boundary, revision, after] of [
      [planned, anchors.cutoff, cutoff, "r2", ordinary],
      [emergency, anchors["emergency-policy"], incident, "emergency", urgent],
    ] as const) {
      function decide(at: string) {
        const req = ctx(action, at);
        const next = at >= boundary;
        const use =
          action === "sensitive-session"
            ? ({
                kind: "resumed",
                binding: {
                  rp: "demo",
                  account: "fixture",
                  subject: "source",
                  revision: next ? revision : "r1",
                  policyDigest: anchor.policyDigest,
                  historyHead: next ? anchor.head : null,
                },
              } as const)
            : req.use;
        return decidePolicy(plan, { ...req, use }, anchor).verdict;
      }
      expect(decide(offset(start, -1))).not.toBe("allow");
      for (const ms of [0, 1]) expect(decide(offset(start, ms))).toBe(before);
      expect(decide(offset(boundary, -1))).toBe(before);
      for (const ms of [0, 1]) expect(decide(offset(boundary, ms))).toBe(after);
    }
  },
);

test("neither a restored file nor the original verified object restores distrusted authority", () => {
  const current = anchors["emergency-policy"];
  expect(planned.policyDigest).toBe(anchors.cutoff.policyDigest);
  expect(emergency.head).toBe(current.head);
  const decision = decidePolicy(
    planned,
    ctx("authenticate", offset(incident, -1)),
    anchors.cutoff,
  );
  expect(decision.verdict).toBe("allow");
  assert(decision.binding);
  const resumed = {
    ...ctx("sensitive-session", incident),
    use: { kind: "resumed", binding: decision.binding },
  } as const;
  expect(decidePolicy(emergency, resumed, current).verdict).toBe("deny");
  expect(decidePolicy(planned, resumed, current).verdict).toBe("deny");
  expect(
    decidePolicy(
      planned,
      { ...resumed, use: { kind: "resumed", binding: null } },
      anchors.cutoff,
    ).verdict,
  ).toBe("deny");
  expect(decidePolicy(planned, ctx("authenticate", incident)).verdict).toBe(
    "deny",
  );
  for (const stale of [
    structuredClone(planned),
    load("cutoff", undefined),
    load("cutoff", current),
  ]) {
    expect(
      decidePolicy(stale, ctx("authenticate", incident), current).verdict,
    ).toBe("deny");
  }
});

test("the incident can quarantine a target without changing its own algorithm", () => {
  const current = anchors["emergency-policy"];
  const request = {
    ...ctx("authenticate", incident),
    ...path("replacement", target, incident),
  };
  expect(decidePolicy(emergency, request, current).verdict).toBe("allow");
  const origin = path("source", source, incident);
  const suspect = {
    ...request,
    authority: {
      ...request.authority,
      links: [
        {
          rp: origin.rp,
          account: origin.account,
          subject: origin.subject,
          key: origin.key,
          at: "2027-01-15T00:00:00.000Z",
        },
      ],
    },
  };
  expect(decidePolicy(planned, suspect, anchors.cutoff).verdict).toBe("allow");
  expect(decidePolicy(emergency, suspect, current).verdict).toBe("deny");
  expect(
    decidePolicy(
      emergency,
      { ...request, authority: { ...request.authority, complete: false } },
      current,
    ).verdict,
  ).toBe("deny");
  const recovery = ctx("recover", incident);
  expect(
    decidePolicy(
      emergency,
      { ...recovery, assurance: { ...recovery.assurance, independent: null } },
      current,
    ).verdict,
  ).toBe("indeterminate");
});

test("a target preference does not carry its legacy authorizer past planned refusal", () => {
  for (const [at, verdict] of [
    [offset(cutoff, -1), "allow"],
    [cutoff, "deny"],
    [offset(cutoff, 1), "deny"],
  ] as const) {
    expect(
      decidePolicy(
        planned,
        { ...ctx("register", at), authorizer: path("source", source, at) },
        anchors.cutoff,
      ).verdict,
    ).toBe(verdict);
  }
});

test.each(["es256-only", "nist-2028"])(
  "Orchard %s changes at midnight UTC",
  (name) => {
    const doc = decodeDocument(
      readFileSync(new URL(`../../../examples/${name}.json`, import.meta.url)),
    );
    assert(doc.kind === "policy");
    const policy = compilePolicy(doc, policyDigests);
    const at = Date.parse("2028-01-01T00:00:00Z");
    expect([-1, 0, 1].map((ms) => revisionAt(policy, at + ms)?.id)).toEqual([
      "baseline",
      "preview",
      "preview",
    ]);
  },
);
