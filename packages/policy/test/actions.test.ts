import assert from "node:assert/strict";
import {
  policyActions,
  type HistoryAnchor,
  type PolicyAction,
  type PolicyBinding,
  type PolicyContext,
  type PolicyDocument,
  type PolicyIncident,
  type PolicyKey,
  type PolicyPath,
  type PolicyRevision,
} from "@latchmap/core/policy-types";
import { expect, it } from "vitest";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { decidePolicy, registrationPreferences } from "../src/actions.ts";
import { compilePolicy, PolicyCompileError } from "../src/compile.ts";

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

function testAnchor(doc: PolicyDocument): HistoryAnchor {
  const head = doc.incidents.at(-1);
  return {
    rp: doc.rp,
    head: head ? policyDigests.incident(doc.rp, head) : null,
    policyDigest: policyDigests.policy(doc),
  };
}

function approve(doc: PolicyDocument) {
  const anchor = testAnchor(doc);
  const compiled = compilePolicy(doc, policyDigests, anchor);
  return {
    anchor,
    compiled,
    evaluate: (ctx: PolicyContext) => decidePolicy(compiled, ctx, anchor),
    preferences: (ctx: PolicyContext, candidates: readonly PolicyKey[]) =>
      registrationPreferences(compiled, ctx, candidates, anchor),
  };
}

const owner = { rp: "demo", account: "account-a" };

