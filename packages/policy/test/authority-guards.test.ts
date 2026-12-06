import type {
  PolicyContext,
  PolicyDocument,
  PolicyKey,
  PolicyPath,
  Restriction,
} from "@latchmap/core/policy-types";
import { expect, it } from "vitest";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { decidePolicy } from "../src/actions.ts";
import { compilePolicy } from "../src/compile.ts";

const rp = "demo";
const account = "account-1";
const at = (ms: number) => new Date(Date.UTC(2027, 0, 1) + ms).toISOString();
const cutoff = 50;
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
const fresh = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 10,
};

function policyFor(restrictions: readonly Restriction[] = []) {
  const doc: PolicyDocument = {
    kind: "policy",
    schemaVersion: "1.0",
    rp,
    sources: [-7],
    targets: [-257],
    profiles: [
      {
        id: "staff",
        requirements: {
          register: fresh,
          authenticate: fresh,
          proof: fresh,
          "enroll-authority": fresh,
          "sensitive-session": fresh,
          retire: { ...fresh, maxAgeMs: 5 },
          recover: fresh,
        },
      },
    ],
    revisions: [
      {
        id: "initial",
        effective: at(0),
        mode: "ordinary",
        register: [-257],
        authenticate: [-7, -257],
        deprecatedForRegistration: [-7],
        distrust: [],
        eligibleCohorts: ["pilot"],
        restrictions,
        retirement: "after-proof",
      },
    ],
    incidents: [],
  };
  const anchor = { rp, head: null, policyDigest: policyDigests.policy(doc) };
  const policy = compilePolicy(doc, policyDigests, anchor);
  return (ctx: PolicyContext) => decidePolicy(policy, ctx, anchor);
}

function timedRestriction(
  alg: number,
  action: "enroll-authority" | "proof" | "authenticate",
): Restriction {
  return {
    alg,
    actions: [action],
    from: null,
    until: at(cutoff),
    cohorts: ["pilot"],
    requireUV: true,
  };
}

function path(key: PolicyKey, subject: string): PolicyPath {
  const scope = { rp, account, subject };
  return {
    ...scope,
    key,
    lifecycle: "active",
    assurance: {
      ...scope,
      at: at(cutoff - 2),
      uv: true,
      phishingResistant: true,
      approved: true,
      independent: true,
    },
    authority: { ...scope, complete: true, links: [] },
  };
}

const ordinary = policyFor();
const legacy = path(source, "legacy-credential");
const candidate = path(target, "replacement-credential");
const replacement = {
  ...candidate,
  persistedAt: at(cutoff - 3),
  usable: "yes" as const,
};
const retirement = {
  consented: true,
  continuity: "confirmed" as const,
  replacement,
};
const retire: PolicyContext = {
  ...legacy,
  action: "retire",
  profile: "staff",
  cohort: "pilot",
  mode: "execute",
  at: at(cutoff),
  verifier: "simplewebauthn-14.1.0",
  use: { kind: "fresh" },
  authorizer: legacy,
  retirement,
};
const register: PolicyContext = {
  ...retire,
  ...candidate,
  action: "register",
  lifecycle: "new",
  retirement: null,
};

it("stops registration when enrollment authority expires, even if sign-in and the target remain permitted", () => {
  const decide = policyFor([timedRestriction(-7, "enroll-authority")]);
  const otherAuthorizer = path(target, "other-active-credential");
  const earlier = decide({ ...register, at: at(cutoff - 1) });
  expect(earlier.verdict).toBe("allow");
  const use = { kind: "resumed", binding: earlier.binding } as const;
  expect(decide({ ...register, at: at(cutoff - 1), use }).verdict).toBe(
    "allow",
  );
  for (const ms of [cutoff, cutoff + 1]) {
    expect(
      decide({ ...register, ...legacy, at: at(ms), action: "authenticate" })
        .verdict,
    ).toBe("allow");
    expect(decide({ ...register, at: at(ms), use })).toMatchObject({
      verdict: "deny",
      reason: "AUTHORIZER_RESTRICTION_NOT_MET",
    });
    expect(
      decide({ ...register, at: at(ms), authorizer: otherAuthorizer }).verdict,
    ).toBe("allow");
  }
});

it("rejects foreign registration authority and evidence for a different credential", () => {
  for (const authorizer of [
    { ...legacy, rp: "other-rp" },
    { ...legacy, account: "other-account" },
    candidate,
    {
      ...legacy,
      assurance: { ...legacy.assurance, subject: candidate.subject },
    },
    {
      ...legacy,
      authority: { ...legacy.authority, subject: candidate.subject },
    },
  ]) {
    expect(ordinary({ ...register, authorizer }).verdict).toBe("deny");
  }
});

it("does not use target evidence when enrollment authority or its proof is missing", () => {
  expect(ordinary({ ...register, authorizer: null })).toMatchObject({
    verdict: "deny",
    reason: "MISSING_AUTHORIZER",
  });
  const noProof = { ...legacy, assurance: { ...legacy.assurance, at: null } };
  expect(
    ordinary({ ...register, mode: "model", authorizer: noProof }),
  ).toMatchObject({
    verdict: "indeterminate",
    reason: "AUTHORIZER_MISSING_ASSURANCE",
  });
  expect(
    ordinary({
      ...register,
      authorizer: {
        ...legacy,
        assurance: { ...legacy.assurance, at: at(cutoff - 10) },
      },
    }),
  ).toMatchObject({
    verdict: "deny",
    reason: "AUTHORIZER_PROOF_OUTSIDE_WINDOW",
  });
});

