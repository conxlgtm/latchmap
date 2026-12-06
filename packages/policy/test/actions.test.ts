import assert from "node:assert/strict";
import {
  policyActions,
  type PolicyAction,
  type PolicyContext,
  type PolicyDocument,
  type PolicyIncident,
  type PolicyKey,
  type PolicyRevision,
} from "@latchmap/core/policy-types";
import { expect, it } from "vitest";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { decidePolicy, registrationPreferences } from "../src/actions.ts";
import { compilePolicy } from "../src/compile.ts";

const origin = Date.UTC(2027, 0, 1);
const at = (ms: number) => new Date(origin + ms).toISOString();
const ec: PolicyKey = {
  alg: -7,
  type: "EC2",
  curve: "P-256",
  modulusBits: null,
  exponent: null,
};
const rsa: PolicyKey = {
  alg: -257,
  type: "RSA",
  curve: null,
  modulusBits: 2048,
  exponent: 65537,
};
const future: PolicyKey = {
  alg: 2147483647,
  type: null,
  curve: null,
  modulusBits: null,
  exponent: null,
};
const esp: PolicyKey = { ...ec, alg: -9 };
const strict = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 10,
};
const profile = {
  id: "staff",
  requirements: {
    register: strict,
    authenticate: strict,
    proof: strict,
    "enroll-authority": strict,
    "sensitive-session": strict,
    retire: strict,
    recover: strict,
  },
  requireIndependentRecovery: true,
};
const first: PolicyRevision = {
  id: "initial",
  effective: at(0),
  mode: "ordinary",
  register: [2147483647, -257],
  authenticate: [-7, -9, -257, 2147483647],
  deprecatedForRegistration: [-7],
  distrust: [],
  eligibleCohorts: null,
  restrictions: [],
  retirement: "after-proof",
};
const base: PolicyDocument = {
  kind: "policy",
  schemaVersion: "1.0",
  rp: "demo",
  sources: [-7],
  targets: [-257, 2147483647],
  profiles: [profile],
  revisions: [first],
  incidents: [],
};
const event: PolicyIncident = {
  id: "first-report",
  effective: at(100),
  suspectedSince: at(50),
  selector: { kind: "algorithm", alg: -7 },
  priorDigest: null,
  rationale: "Scoped incident report.",
};

// Selecting this fixture for approval is deliberate. Production callers supply an external anchor.
function approve(doc: PolicyDocument) {
  const head = doc.incidents.at(-1);
  return compilePolicy(doc, policyDigests, {
    rp: doc.rp,
    head: head ? policyDigests.incident(doc.rp, head) : null,
    policyDigest: policyDigests.policy(doc),
  });
}

