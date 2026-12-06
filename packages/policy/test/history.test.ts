import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type {
  HistoryAnchor,
  PolicyContext,
  PolicyDigests,
  PolicyDocument,
  PolicyIncident,
  PolicyRevision,
  Restriction,
} from "@latchmap/core/policy-types";
import { expect, it } from "vitest";
import {
  compilePolicy,
  isCompiledPolicy,
  PolicyCompileError,
} from "../src/compile.ts";
import { decidePolicy } from "../src/actions.ts";

// Independent test serializer. Wire canonicalization belongs to the adapter tests.
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
const digests: PolicyDigests = {
  policy: (d) => digest(["policy", d]),
  incident: (rp, e) => digest(["incident", rp, e]),
};
const t = (ms: number) => new Date(Date.UTC(2027, 0, 1) + ms).toISOString();
const requirements = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 1000,
};
const revision: PolicyRevision = {
  id: "initial",
  effective: t(0),
  mode: "ordinary",
  register: [-257],
  authenticate: [-7, -257],
  deprecatedForRegistration: [-7],
  distrust: [],
  restrictions: [],
  eligibleCohorts: null,
  retirement: "after-proof",
};
const base: PolicyDocument = {
  kind: "policy",
  schemaVersion: "1.0",
  rp: "rp",
  sources: [-7],
  targets: [-257],
  profiles: [
    {
      id: "primary",
      requireIndependentRecovery: true,
      requirements: {
        register: requirements,
        authenticate: requirements,
        proof: requirements,
        "enroll-authority": requirements,
        "sensitive-session": requirements,
        retire: requirements,
        recover: requirements,
      },
    },
  ],
  revisions: [revision],
  incidents: [],
};
function append(
  doc: PolicyDocument,
  ms: number,
  since: number | null,
  alg = -7,
): PolicyDocument {
  const prev = doc.incidents.at(-1);
  const incident: PolicyIncident = {
    id: `incident-${ms}`,
    effective: t(ms),
    suspectedSince: since === null ? null : t(since),
    selector: { kind: "algorithm", alg },
    priorDigest: prev ? digests.incident(doc.rp, prev) : null,
    rationale: "Offline review",
  };
  return { ...doc, incidents: [...doc.incidents, incident] };
}
function trusted(doc: PolicyDocument): HistoryAnchor {
  const last = doc.incidents.at(-1);
  return {
    rp: doc.rp,
    head: last ? digests.incident(doc.rp, last) : null,
    policyDigest: digests.policy(doc),
  };
}
function withRevision(r: Partial<PolicyRevision>, doc = base): PolicyDocument {
  return {
    ...doc,
    revisions: [
      ...doc.revisions,
      { ...revision, id: "next", effective: t(50), ...r },
    ],
  };
}
function refuses(
  doc: PolicyDocument,
  code: string,
  path: readonly (string | number)[],
) {
  expect(() => compilePolicy(doc, digests)).toThrowError(
    expect.objectContaining({ name: "PolicyCompileError", code, path }),
  );
}
const affected = {
  type: "EC2",
  curve: "P-256",
  alg: -7,
  modulusBits: null,
  exponent: null,
};
const unaffected = {
  type: "RSA",
  curve: null,
  alg: -257,
  modulusBits: 2048,
  exponent: 65537,
};
function request(at: number): PolicyContext {
  return {
    rp: "rp",
    at: t(at),
    action: "authenticate",
    mode: "execute",
    profile: "primary",
    cohort: null,
    key: unaffected,
    lifecycle: "active",
    authority: { complete: true, links: [] },
    assurance: {
      at: t(at),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    verifier: "simplewebauthn-14.1.0",
    binding: null,
    retirement: null,
  };
}

it("copies the policy without retaining mutable nested state", () => {
  const register = [-257];
  const input = { ...base, revisions: [{ ...revision, register }] };
  const policy = compilePolicy(input, digests, trusted(input));
  register[0] = -7;
  expect(policy.document.revisions[0]?.register).toEqual([-257]);
  expect(Object.isFrozen(policy.document.profiles[0]?.requirements.proof)).toBe(
    true,
  );
  expect(isCompiledPolicy({ ...policy })).toBe(false);
});

it("requires both independently pinned digests and the RP", () => {
  const doc = append(base, 20, 10);
  const pin = trusted(doc);
  expect(compilePolicy(doc, digests, pin).continuity).toBe("verified");
  expect(compilePolicy(doc, digests).continuity).toBe("unverified");
  for (const altered of [
    { ...pin, rp: "other" },
    { ...pin, head: null },
    { ...pin, policyDigest: digests.policy(base) },
  ]) {
    expect(compilePolicy(doc, digests, altered).continuity).toBe("mismatch");
  }
  const substituted = append(append(base, 5, 2, 123), 30, null, 456);
  for (const rolledBack of [
    base,
    substituted,
    { ...doc, revisions: [{ ...revision, eligibleCohorts: ["staff"] }] },
  ]) {
    const policy = compilePolicy(rolledBack, digests, pin);
    expect(policy.continuity).toBe("mismatch");
    expect(decidePolicy(policy, request(40)).verdict).not.toBe("allow");
  }
  expect(
    decidePolicy(
      compilePolicy(base, digests, trusted(base), "alternate-history"),
      request(40),
    ).verdict,
  ).not.toBe("allow");
});

it("checks every prior link in deterministic histories, not only the presented tip", () => {
  for (let size = 2; size <= 6; size++) {
    let doc = base;
    for (let i = 1; i <= size; i++) doc = append(doc, 10 * i, i % 2 ? null : i);
    const pin = trusted(doc);
    refuses(
      { ...doc, incidents: doc.incidents.toReversed() },
      "HISTORY_DIVERGED",
      ["incidents", 0, "priorDigest"],
    );
    for (let i = 0; i < size; i++) {
      const prefix = { ...doc, incidents: doc.incidents.slice(0, i) };
      expect(compilePolicy(prefix, digests, pin).continuity).toBe("mismatch");
      const changed = {
        ...doc,
        incidents: doc.incidents.map((e, j) =>
          j === i ? { ...e, rationale: "Different history" } : e,
        ),
      };
      if (i + 1 === size)
        expect(compilePolicy(changed, digests, pin).continuity).toBe(
          "mismatch",
        );
      else
        refuses(changed, "HISTORY_DIVERGED", [
          "incidents",
          i + 1,
          "priorDigest",
        ]);
      if (i + 1 < size) {
        const dropped = {
          ...doc,
          incidents: doc.incidents.filter((_, j) => j !== i),
        };
        refuses(dropped, "HISTORY_DIVERGED", ["incidents", i, "priorDigest"]);
      }
    }
  }
});

it("evaluates amendments at their effective instant and never narrows the suspect window", () => {
  for (const windows of [
    [10, 5],
    [10, 15],
    [null, 10],
    [10, null],
  ] as const) {
    const [initial, amended] = windows;
    const doc = append(append(base, 20, initial), 40, amended);
    const policy = compilePolicy(doc, digests, trusted(doc));
    for (const at of [19, 20, 21, 39, 40, 41]) {
      expect(
        decidePolicy(policy, { ...request(at), key: affected }).verdict ===
          "allow",
      ).toBe(at < 20);
      for (const issued of [4, 5, 9, 10, 15]) {
        const ctx = {
          ...request(at),
          authority: {
            complete: true,
            links: [{ key: affected, at: t(issued) }],
          },
        };
        const clear =
          at < 20 ||
          (initial !== null &&
            issued < initial &&
            (at < 40 || (amended !== null && issued < amended)));
        expect(decidePolicy(policy, ctx).verdict === "allow").toBe(clear);
      }
    }
  }
});

it("separates scheduled refusal from irreversible incident distrust", () => {
  const incident = append(base, 50, 10);
  const refusal = { authenticate: [-257], distrust: [-7] };
  const safe = withRevision(refusal, incident);
  refuses(
    withRevision({ id: "r3", effective: t(60), authenticate: [-257] }, safe),
    "POLICY_CONFLICT",
    ["revisions", 2, "distrust"],
  );
  refuses(withRevision({}, incident), "POLICY_CONFLICT", [
    "revisions",
    1,
    "authenticate",
    0,
  ]);
  refuses(withRevision(refusal), "POLICY_CONFLICT", [
    "revisions",
    1,
    "distrust",
  ]);
  const scheduled = withRevision({ authenticate: [-257] });
  const restored = withRevision({ id: "r3", effective: t(60) }, scheduled);
  expect(
    decidePolicy(compilePolicy(restored, digests, trusted(restored)), {
      ...request(60),
      key: affected,
    }).verdict,
  ).toBe("allow");
});

it("rejects ambiguous restrictions but allows disjoint predicates and touching time windows", () => {
  const rule: Restriction = {
    actions: ["register"],
    alg: -257,
    cohorts: ["one"],
    from: t(50),
    until: t(70),
    requireUV: true,
  };
  for (const change of [
    { cohorts: ["two"] },
    { actions: ["proof"] as const },
    { from: t(70), until: null },
  ]) {
    const doc = withRevision({ restrictions: [rule, { ...rule, ...change }] });
    expect(compilePolicy(doc, digests, trusted(doc)).continuity).toBe(
      "verified",
    );
  }
  refuses(
    withRevision({
      restrictions: [rule, { ...rule, from: t(69), cohorts: null }],
    }),
    "POLICY_CONFLICT",
    ["revisions", 1, "restrictions", 1],
  );
  refuses(
    withRevision({ restrictions: [rule], eligibleCohorts: ["two"] }),
    "POLICY_CONFLICT",
    ["revisions", 1, "register"],
  );
});

it("rejects unsafe limits, duplicate instants and conflicting selectors with safe paths", () => {
  const profile = base.profiles[0];
  assert(profile);
  for (const maxAgeMs of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    refuses(
      {
        ...base,
        profiles: [
          {
            ...profile,
            requirements: {
              ...profile.requirements,
              proof: { ...requirements, maxAgeMs },
            },
          },
        ],
      },
      "INVALID_LIMIT",
      ["profiles", 0, "requirements", "proof", "maxAgeMs"],
    );
  }
  const first = append(base, 20, null);
  const entry = first.incidents[0];
  assert(entry);
  refuses(
    { ...first, incidents: [entry, { ...entry, id: "later" }] },
    "INVALID_CHRONOLOGY",
    ["incidents", 1, "effective"],
  );
  refuses(
    withRevision({ effective: revision.effective }),
    "INVALID_CHRONOLOGY",
    ["revisions", 1, "effective"],
  );
  refuses(
    { ...first, incidents: [{ ...entry, suspectedSince: t(21) }] },
    "INVALID_CHRONOLOGY",
    ["incidents", 0, "suspectedSince"],
  );
  const selector = {
    kind: "key-family",
    keyType: "EC2",
    curve: "P-256",
    algorithms: [-9],
    unresolvedAlgorithms: [-7],
  } as const;
  const family = {
    ...first,
    sources: [123],
    targets: [-257, -9, -7],
    revisions: [
      { ...revision, register: [-257, -9, -7], deprecatedForRegistration: [] },
    ],
    incidents: [{ ...entry, selector }],
  };
  for (const alg of [-9, -7]) {
    refuses(
      withRevision({ register: [alg], deprecatedForRegistration: [] }, family),
      "POLICY_CONFLICT",
      ["revisions", 1, "register", 0],
    );
  }
  refuses(
    {
      ...first,
      incidents: [
        { ...entry, selector: { ...selector, unresolvedAlgorithms: [] } },
      ],
    },
    "POLICY_CONFLICT",
    ["incidents", 0, "selector", "unresolvedAlgorithms"],
  );
  try {
    compilePolicy({ ...first, rp: "secret/value" }, digests);
    throw new Error("unexpected acceptance");
  } catch (error) {
    expect(error).toBeInstanceOf(PolicyCompileError);
    expect(JSON.stringify(error)).not.toContain("secret");
    expect(String(error)).not.toContain("secret");
  }
});

it("requires distinct reachable destinations unless enrollment is explicitly closed", () => {
  refuses({ ...base, targets: [-7] }, "POLICY_CONFLICT", ["targets"]);
  refuses({ ...base, targets: [-257, 123] }, "POLICY_CONFLICT", ["targets", 1]);
  refuses(withRevision({ register: [-257, 123] }), "POLICY_CONFLICT", [
    "revisions",
    1,
    "register",
    1,
  ]);
  refuses(withRevision({ register: [] }), "POLICY_CONFLICT", [
    "revisions",
    1,
    "register",
  ]);
  for (const mode of ["freeze", "retirement-only"] as const) {
    for (const targets of [[], [-257]]) {
      const doc = {
        ...base,
        targets,
        revisions: [{ ...revision, mode, register: [] }],
      };
      const policy = compilePolicy(doc, digests, trusted(doc));
      expect(policy.continuity).toBe("verified");
      expect(
        decidePolicy(policy, {
          ...request(10),
          action: "register",
          lifecycle: "new",
        }).verdict,
      ).not.toBe("allow");
    }
    refuses(withRevision({ mode }), "POLICY_CONFLICT", [
      "revisions",
      1,
      "register",
    ]);
  }
});