it("rechecks the replacement for both proof and authentication at retirement time", () => {
  for (const [action, reason] of [
    ["proof", "REPLACEMENT_PROOF_RESTRICTION_NOT_MET"],
    ["authenticate", "REPLACEMENT_AUTHENTICATION_RESTRICTION_NOT_MET"],
  ] as const) {
    const decide = policyFor([timedRestriction(-257, action)]);
    expect(decide({ ...retire, at: at(cutoff - 1) }).verdict).toBe("allow");
    expect(decide(retire)).toMatchObject({ verdict: "deny", reason });
  }
});

it("requires its own current retirement authorizer even with a usable replacement", () => {
  const decide = policyFor([timedRestriction(-7, "authenticate")]);
  expect(decide({ ...retire, at: at(cutoff - 1) }).verdict).toBe("allow");
  expect(decide(retire)).toMatchObject({
    verdict: "deny",
    reason: "AUTHORIZER_RESTRICTION_NOT_MET",
  });
  expect(decide({ ...retire, authorizer: candidate }).verdict).toBe("allow");
  expect(decide({ ...retire, authorizer: null })).toMatchObject({
    verdict: "deny",
    reason: "MISSING_AUTHORIZER",
  });
});

it("applies the retirement proof window to the live authorizer", () => {
  const authorizer = path(source, "other-active-credential");
  const stale = {
    ...authorizer,
    assurance: { ...authorizer.assurance, at: at(cutoff - 5) },
  };
  expect(ordinary({ ...retire, authorizer }).verdict).toBe("allow");
  expect(
    ordinary({ ...retire, ...stale, action: "authenticate" }).verdict,
  ).toBe("allow");
  expect(ordinary({ ...retire, authorizer: stale }).verdict).toBe("deny");
});

it("does not retire without a distinct same-owner candidate and its exact evidence", () => {
  for (const invalid of [
    null,
    { ...replacement, ...legacy },
    { ...replacement, rp: "other-rp" },
    { ...replacement, account: "other-account" },
    { ...replacement, assurance: legacy.assurance },
    { ...replacement, authority: legacy.authority },
  ]) {
    expect(
      ordinary({
        ...retire,
        retirement: { ...retirement, replacement: invalid },
      }).verdict,
    ).toBe("deny");
  }
});

it("requires a known commit and a current proof strictly after it", () => {
  for (const [persistedAt, proofAt, reason] of [
    [null, at(48), "MISSING_REPLACEMENT_PERSISTENCE"],
    ["2027-02-30T00:00:00Z", at(48), "INVALID_REPLACEMENT_PERSISTENCE"],
    [at(51), at(48), "REPLACEMENT_PERSISTENCE_IN_FUTURE"],
    [at(48), at(48), "REPLACEMENT_PROOF_NOT_AFTER_PERSISTENCE"],
    [
      at(50),
      "2027-01-01T00:00:00.05Z",
      "REPLACEMENT_PROOF_NOT_AFTER_PERSISTENCE",
    ],
    [at(49), at(48), "REPLACEMENT_PROOF_NOT_AFTER_PERSISTENCE"],
    [at(39), at(40), "REPLACEMENT_PROOF_PROOF_OUTSIDE_WINDOW"],
    [at(47), null, "REPLACEMENT_PROOF_MISSING_ASSURANCE"],
    [at(47), at(51), "REPLACEMENT_PROOF_PROOF_OUTSIDE_WINDOW"],
  ] as const) {
    expect(
      ordinary({
        ...retire,
        retirement: {
          ...retirement,
          replacement: {
            ...replacement,
            persistedAt,
            assurance: { ...replacement.assurance, at: proofAt },
          },
        },
      }),
    ).toMatchObject({ verdict: "deny", reason });
  }
});

it("excludes retired, lost, pending, and unreachable replacements", () => {
  for (const changed of [
    { lifecycle: "retired" },
    { lifecycle: "lost" },
    { lifecycle: "pendingProof" },
    { usable: "no" },
  ] as const) {
    expect(
      ordinary({
        ...retire,
        retirement: {
          ...retirement,
          replacement: { ...replacement, ...changed },
        },
      }).verdict,
    ).toBe("deny");
  }
  for (const changed of [
    { lifecycle: "unknown" },
    { usable: "unknown" },
  ] as const) {
    const facts = {
      ...retirement,
      replacement: { ...replacement, ...changed },
    };
    expect(ordinary({ ...retire, retirement: facts }).verdict).toBe("deny");
    expect(
      ordinary({ ...retire, retirement: facts, mode: "model" }).verdict,
    ).toBe("indeterminate");
  }
});

it("keeps consent and continuity separate from accepted authorizer and replacement evidence", () => {
  expect(ordinary(retire).verdict).toBe("allow");
  for (const [changed, verdict] of [
    [{ consented: false }, "deny"],
    [{ continuity: "failed" }, "deny"],
    [{ continuity: "unknown" }, "indeterminate"],
  ] as const) {
    expect(
      ordinary({
        ...retire,
        mode: "model",
        retirement: { ...retirement, ...changed },
      }).verdict,
    ).toBe(verdict);
  }
});