function path(subject: string, ms: number, key = rsa): PolicyPath {
  const scope = { ...owner, subject };
  return {
    ...scope,
    key,
    lifecycle: "active",
    assurance: {
      ...scope,
      at: at(ms),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    authority: { ...scope, complete: true, links: [] },
  };
}

function request(
  action: PolicyAction,
  ms = 100,
  key = action === "retire" ? ec : rsa,
): PolicyContext {
  const subject = path("requested-key", ms, key);
  const authorizer = path("authorizer", ms);
  return {
    ...subject,
    at: at(ms),
    action,
    mode: "execute",
    profile: "staff",
    cohort: "first",
    lifecycle:
      action === "register"
        ? "new"
        : action === "proof"
          ? "pendingProof"
          : "active",
    authorizer,
    verifier: "simplewebauthn-14.1.0",
    use: { kind: "fresh" },
    retirement: {
      consented: true,
      continuity: "confirmed",
      replacement: {
        ...path("replacement", ms),
        persistedAt: at(ms - 2),
        usable: "yes",
      },
    },
  };
}

function epoch(
  anchor: HistoryAnchor,
  { rp, account, subject }: PolicyContext,
  revision = "initial",
  historyHead = anchor.head,
): PolicyBinding {
  return {
    rp,
    account,
    subject,
    revision,
    historyHead,
    policyDigest: anchor.policyDigest,
  };
}

function resume(
  ctx: PolicyContext,
  binding: PolicyBinding | null,
): PolicyContext {
  return { ...ctx, use: { kind: "resumed", binding } };
}

function withSession(
  ctx: PolicyContext,
  anchor: HistoryAnchor,
  revision?: string,
  head?: string | null,
): PolicyContext {
  return ctx.action === "sensitive-session"
    ? resume(ctx, epoch(anchor, ctx, revision, head))
    : ctx;
}

function link(
  subject: string,
  key: PolicyKey | null,
  enrolledAt: string | null,
) {
  return { ...owner, subject, key, at: enrolledAt };
}

it("applies each action at the first instant and at both edges of its proof window", () => {
  const policy = approve(base);
  for (const action of policyActions) {
    for (const [ms, verdict] of [
      [-1, "deny"],
      [0, "allow"],
      [1, "allow"],
    ] as const) {
      const ctx = withSession(request(action, ms), policy.anchor);
      expect(policy.evaluate(ctx).verdict, action).toBe(verdict);
    }
    for (const [age, verdict] of [
      [-1, "deny"],
      [0, "allow"],
      [9, "allow"],
      [10, "deny"],
      [11, "deny"],
    ] as const) {
      const ctx = withSession(request(action), policy.anchor);
      expect(
        policy.evaluate({
          ...ctx,
          assurance: { ...ctx.assurance, at: at(100 - age) },
        }).verdict,
      ).toBe(verdict);
    }
  }
  expect(
    policy.evaluate({ ...request("authenticate", -1), mode: "model" }).verdict,
  ).toBe("indeterminate");
  for (const change of [
    { rp: "DEMO" },
    { at: "2027-02-30T00:00:00Z" },
    { profile: "other" },
  ]) {
    expect(
      policy.evaluate({ ...request("authenticate"), ...change }).verdict,
    ).toBe("deny");
  }
});

it("checks all authority at and after an incident, even if a prior action succeeded", () => {
  const policy = approve({ ...base, incidents: [event] });
  const links = [
    link("independent-parent", rsa, at(91)),
    link("legacy-parent", ec, at(62)),
  ];
  for (const action of policyActions) {
    for (const [ms, verdict] of [
      [98, "allow"],
      [99, action === "register" ? "deny" : "allow"],
      [100, "deny"],
      [101, "deny"],
    ] as const) {
      const ctx = withSession(
        request(action, ms),
        policy.anchor,
        "initial",
        ms < 100 ? null : policy.anchor.head,
      );
      expect(
        policy.evaluate({
          ...ctx,
          authority: { ...ctx.authority, links },
        }).verdict,
        action,
      ).toBe(verdict);
    }
    const affected = withSession(request(action, 100, ec), policy.anchor);
    expect(policy.evaluate(affected).reason, action).toBe("DISTRUSTED_KEY");
  }
  const before = policy.evaluate(request("authenticate", 99, ec));
  expect(before.verdict).toBe("allow");
  expect(
    policy.evaluate(
      resume(request("sensitive-session", 100, ec), before.binding),
    ).verdict,
  ).toBe("deny");
  const offered = policy.evaluate(request("register", 99, rsa));
  expect(offered.binding?.historyHead).toBeNull();
  expect(policy.evaluate(request("register", 100, rsa)).verdict).toBe("allow");
  expect(
    policy.evaluate(resume(request("register", 100, rsa), offered.binding))
      .reason,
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
        authority: {
          ...ctx.authority,
          links: [link("parent", ec, at(enrollment))],
        },
      };
      expect(policy.evaluate(query).verdict).toBe(
        enrollment <= lastSafe ? "allow" : "deny",
      );
    }
  }
  const unknownStart = approve({
    ...base,
    incidents: [{ ...event, suspectedSince: null }],
  });
  for (const [history, authority] of [
    [policy, { ...ctx.authority, complete: false }],
    [policy, { ...ctx.authority, links: [link("parent", ec, null)] }],
    [policy, { ...ctx.authority, links: [link("parent", null, at(50))] }],
    [unknownStart, { ...ctx.authority, links: [link("parent", ec, at(1))] }],
  ] as const) {
    expect(history.evaluate({ ...ctx, authority }).verdict).toBe(
      "indeterminate",
    );
    expect(
      history.evaluate({ ...ctx, authority, mode: "execute" }).verdict,
    ).toBe("deny");
  }
  expect(unknownStart.evaluate({ ...ctx, key: ec }).verdict).toBe("deny");
  expect(unknownStart.evaluate(ctx).verdict).toBe("allow");
});

