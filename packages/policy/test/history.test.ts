import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  contradictoryPolicyKey,
  incidentMembership,
} from "@latchmap/core/policy-history";
import type {
  HistoryAnchor,
  PolicyContext,
  PolicyDigests,
  PolicyDocument,
  PolicyIncident,
  PolicyKey,
  PolicyRevision,
  Restriction,
} from "@latchmap/core/policy-types";
import { expect, it } from "vitest";
import {
  compilePolicy,
  isCompiledPolicy,
  matchesPolicyAnchor,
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
const subject = { rp: "rp", account: "account", subject: "credential" };

function request(at: number, credential = subject.subject): PolicyContext {
  const scope = { ...subject, subject: credential };
  return {
    ...scope,
    at: t(at),
    action: "authenticate",
    mode: "execute",
    profile: "primary",
    cohort: null,
    key: unaffected,
    lifecycle: "active",
    authority: { ...scope, complete: true, links: [] },
    assurance: {
      ...scope,
      at: t(at),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    verifier: "simplewebauthn-14.1.0",
    use: { kind: "fresh" },
    authorizer: null,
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
    expect(decidePolicy(policy, request(40), pin).verdict).not.toBe("allow");
  }
  const baselineAnchor = trusted(base);
  const retained = compilePolicy(base, digests, baselineAnchor);
  expect(decidePolicy(retained, request(40), baselineAnchor).verdict).toBe(
    "allow",
  );
  expect(decidePolicy(retained, request(40), pin).verdict).toBe("deny");
  expect(decidePolicy(retained, request(40)).verdict).toBe("deny");
  expect(
    decidePolicy(compilePolicy(doc, digests), request(40), pin).verdict,
  ).toBe("deny");
});

it("allows a modeled fork only from an independently pinned shared prefix", () => {
  const shared = append(base, 20, null, 123);
  const current = append(shared, 40, 30);
  const pin = trusted(current);
  const baseline = compilePolicy(current, digests, pin);
  const fork = { baseline, at: t(40) };
  expect(() =>
    compilePolicy(structuredClone(current), digests, pin, fork),
  ).toThrowError(
    expect.objectContaining({ code: "POLICY_CONFLICT", path: ["fork"] }),
  );
  const alternate = compilePolicy(shared, digests, pin, fork);
  expect(alternate.fork).toEqual({
    at: t(40),
    baselinePolicyDigest: pin.policyDigest,
    baselineHead: pin.head,
    prefixDigest: digests.policy(shared),
  });
  expect(matchesPolicyAnchor(alternate, pin)).toBe(true);
  expect(matchesPolicyAnchor(alternate, trusted(shared))).toBe(false);
  for (const at of [40, 41]) {
    const ctx = { ...request(at), key: affected, mode: "model" } as const;
    expect(decidePolicy(baseline, ctx, pin).verdict).toBe("deny");
    expect(decidePolicy(alternate, ctx, pin)).toMatchObject({
      verdict: "allow",
      reason: "MODELED_ALTERNATE_HISTORY",
    });
    expect(decidePolicy(alternate, ctx, trusted(shared)).verdict).not.toBe(
      "allow",
    );
    expect(
      decidePolicy(alternate, { ...ctx, mode: "execute" }, pin).verdict,
    ).toBe("deny");
  }
  expect(
    decidePolicy(alternate, { ...request(39), mode: "model" }, pin).verdict,
  ).not.toBe("allow");

  for (const [claim, anchor] of [
    [fork, undefined],
    [fork, trusted(shared)],
    [{ ...fork, baseline: { ...baseline } }, pin],
    [{ ...fork, baseline: compilePolicy(current, digests) }, pin],
    [{ ...fork, baseline: alternate }, pin],
    [{ ...fork, at: t(0) }, pin],
    [{ ...fork, at: t(41) }, pin],
    [{ ...fork, at: "invalid" }, pin],
  ] as const) {
    expect(() => compilePolicy(shared, digests, anchor, claim)).toThrowError(
      expect.objectContaining({ code: "HISTORY_DIVERGED" }),
    );
  }

  const extraTarget = withRevision(
    { register: [-257, 456], authenticate: [-7, -257, 456] },
    { ...shared, targets: [-257, 456] },
  );
  for (const changed of [
    { ...shared, rp: "other" },
    { ...shared, sources: [-7, 123] },
    extraTarget,
    {
      ...shared,
      profiles: shared.profiles.map((profile) => ({
        ...profile,
        id: "secondary",
      })),
    },
    {
      ...shared,
      revisions: [{ ...revision, eligibleCohorts: ["staff"] }],
    },
    {
      ...shared,
      incidents: shared.incidents.map((entry) => ({
        ...entry,
        rationale: "A different earlier report",
      })),
    },
    base,
  ]) {
    expect(() => compilePolicy(changed, digests, pin, fork)).toThrowError(
      expect.objectContaining({ code: "HISTORY_DIVERGED", path: ["fork"] }),
    );
  }
  const changedLater = withRevision({ authenticate: [-257] }, shared);
  expect(
    compilePolicy(changedLater, digests, pin, fork).fork?.prefixDigest,
  ).toBe(digests.policy(shared));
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
    const pin = trusted(doc);
    const policy = compilePolicy(doc, digests, pin);
    for (const at of [19, 20, 21, 39, 40, 41]) {
      expect(
        decidePolicy(policy, { ...request(at), key: affected }, pin).verdict ===
          "allow",
      ).toBe(at < 20);
      for (const issued of [4, 5, 9, 10, 15]) {
        const ctx = {
          ...request(at),
          authority: {
            ...subject,
            complete: true,
            links: [
              { ...subject, subject: "legacy", key: affected, at: t(issued) },
            ],
          },
        };
        const clear =
          at < 20 ||
          (initial !== null &&
            issued < initial &&
            (at < 40 || (amended !== null && issued < amended)));
        expect(decidePolicy(policy, ctx, pin).verdict === "allow").toBe(clear);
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
  const pin = trusted(restored);
  expect(
    decidePolicy(
      compilePolicy(restored, digests, pin),
      { ...request(60), key: affected },
      pin,
    ).verdict,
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
  const badFamily = {
    ...first,
    incidents: [
      {
        ...entry,
        selector: {
          kind: "key-family",
          keyType: "EC2",
          curve: "P-256",
          algorithms: [-9],
          unresolvedAlgorithms: [],
        } as const,
      },
    ],
  };
  refuses(badFamily, "POLICY_CONFLICT", [
    "incidents",
    0,
    "selector",
    "unresolvedAlgorithms",
  ]);
  try {
    compilePolicy({ ...first, rp: "secret/value" }, digests);
    throw new Error("unexpected acceptance");
  } catch (error) {
    expect(error).toBeInstanceOf(PolicyCompileError);
    expect(JSON.stringify(error)).not.toContain("secret");
    expect(String(error)).not.toContain("secret");
  }
});

it("preserves the parameter scope of family incidents across later revisions", () => {
  const earlier = append(base, 20, 10);
  const [incident] = earlier.incidents;
  assert(incident);
  const family = {
    ...earlier,
    sources: [123],
    targets: [-257, -9, -7],
    revisions: [
      {
        ...revision,
        register: [-257, -9, -7],
        authenticate: [-257, -9, -7],
        deprecatedForRegistration: [],
      },
    ],
  };
  const next = {
    register: [-257, -7],
    authenticate: [-257, -7],
    deprecatedForRegistration: [],
  };
  for (const unresolved of [false, true]) {
    const selector = {
      kind: "key-family",
      keyType: "EC2",
      curve: "P-256",
      algorithms: unresolved ? [-9] : [-9, -7],
      unresolvedAlgorithms: unresolved ? [-7] : [],
    } as const;
    const doc = { ...family, incidents: [{ ...incident, selector }] };
    const valid = withRevision(next, doc);
    const pin = trusted(valid);
    const policy = compilePolicy(valid, digests, pin);
    const ctx = { ...request(50), mode: "model" } as const;
    for (const [key, member, verdict] of [
      [affected, true, "deny"],
      [{ ...affected, curve: "P-384" }, false, "allow"],
      [{ ...affected, curve: null }, null, "indeterminate"],
    ] as const) {
      expect(incidentMembership(selector, key)).toBe(member);
      expect(decidePolicy(policy, { ...ctx, key }, pin).verdict).toBe(verdict);
    }
    const contradictory = { ...affected, alg: -9, curve: "P-384" };
    expect(contradictoryPolicyKey(contradictory)).toBe(true);
    expect(incidentMembership(selector, contradictory)).toBeNull();
    expect(
      decidePolicy(
        policy,
        {
          ...ctx,
          authority: {
            ...ctx.authority,
            links: [
              {
                ...subject,
                subject: "legacy",
                key: contradictory,
                at: t(10),
              },
            ],
          },
        },
        pin,
      ).verdict,
    ).not.toBe("allow");
    refuses(withRevision({ ...next, register: [-9] }, doc), "POLICY_CONFLICT", [
      "revisions",
      1,
      "register",
      0,
    ]);
    refuses(withRevision({ ...next, distrust: [-7] }, doc), "POLICY_CONFLICT", [
      "revisions",
      1,
      "distrust",
    ]);
  }
  const unresolved = {
    kind: "key-family",
    keyType: "EC2",
    curve: "P-256",
    algorithms: [-9],
    unresolvedAlgorithms: [-7, 456],
  } as const;
  const alias: PolicyKey = {
    alg: 456,
    type: null,
    curve: null,
    modulusBits: null,
    exponent: null,
  };
  expect(incidentMembership(unresolved, alias)).toBeNull();
  expect(incidentMembership(unresolved, { ...affected, alg: 456 })).toBe(true);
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
      const pin = trusted(doc);
      const policy = compilePolicy(doc, digests, pin);
      expect(policy.continuity).toBe("verified");
      expect(
        decidePolicy(
          policy,
          {
            ...request(10),
            action: "register",
            lifecycle: "new",
            authorizer: { ...request(10, "legacy"), key: affected },
          },
          pin,
        ).verdict,
      ).not.toBe("allow");
    }
    refuses(withRevision({ mode }), "POLICY_CONFLICT", [
      "revisions",
      1,
      "register",
    ]);
  }
});

it("requires a later proof opportunity in the same cohort before distrust", () => {
  for (const cutoff of [2, 3, 4]) {
    for (const registerAt of [0, 1, 2]) {
      for (const proveAt of [0, 1, 2, 3]) {
        for (const cohort of ["staff", "other"]) {
          const rule = (
            action: "register" | "proof",
            at: number,
          ): Restriction => ({
            alg: -257,
            actions: [action],
            cohorts: [action === "register" ? "staff" : cohort],
            from: t(at),
            until: t(at + 1),
            requireUV: true,
          });
          const doc = append(
            {
              ...base,
              revisions: [
                {
                  ...revision,
                  restrictions: [
                    rule("register", registerAt),
                    rule("proof", proveAt),
                  ],
                },
              ],
            },
            cutoff,
            null,
            -257,
          );
          if (
            cohort !== "staff" ||
            registerAt >= proveAt ||
            proveAt >= cutoff
          ) {
            refuses(doc, "POLICY_CONFLICT", ["revisions", 0, "register"]);
            continue;
          }
          const pin = trusted(doc);
          const policy = compilePolicy(doc, digests, pin);
          expect(
            decidePolicy(
              policy,
              {
                ...request(proveAt),
                action: "proof",
                lifecycle: "pendingProof",
                cohort,
              },
              pin,
            ).verdict,
          ).toBe("allow");
        }
      }
    }
  }
});

it("accepts deferred proof but rejects permanently unprovable preferences", () => {
  const first = {
    ...base,
    revisions: [
      { ...revision, authenticate: [-7], eligibleCohorts: ["staff"] },
    ],
  };
  refuses(first, "POLICY_CONFLICT", ["revisions", 0, "register"]);
  const proofWindow: Restriction = {
    alg: -257,
    actions: ["proof"],
    cohorts: ["staff"],
    from: t(50),
    until: t(51),
    requireUV: false,
  };
  const authenticationWindow: Restriction = {
    ...proofWindow,
    actions: ["authenticate"],
    from: t(51),
    until: null,
  };
  const later = withRevision(
    {
      mode: "freeze",
      register: [],
      authenticate: [-7, -257],
      restrictions: [proofWindow, authenticationWindow],
    },
    first,
  );
  const pin = trusted(later);
  const policy = compilePolicy(later, digests, pin);
  expect(
    decidePolicy(
      policy,
      {
        ...request(50),
        action: "proof",
        lifecycle: "pendingProof",
        cohort: "staff",
      },
      pin,
    ).verdict,
  ).toBe("allow");
  expect(
    decidePolicy(policy, { ...request(51), cohort: "staff" }, pin).verdict,
  ).toBe("allow");
  for (const restrictions of [
    [proofWindow, { ...authenticationWindow, cohorts: ["other"] }],
    [
      { ...proofWindow, from: t(51), until: t(52) },
      { ...authenticationWindow, from: t(50), until: t(51) },
    ],
  ]) {
    refuses(
      withRevision(
        {
          mode: "freeze",
          register: [],
          authenticate: [-7, -257],
          restrictions,
        },
        first,
      ),
      "POLICY_CONFLICT",
      ["revisions", 0, "register"],
    );
  }
  const offered = {
    ...base,
    targets: [-257, 123],
    revisions: [{ ...revision, register: [-257, 123] }],
  };
  refuses(offered, "POLICY_CONFLICT", ["revisions", 0, "register", 1]);
});

it("requires each preference to reach a proof under the revision that offers it", () => {
  const twoTargets = {
    ...base,
    targets: [-257, -9],
    revisions: [
      { ...revision, register: [-257, -9], authenticate: [-7, -257, -9] },
    ],
  };
  const later = withRevision({ register: [-257, -9] }, twoTargets);
  refuses(later, "POLICY_CONFLICT", ["revisions", 1, "register", 1]);
  const valid = withRevision({}, twoTargets);
  expect(compilePolicy(valid, digests, trusted(valid)).continuity).toBe(
    "verified",
  );
});

it("requires overlapping authority and registration in the same cohort", () => {
  const first = {
    ...base,
    revisions: [{ ...revision, authenticate: [], eligibleCohorts: ["staff"] }],
  };
  const proofLater: Partial<PolicyRevision> = {
    mode: "freeze",
    register: [],
    authenticate: [-257],
  };
  refuses(withRevision(proofLater, first), "POLICY_CONFLICT", [
    "revisions",
    0,
    "register",
  ]);
  const choices = (cohort: string, until: number): PolicyDocument => ({
    ...first,
    revisions: [
      {
        ...revision,
        authenticate: [-7],
        eligibleCohorts: ["staff"],
        restrictions: [
          {
            alg: -257,
            actions: ["register"],
            cohorts: ["staff"],
            from: t(10),
            until: t(20),
            requireUV: false,
          },
          {
            alg: -7,
            actions: ["enroll-authority"],
            cohorts: [cohort],
            from: t(0),
            until: t(until),
            requireUV: false,
          },
        ],
      },
    ],
  });
  for (const doc of [choices("other", 11), choices("staff", 10)])
    refuses(withRevision(proofLater, doc), "POLICY_CONFLICT", [
      "revisions",
      0,
      "register",
    ]);
  const passes = withRevision(proofLater, choices("staff", 11));
  expect(compilePolicy(passes, digests, trusted(passes)).continuity).toBe(
    "verified",
  );
});

it("a known RSA ID cannot bypass whole-family distrust merely by being listed as unresolved", () => {
  const earlier = append(base, 20, null, -257);
  const [incident] = earlier.incidents;
  assert(incident);
  const selector = {
    kind: "key-family",
    keyType: "RSA",
    curve: null,
    algorithms: [12345],
    unresolvedAlgorithms: [-257],
  } as const;
  const history = { ...earlier, incidents: [{ ...incident, selector }] };
  expect(incidentMembership(selector, { ...unaffected, type: null })).toBe(
    true,
  );
  const doc = {
    ...history,
    revisions: [
      {
        ...revision,
        restrictions: [
          {
            alg: -257,
            actions: ["proof"],
            cohorts: null,
            from: t(20),
            until: null,
            requireUV: false,
          },
        ],
      },
    ],
  } satisfies PolicyDocument;
  refuses(doc, "POLICY_CONFLICT", ["revisions", 0, "register"]);
});

it("the actual offer stops before the last proof, not just at a revision change", () => {
  const doc = {
    ...base,
    revisions: [
      {
        ...revision,
        restrictions: [
          {
            alg: -257,
            actions: ["proof"],
            cohorts: null,
            from: t(3),
            until: t(4),
            requireUV: false,
          },
        ],
      },
    ],
  } satisfies PolicyDocument;
  const pin = trusted(doc);
  const compiled = compilePolicy(doc, digests, pin);
  for (const [at, verdict] of [
    [2, "allow"],
    [3, "deny"],
    [4, "deny"],
  ] as const) {
    const ctx = {
      ...request(at),
      action: "register",
      lifecycle: "new",
      authorizer: { ...request(at, "authorizer"), key: affected },
    } as const;
    expect(decidePolicy(compiled, ctx, pin).verdict).toBe(verdict);
  }
});

it("a proof before a family incident is not enough if sign-in would start after it", () => {
  const before = append(base, 10, null);
  const [incident] = before.incidents;
  assert(incident);
  const doc = {
    ...before,
    sources: [-257],
    targets: [-7],
    incidents: [
      {
        ...incident,
        selector: {
          kind: "key-family",
          keyType: "EC2",
          curve: "P-256",
          algorithms: [-9],
          unresolvedAlgorithms: [-7],
        },
      },
    ],
    revisions: [
      {
        ...revision,
        register: [-7],
        deprecatedForRegistration: [],
        restrictions: [
          {
            alg: -7,
            actions: ["proof"],
            cohorts: null,
            from: t(3),
            until: t(4),
            requireUV: false,
          },
          {
            alg: -7,
            actions: ["authenticate"],
            cohorts: null,
            from: t(20),
            until: null,
            requireUV: false,
          },
        ],
      },
    ],
  } satisfies PolicyDocument;
  const pin = trusted(doc);
  const compiled = compilePolicy(doc, digests, pin);
  const ctx = {
    ...request(2),
    mode: "model",
    action: "register",
    lifecycle: "new",
    authorizer: request(2, "authorizer"),
  } as const;
  for (const [curve, verdict] of [
    ["P-256", "deny"],
    ["P-384", "allow"],
    [null, "indeterminate"],
  ] as const)
    expect(
      decidePolicy(compiled, { ...ctx, key: { ...affected, curve } }, pin)
        .verdict,
    ).toBe(verdict);
});

it("a delayed proof cannot rely on a sole authorizer whose enrollment window is entirely suspect", () => {
  const schedule = withRevision(
    { mode: "freeze", register: [], authenticate: [-257] },
    {
      ...base,
      revisions: [{ ...revision, authenticate: [-7] }],
    },
  );
  for (const start of [0, null]) {
    refuses(append(schedule, 20, start), "POLICY_CONFLICT", [
      "revisions",
      0,
      "register",
    ]);
  }
  const doc = append(schedule, 20, 10);
  const pin = trusted(doc);
  const compiled = compilePolicy(doc, digests, pin);
  for (const [ms, verdict] of [
    [9, "allow"],
    [10, "deny"],
    [11, "deny"],
  ] as const) {
    const ctx = {
      ...request(ms),
      action: "register",
      lifecycle: "new",
      authorizer: { ...request(ms, "authorizer"), key: affected },
    } as const;
    expect(decidePolicy(compiled, ctx, pin).verdict).toBe(verdict);
  }
});

it("an offer tests its authorizer's ancestors against the actual future proof window", () => {
  const doc = append(
    {
      ...base,
      revisions: [
        {
          ...revision,
          restrictions: [
            {
              alg: -257,
              actions: ["proof"],
              cohorts: null,
              from: t(50),
              until: null,
              requireUV: false,
            },
          ],
        },
      ],
    },
    20,
    10,
  );
  const pin = trusted(doc);
  const compiled = compilePolicy(doc, digests, pin);
  const authorizer = request(12, "authorizer");
  const ctx = {
    ...request(12),
    action: "register",
    lifecycle: "new",
    mode: "model",
  } as const;
  for (const [at, verdict] of [
    [t(9), "allow"],
    [t(10), "deny"],
    [null, "indeterminate"],
  ] as const) {
    const authority = {
      ...authorizer.authority,
      links: [{ ...subject, subject: "legacy-parent", key: affected, at }],
    };
    expect(
      decidePolicy(
        compiled,
        { ...ctx, authorizer: { ...authorizer, authority } },
        pin,
      ).verdict,
    ).toBe(verdict);
    const prove = {
      ...request(50),
      action: "proof",
      lifecycle: "pendingProof",
      mode: "model",
      authority: { ...ctx.authority, links: authority.links },
    } as const;
    expect(decidePolicy(compiled, prove, pin).verdict).toBe(verdict);
  }
});