function request(
  action: PolicyAction,
  ms = 100,
  key = action === "retire" ? ec : rsa,
): PolicyContext {
  return {
    rp: "demo",
    at: at(ms),
    action,
    mode: "execute",
    profile: "staff",
    cohort: "first",
    key,
    lifecycle:
      action === "register"
        ? "new"
        : action === "proof"
          ? "pendingProof"
          : "active",
    assurance: {
      at: at(ms),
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

it("applies each action at the first instant and at both edges of its proof window", () => {
  const policy = approve(base);
  for (const action of policyActions) {
    for (const [ms, verdict] of [
      [-1, "deny"],
      [0, "allow"],
      [1, "allow"],
    ] as const) {
      expect(decidePolicy(policy, request(action, ms)).verdict).toBe(verdict);
    }
    for (const [age, verdict] of [
      [-1, "deny"],
      [0, "allow"],
      [9, "allow"],
      [10, "deny"],
      [11, "deny"],
    ] as const) {
      const ctx = request(action);
      expect(
        decidePolicy(policy, {
          ...ctx,
          assurance: { ...ctx.assurance, at: at(100 - age) },
        }).verdict,
      ).toBe(verdict);
    }
  }
  expect(
    decidePolicy(policy, { ...request("authenticate", -1), mode: "model" })
      .verdict,
  ).toBe("indeterminate");
  for (const change of [
    { rp: "DEMO" },
    { at: "2027-02-30T00:00:00Z" },
    { profile: "other" },
  ]) {
    expect(
      decidePolicy(policy, { ...request("authenticate"), ...change }).verdict,
    ).toBe("deny");
  }
});

it("checks all authority at and after an incident, even if a prior action succeeded", () => {
  const policy = approve({ ...base, incidents: [event] });
  const links = [
    { key: rsa, at: at(91) },
    { key: ec, at: at(62) },
  ];
  for (const action of policyActions) {
    for (const [ms, verdict] of [
      [99, "allow"],
      [100, "deny"],
      [101, "deny"],
    ] as const) {
      expect(
        decidePolicy(policy, {
          ...request(action, ms),
          authority: { complete: true, links },
        }).verdict,
      ).toBe(verdict);
    }
    expect(decidePolicy(policy, request(action, 100, ec)).reason).toBe(
      "DISTRUSTED_KEY",
    );
  }
  const before = decidePolicy(policy, request("authenticate", 99, ec));
  expect(before.verdict).toBe("allow");
  expect(
    decidePolicy(policy, {
      ...request("sensitive-session", 100, ec),
      binding: before.binding,
    }).verdict,
  ).toBe("deny");
  const offered = decidePolicy(policy, request("register", 99, rsa));
  expect(offered.binding?.historyHead).toBeNull();
  expect(decidePolicy(policy, request("register", 100, rsa)).verdict).toBe(
    "allow",
  );
  expect(
    decidePolicy(policy, {
      ...request("register", 100, rsa),
      binding: offered.binding,
    }).reason,
  ).toBe("STALE_BINDING");
});

it("combines effective amendments without promoting gaps or moving a decision backward in time", () => {
  const amendment = {
    ...event,
    id: "earlier-onset",
    effective: at(110),
    suspectedSince: at(45),
    priorDigest: policyDigests.incident(base.rp, event),
  };
  const policy = approve({ ...base, incidents: [event, amendment] });
  const ctx = { ...request("proof"), mode: "model" } as const;
  // The result table gives the last safe enrollment instant, not an incident implementation.
  for (const [decisionTime, lastSafe] of [
    [99, 98],
    [100, 49],
    [109, 49],
    [110, 44],
    [111, 44],
  ] as const) {
    for (const enrollment of [44, 45, 49, 50, 51]) {
      const query = {
        ...ctx,
        at: at(decisionTime),
        assurance: { ...ctx.assurance, at: at(decisionTime) },
        authority: { complete: true, links: [{ at: at(enrollment), key: ec }] },
      };
      expect(decidePolicy(policy, query).verdict).toBe(
        enrollment <= lastSafe ? "allow" : "deny",
      );
    }
  }
  const unknownStart = approve({
    ...base,
    incidents: [{ ...event, suspectedSince: null }],
  });
  for (const [history, authority] of [
    [policy, { complete: false, links: [] }],
    [policy, { complete: true, links: [{ key: ec, at: null }] }],
    [policy, { complete: true, links: [{ key: null, at: at(50) }] }],
    [unknownStart, { complete: true, links: [{ key: ec, at: at(1) }] }],
  ] as const) {
    expect(decidePolicy(history, { ...ctx, authority }).verdict).toBe(
      "indeterminate",
    );
    expect(
      decidePolicy(history, { ...ctx, authority, mode: "execute" }).verdict,
    ).toBe("deny");
  }
  expect(decidePolicy(unknownStart, { ...ctx, key: ec }).verdict).toBe("deny");
  expect(decidePolicy(unknownStart, ctx).verdict).toBe("allow");
});

it("distinguishes an exact identifier incident from a parameter-scoped family incident", () => {
  const exact = approve({ ...base, incidents: [event] });
  const family = approve({
    ...base,
    incidents: [
      {
        ...event,
        selector: {
          kind: "key-family",
          keyType: "EC2",
          curve: "P-256",
          algorithms: [-9],
          unresolvedAlgorithms: [-7],
        },
      },
    ],
  });
  const ctx = { ...request("authenticate"), mode: "model" } as const;
  for (const [key, exactVerdict, familyVerdict] of [
    [ec, "deny", "deny"],
    [esp, "allow", "deny"],
    [rsa, "allow", "allow"],
    [{ ...ec, curve: "P-384" }, "deny", "allow"],
    [{ ...ec, curve: null }, "deny", "indeterminate"],
    [{ ...ec, alg: future.alg }, "allow", "deny"],
    [future, "allow", "indeterminate"],
  ] as const) {
    expect(decidePolicy(exact, { ...ctx, key }).verdict).toBe(exactVerdict);
    expect(decidePolicy(family, { ...ctx, key }).verdict).toBe(familyVerdict);
  }
});

it("separates ordered offers from login, scheduled refusal and observed verifier parameters", () => {
  const policy = approve({
    ...base,
    revisions: [{ ...first, authenticate: [-7] }],
  });
  const candidates = [ec, { ...rsa, exponent: 3 }, rsa, future, rsa];
  const reg = request("register");
  expect(registrationPreferences(policy, reg, candidates)).toEqual([-257]);
  expect(
    registrationPreferences(policy, { ...reg, mode: "model" }, candidates),
  ).toEqual([2147483647, -257]);
  expect(
    decidePolicy(policy, { ...reg, mode: "model", key: future }),
  ).toMatchObject({ verdict: "allow", reason: "MODELED_POLICY_ONLY" });
  expect(decidePolicy(policy, request("authenticate", 100, ec)).verdict).toBe(
    "allow",
  );
  expect(decidePolicy(policy, request("authenticate", 100, rsa)).verdict).toBe(
    "deny",
  );
  expect(decidePolicy(policy, request("register", 100, ec)).verdict).toBe(
    "deny",
  );
  const ordinary = approve(base);
  for (const key of [
    future,
    esp,
    { ...ec, curve: "P-384" },
    { ...rsa, modulusBits: 3072 },
    { ...rsa, exponent: 3 },
    { ...rsa, type: "EC2" },
    { ...ec, exponent: 65537 },
  ]) {
    expect(
      decidePolicy(ordinary, request("authenticate", 100, key)).verdict,
    ).toBe("deny");
  }
  expect(
    decidePolicy(ordinary, { ...request("register"), verifier: null }).verdict,
  ).toBe("deny");
  const cutoff: PolicyRevision = {
    ...first,
    id: "cutoff",
    effective: at(10),
    register: [2147483647],
    authenticate: [2147483647],
    retirement: "disabled",
  };
  const restored = { ...first, id: "later", effective: at(20) };
  const planned = approve({ ...base, revisions: [first, cutoff, restored] });
  for (const [ms, verdict] of [
    [9, "allow"],
    [10, "deny"],
    [11, "deny"],
    [19, "deny"],
    [20, "allow"],
    [21, "allow"],
  ] as const) {
    for (const action of policyActions) {
      const query = request(action, ms);
      expect(decidePolicy(planned, query).verdict).toBe(verdict);
      expect(
        decidePolicy(planned, { ...query, lifecycle: "retired" }).verdict,
      ).toBe("deny");
    }
  }
});

it("requires the correct live row, consent, proof and continuity before row retirement", () => {
  const policy = approve(base);
  for (const action of policyActions) {
    for (const lifecycle of ["retired", "revoked", "lost", "unknown"] as const)
      expect(
        decidePolicy(policy, { ...request(action), lifecycle }).verdict,
      ).toBe("deny");
    expect(
      decidePolicy(policy, { ...request(action), lifecycle: "pendingProof" })
        .verdict,
    ).toBe(action === "proof" ? "allow" : "deny");
  }
  for (const consented of [true, false])
    for (const provedReplacement of [true, false])
      for (const continuity of [true, false]) {
        expect(
          decidePolicy(policy, {
            ...request("retire"),
            retirement: { consented, provedReplacement, continuity },
          }).verdict,
        ).toBe(consented && provedReplacement && continuity ? "allow" : "deny");
      }
  expect(
    decidePolicy(policy, { ...request("retire"), retirement: null }).verdict,
  ).toBe("deny");
  expect(decidePolicy(policy, request("retire", 100, rsa)).verdict).toBe(
    "deny",
  );
  for (const mode of ["freeze", "retirement-only"] as const) {
    const stopped = approve({
      ...base,
      revisions: [{ ...first, mode, register: [], retirement: "disabled" }],
    });
    expect(
      registrationPreferences(stopped, request("register"), [rsa]),
    ).toEqual([]);
    for (const action of ["register", "enroll-authority", "retire"] as const)
      expect(decidePolicy(stopped, request(action)).verdict).toBe("deny");
    expect(decidePolicy(stopped, request("authenticate")).verdict).toBe(
      "allow",
    );
  }
});

it("honors campaign eligibility and the half-open union of complete action predicates", () => {
  const rule = {
    alg: -257,
    actions: ["register"] as const,
    cohorts: ["first"],
    from: at(20),
    until: at(25),
    requireUV: true,
  };
  const policy = approve({
    ...base,
    revisions: [
      {
        ...first,
        eligibleCohorts: ["first", "next"],
        restrictions: [
          rule,
          { ...rule, cohorts: ["next"], from: at(25), until: null },
        ],
      },
    ],
  });
  for (const [ms, cohort, verdict] of [
    [19, "first", "deny"],
    [20, "first", "allow"],
    [24, "first", "allow"],
    [25, "first", "deny"],
    [26, "first", "deny"],
    [25, "next", "allow"],
    [26, "next", "allow"],
    [25, "other", "deny"],
  ] as const) {
    expect(
      decidePolicy(policy, { ...request("register", ms), cohort }).verdict,
    ).toBe(verdict);
  }
  expect(
    decidePolicy(policy, {
      ...request("register", 21),
      cohort: null,
      mode: "model",
    }).verdict,
  ).toBe("indeterminate");
  expect(
    decidePolicy(policy, { ...request("authenticate", 10), cohort: "other" })
      .verdict,
  ).toBe("allow");
});

it("never treats an old decision, restored snapshot or alternate branch as current authority", () => {
  const newer = { ...first, effective: at(10), id: "cutoff" };
  const doc = { ...base, revisions: [first, newer] };
  const policy = approve(doc);
  const binding = decidePolicy(policy, request("authenticate", 10)).binding;
  assert(binding);
  const old = decidePolicy(policy, request("authenticate", 9)).binding;
  const uncertified = compilePolicy(doc, policyDigests);
  const alternate = compilePolicy(
    doc,
    policyDigests,
    undefined,
    "alternate-history",
  );
  const mismatch = compilePolicy(base, policyDigests, {
    rp: "demo",
    head: null,
    policyDigest: policy.policyDigest,
  });
  for (const action of policyActions) {
    for (const stale of [
      old,
      { ...binding, policyDigest: "0".repeat(64) },
      { ...binding, historyHead: "1".repeat(64) },
    ])
      expect(
        decidePolicy(policy, { ...request(action, 10), binding: stale })
          .verdict,
      ).toBe("deny");
    for (const invalid of [
      uncertified,
      alternate,
      mismatch,
      structuredClone(policy),
    ])
      expect(decidePolicy(invalid, request(action)).verdict).toBe("deny");
  }
  const modeled = { ...request("authenticate"), mode: "model" } as const;
  expect(decidePolicy(uncertified, modeled).reason).toBe(
    "MODELED_UNVERIFIED_HISTORY",
  );
  expect(decidePolicy(alternate, modeled).reason).toBe(
    "MODELED_ALTERNATE_HISTORY",
  );
  expect(
    decidePolicy(
      compilePolicy({ ...base, incidents: [event] }, policyDigests),
      modeled,
    ).verdict,
  ).toBe("indeterminate");
});

it("requires per-action proof and distinguishes negative from unknown recovery evidence", () => {
  const lenient = {
    ...strict,
    requireUV: false,
    requirePhishingResistance: false,
    maxAgeMs: 1000,
  };
  const policy = approve({
    ...base,
    profiles: [
      {
        ...profile,
        requirements: { ...profile.requirements, authenticate: lenient },
      },
    ],
  });
  const login = request("authenticate");
  const weak = {
    ...login.assurance,
    at: at(1),
    uv: false,
    phishingResistant: false,
  };
  expect(decidePolicy(policy, { ...login, assurance: weak }).verdict).toBe(
    "allow",
  );
  for (const action of [
    "sensitive-session",
    "enroll-authority",
    "register",
    "retire",
    "recover",
  ] as const)
    expect(
      decidePolicy(policy, { ...request(action), assurance: weak }).verdict,
    ).toBe("deny");
  const ctx = request("recover");
  for (const field of [
    "uv",
    "phishingResistant",
    "approved",
    "independent",
  ] as const) {
    for (const value of [false, null, true] as const) {
      const assurance = { ...ctx.assurance, [field]: value };
      expect(
        decidePolicy(policy, { ...ctx, mode: "model", assurance }).verdict,
      ).toBe(
        value === true ? "allow" : value === null ? "indeterminate" : "deny",
      );
      expect(decidePolicy(policy, { ...ctx, assurance }).verdict).toBe(
        value === true ? "allow" : "deny",
      );
    }
  }
  const external = {
    ...ctx,
    key: null,
    recoveryMethod: "noncredential",
  } as const;
  expect(decidePolicy(policy, { ...external, mode: "model" }).verdict).toBe(
    "allow",
  );
  expect(decidePolicy(policy, external).verdict).toBe("deny");
  const incident = approve({ ...base, incidents: [event] });
  for (const key of [ec, null]) {
    expect(
      decidePolicy(incident, { ...ctx, key, mode: "model" }).verdict,
    ).not.toBe("allow");
  }
  expect(
    decidePolicy(policy, { ...ctx, key: null, mode: "model" }).verdict,
  ).toBe("indeterminate");
  expect(
    decidePolicy(policy, { ...ctx, assurance: { ...ctx.assurance, at: null } })
      .verdict,
  ).toBe("deny");
});