it("distinguishes an exact identifier incident from a parameter-scoped family incident", () => {
  const exact = approve({ ...base, incidents: [event] });
  const family = approve({
    ...base,
    revisions: [
      first,
      {
        ...first,
        id: "after-family-report",
        effective: at(100),
        authenticate: [-7, -257, 2147483647],
      },
    ],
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
    expect(exact.evaluate({ ...ctx, key }).verdict).toBe(exactVerdict);
    expect(family.evaluate({ ...ctx, key }).verdict).toBe(familyVerdict);
  }
  const knownOtherCurve = { ...ec, curve: "P-384" };
  const contradictory = { ...esp, curve: "P-384" };
  expect(family.evaluate({ ...ctx, key: contradictory }).verdict).toBe("deny");
  for (const [key, verdict] of [
    [ec, "deny"],
    [knownOtherCurve, "allow"],
    [{ ...ec, curve: null }, "indeterminate"],
    [contradictory, "indeterminate"],
  ] as const) {
    const authority = {
      ...ctx.authority,
      links: [link("parent", key, at(50))],
    };
    expect(family.evaluate({ ...ctx, authority }).verdict).toBe(verdict);
  }
});

it("separates ordered offers from login, scheduled refusal and observed verifier parameters", () => {
  const policy = approve({
    ...base,
    revisions: [
      { ...first, authenticate: [-7] },
      { ...first, id: "proof-enabled", effective: at(110) },
    ],
  });
  const candidates = [ec, { ...rsa, exponent: 3 }, rsa, future, rsa];
  const reg = {
    ...request("register"),
    authorizer: path("authorizer", 100, ec),
  };
  expect(policy.preferences(reg, candidates)).toEqual([-257]);
  expect(policy.preferences({ ...reg, mode: "model" }, candidates)).toEqual([
    2147483647, -257,
  ]);
  expect(registrationPreferences(policy.compiled, reg, candidates)).toEqual([]);
  expect(policy.evaluate({ ...reg, mode: "model", key: future })).toMatchObject(
    { verdict: "allow", reason: "MODELED_POLICY_ONLY" },
  );
  expect(policy.evaluate(request("authenticate", 100, ec)).verdict).toBe(
    "allow",
  );
  expect(policy.evaluate(request("authenticate", 100, rsa)).verdict).toBe(
    "deny",
  );
  expect(policy.evaluate(request("register", 100, ec)).verdict).toBe("deny");
  expect(policy.evaluate(request("proof", 100, rsa)).verdict).toBe("deny");
  expect(policy.evaluate(request("proof", 110, rsa)).verdict).toBe("allow");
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
    expect(ordinary.evaluate(request("authenticate", 100, key)).verdict).toBe(
      "deny",
    );
  }
  expect(
    ordinary.evaluate({ ...request("register"), verifier: null }).verdict,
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
  for (const [ms, revision, verdict] of [
    [9, "initial", "allow"],
    [10, "cutoff", "deny"],
    [11, "cutoff", "deny"],
    [19, "cutoff", "deny"],
    [20, "later", "allow"],
    [21, "later", "allow"],
  ] as const) {
    for (const action of policyActions) {
      const query = withSession(request(action, ms), planned.anchor, revision);
      expect(planned.evaluate(query).verdict, action).toBe(verdict);
      expect(
        planned.evaluate({ ...query, lifecycle: "retired" }).verdict,
        action,
      ).toBe("deny");
    }
  }
  const offer = planned.evaluate(request("register", 9));
  expect(offer.verdict).toBe("allow");
  expect(
    planned.evaluate(resume(request("register", 10), offer.binding)).reason,
  ).toBe("STALE_BINDING");
  expect(planned.evaluate(request("register", 10)).reason).toBe(
    "REGISTRATION_NOT_PERMITTED",
  );
});

it("does not restore unavailable rows or authority during a registration freeze", () => {
  const policy = approve(base);
  for (const action of policyActions) {
    const ctx = withSession(request(action), policy.anchor);
    for (const lifecycle of ["retired", "revoked", "lost", "unknown"] as const)
      expect(policy.evaluate({ ...ctx, lifecycle }).verdict).toBe("deny");
    expect(policy.evaluate({ ...ctx, lifecycle: "pendingProof" }).verdict).toBe(
      action === "proof" ? "allow" : "deny",
    );
  }
  const retire = request("retire");
  assert(retire.retirement?.replacement);
  for (const consented of [true, false])
    for (const usable of ["yes", "no"] as const)
      for (const continuity of ["confirmed", "failed"] as const) {
        const retirement = {
          ...retire.retirement,
          consented,
          continuity,
          replacement: { ...retire.retirement.replacement, usable },
        };
        expect(policy.evaluate({ ...retire, retirement }).verdict).toBe(
          consented && usable === "yes" && continuity === "confirmed"
            ? "allow"
            : "deny",
        );
      }
  expect(policy.evaluate({ ...retire, retirement: null }).verdict).toBe("deny");
  expect(policy.evaluate(request("retire", 100, rsa)).verdict).toBe("deny");
  for (const mode of ["freeze", "retirement-only"] as const) {
    const stopped = approve({
      ...base,
      revisions: [{ ...first, mode, register: [], retirement: "disabled" }],
    });
    expect(stopped.preferences(request("register"), [rsa])).toEqual([]);
    for (const action of policyActions) {
      const ctx = withSession(request(action), stopped.anchor);
      expect(stopped.evaluate(ctx).verdict, action).toBe(
        action === "register" ||
          action === "enroll-authority" ||
          action === "retire"
          ? "deny"
          : "allow",
      );
    }
  }
});

it("honors campaign eligibility and the half-open union of complete action predicates", () => {
  for (const action of policyActions) {
    const start = {
      alg: action === "retire" ? -7 : -257,
      actions: [action],
      cohorts: ["first"],
      from: at(20),
      until: at(25),
      requireUV: true,
    };
    const later = {
      ...start,
      cohorts: ["next"],
      from: at(25),
      until: null,
      requireUV: false,
    };
    for (const restrictions of [
      [start, later],
      [later, start],
    ]) {
      const policy = approve({
        ...base,
        profiles: [
          {
            ...profile,
            requirements: {
              ...profile.requirements,
              [action]: { ...strict, requireUV: false },
            },
          },
        ],
        revisions: [
          { ...first, eligibleCohorts: ["first", "next"], restrictions },
        ],
      });
      for (const [ms, cohort, uv, result] of [
        [19, "first", true, "deny"],
        [20, "first", true, "allow"],
        [24, "first", true, "allow"],
        [24, "first", false, "deny"],
        [24, "first", null, "indeterminate"],
        [24, null, true, "indeterminate"],
        [24, "other", null, "deny"],
        [25, "first", true, "deny"],
        [26, "first", true, "deny"],
        [25, "next", false, "allow"],
        [26, "next", null, "allow"],
        [26, "other", true, "deny"],
      ] as const) {
        const ctx = withSession(request(action, ms), policy.anchor);
        const query = { ...ctx, cohort, assurance: { ...ctx.assurance, uv } };
        expect(
          policy.evaluate({ ...query, mode: "model" }).verdict,
          action,
        ).toBe(result);
        expect(policy.evaluate(query).verdict, action).toBe(
          result === "indeterminate" ? "deny" : result,
        );
      }
    }
  }
  const eligible = approve({
    ...base,
    revisions: [{ ...first, eligibleCohorts: ["first"] }],
  });
  for (const action of policyActions) {
    const ctx = withSession(request(action), eligible.anchor);
    expect(eligible.evaluate({ ...ctx, cohort: "other" }).verdict, action).toBe(
      action === "register" ||
        action === "enroll-authority" ||
        action === "retire"
        ? "deny"
        : "allow",
    );
  }
});

it("never treats an old decision, restored snapshot or alternate branch as current authority", () => {
  const newer = { ...first, effective: at(10), id: "cutoff" };
  const doc = { ...base, revisions: [first, newer] };
  const policy = approve(doc);
  const prior = approve(base);
  const emergency = approve({ ...doc, incidents: [event] });
  const uncertified = compilePolicy(doc, policyDigests);
  const alternate = compilePolicy(doc, policyDigests, emergency.anchor, {
    baseline: emergency.compiled,
    at: at(100),
  });
  const mismatch = compilePolicy(base, policyDigests, policy.anchor);

  for (const action of policyActions) {
    const ctx = request(action);
    const valid = epoch(policy.anchor, ctx, "cutoff");
    expect(policy.evaluate(resume(ctx, valid)), action).toMatchObject({
      verdict: "allow",
      binding: valid,
    });
    expect(policy.evaluate(resume(ctx, null)).reason, action).toBe(
      "MISSING_BINDING",
    );
    for (const stale of [
      { ...valid, revision: "initial" },
      { ...valid, policyDigest: prior.anchor.policyDigest },
      { ...valid, historyHead: "1".repeat(64) },
      { ...valid, rp: "DEMO" },
      { ...valid, account: "Account-a" },
      { ...valid, subject: "Requested-key" },
    ])
      expect(policy.evaluate(resume(ctx, stale)).reason, action).toBe(
        "STALE_BINDING",
      );

    const resumed = resume(ctx, valid);
    const withoutAnchor = decidePolicy(policy.compiled, ctx);
    expect(withoutAnchor.reason, action).toBe("HISTORY_NOT_VERIFIED");
    for (const anchor of [
      undefined,
      null,
      { ...policy.anchor, head: emergency.anchor.head },
      { ...policy.anchor, policyDigest: prior.anchor.policyDigest },
      { ...policy.anchor, rp: "DEMO" },
      emergency.anchor,
    ])
      expect(
        decidePolicy(policy.compiled, resumed, anchor).verdict,
        action,
      ).toBe("deny");
    for (const invalid of [
      uncertified,
      mismatch,
      structuredClone(policy.compiled),
    ])
      expect(
        decidePolicy(invalid, resumed, policy.anchor).verdict,
        action,
      ).toBe("deny");

    const atFork = withSession(request(action), policy.anchor, "cutoff");
    expect(
      decidePolicy(alternate, atFork, emergency.anchor).reason,
      action,
    ).toBe("ALTERNATE_HISTORY");
    const modelCtx = { ...atFork, mode: "model" } as const;
    expect(decidePolicy(alternate, modelCtx).reason, action).toBe(
      "MODELED_ALTERNATE_HISTORY",
    );
    expect(
      decidePolicy(alternate, modelCtx, emergency.anchor).verdict,
      action,
    ).toBe("allow");
    expect(
      decidePolicy(alternate, modelCtx, policy.anchor).verdict,
      action,
    ).toBe("indeterminate");
  }

  const fresh = request("sensitive-session");
  expect(policy.evaluate(fresh).reason).toBe("MISSING_BINDING");
  const authenticated = policy.evaluate(request("authenticate"));
  expect(authenticated.verdict).toBe("allow");
  expect(policy.evaluate(resume(fresh, authenticated.binding)).verdict).toBe(
    "allow",
  );
  expect(
    decidePolicy(alternate, { ...request("authenticate", 99), mode: "model" })
      .verdict,
  ).toBe("indeterminate");
  expect(() =>
    compilePolicy(doc, policyDigests, policy.anchor, {
      baseline: emergency.compiled,
      at: at(100),
    }),
  ).toThrow(PolicyCompileError);

  const modeled = { ...request("authenticate"), mode: "model" } as const;
  expect(decidePolicy(uncertified, modeled).reason).toBe(
    "MODELED_UNVERIFIED_HISTORY",
  );
  expect(
    decidePolicy(
      compilePolicy({ ...doc, incidents: [event] }, policyDigests),
      modeled,
    ).verdict,
  ).toBe("indeterminate");
});

it("refuses assurance and lineage from another scope without confusing an ancestor with its descendant", () => {
  const policy = approve({ ...base, incidents: [event] });
  const parent = link("independent-parent", rsa, at(50));
  for (const action of policyActions) {
    const key = action === "retire" ? ec : rsa;
    const ctx = withSession(
      request(action, 99, key),
      policy.anchor,
      "initial",
      null,
    );
    const authority = { ...ctx.authority, links: [parent] };
    for (const mode of ["execute", "model"] as const) {
      const query = { ...ctx, authority, mode };
      expect(policy.evaluate(query).verdict, action).toBe("allow");
      for (const scope of [
        { rp: "other" },
        { account: "Account-a" },
        { subject: parent.subject },
      ]) {
        expect(
          policy.evaluate({
            ...query,
            assurance: { ...query.assurance, ...scope },
          }).reason,
          action,
        ).toBe("ASSURANCE_SCOPE_MISMATCH");
        expect(
          policy.evaluate({ ...query, authority: { ...authority, ...scope } })
            .reason,
          action,
        ).toBe("LINEAGE_SCOPE_MISMATCH");
      }
      for (const scope of [{ rp: "other" }, { account: "Account-a" }]) {
        expect(
          policy.evaluate({
            ...query,
            authority: { ...authority, links: [{ ...parent, ...scope }] },
          }).reason,
          action,
        ).toBe("LINEAGE_SCOPE_MISMATCH");
      }
    }
  }
});

it("does not create new permission when an observed assurance fact is removed", () => {
  const policy = approve(base);
  for (const action of policyActions) {
    for (const ms of [9, 10, 11]) {
      const ctx = withSession(request(action, ms), policy.anchor);
      for (const mode of ["execute", "model"] as const) {
        for (const [offset, current] of [
          [1, false],
          [0, true],
          [-9, true],
          [-10, false],
        ] as const) {
          for (const uv of [true, false, null] as const) {
            for (const phishingResistant of [true, false, null] as const) {
              const assurance = {
                ...ctx.assurance,
                at: at(ms + offset),
                uv,
                phishingResistant,
              };
              const expected =
                current && uv === true && phishingResistant === true;
              const query = { ...ctx, mode, assurance };
              expect(policy.evaluate(query).verdict === "allow", action).toBe(
                expected,
              );
              for (const field of ["at", "uv", "phishingResistant"] as const)
                expect(
                  policy.evaluate({
                    ...query,
                    assurance: { ...assurance, [field]: null },
                  }).verdict,
                  action,
                ).not.toBe("allow");
            }
          }
        }
      }
    }
  }
});

it("does not lend a fresh candidate proof to an older registration authorizer", () => {
  const policy = approve({
    ...base,
    profiles: [
      {
        ...profile,
        requirements: {
          ...profile.requirements,
          "enroll-authority": { ...strict, maxAgeMs: 20 },
        },
      },
    ],
  });
  const ctx = request("register");
  for (const [age, result] of [
    [9, "allow"],
    [10, "deny"],
  ] as const) {
    const authorizer = path("authorizer", 100 - age);
    expect(
      policy.evaluate({ ...request("enroll-authority"), ...authorizer })
        .verdict,
    ).toBe("allow");
    expect(policy.evaluate({ ...ctx, authorizer }).verdict).toBe(result);
  }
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
  expect(policy.evaluate({ ...login, assurance: weak }).verdict).toBe("allow");
  for (const action of [
    "sensitive-session",
    "enroll-authority",
    "register",
    "retire",
    "recover",
    "proof",
  ] as const) {
    const ctx = withSession(request(action), policy.anchor);
    expect(policy.evaluate({ ...ctx, assurance: weak }).verdict, action).toBe(
      "deny",
    );
  }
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
        policy.evaluate({ ...ctx, mode: "model", assurance }).verdict,
      ).toBe(
        value === true ? "allow" : value === null ? "indeterminate" : "deny",
      );
      expect(policy.evaluate({ ...ctx, assurance }).verdict).toBe(
        value === true ? "allow" : "deny",
      );
    }
  }
  const external = {
    ...ctx,
    key: null,
    method: "noncredential",
  } as const;
  expect(policy.evaluate({ ...external, mode: "model" }).verdict).toBe("allow");
  expect(policy.evaluate(external).verdict).toBe("deny");
  expect(
    policy.evaluate({
      ...external,
      mode: "model",
      assurance: { ...external.assurance, independent: false },
    }).verdict,
  ).toBe("deny");
  const otherSignIn = {
    ...external,
    action: "authenticate",
    mode: "model",
    assurance: { ...external.assurance, uv: false, phishingResistant: false },
  } as const;
  expect(policy.evaluate(otherSignIn).verdict).toBe("allow");
  for (const invalid of [
    { ...otherSignIn, mode: "execute" },
    { ...otherSignIn, key: ec },
    { ...otherSignIn, action: "retire" },
    {
      ...otherSignIn,
      assurance: { ...otherSignIn.assurance, approved: false },
    },
  ] as const)
    expect(policy.evaluate(invalid).verdict).toBe("deny");
  expect(
    policy.evaluate({
      ...otherSignIn,
      assurance: { ...otherSignIn.assurance, independent: null },
    }).verdict,
  ).toBe("indeterminate");
  const incident = approve({ ...base, incidents: [event] });
  for (const key of [ec, null]) {
    expect(incident.evaluate({ ...ctx, key, mode: "model" }).verdict).not.toBe(
      "allow",
    );
  }
  expect(policy.evaluate({ ...ctx, key: null, mode: "model" }).verdict).toBe(
    "indeterminate",
  );
  expect(
    policy.evaluate({ ...ctx, assurance: { ...ctx.assurance, at: null } })
      .verdict,
  ).toBe("deny");
});
