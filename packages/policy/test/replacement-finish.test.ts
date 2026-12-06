import type {
  PolicyDocument,
  PolicyIncident,
  PolicyPath,
} from "@latchmap/core/policy-types";
import type {
  CompletionEvent,
  CreationEvent,
  ReplacementContext,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import { expect, it } from "vitest";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { compilePolicy } from "../src/compile.ts";
import { transitionReplacement } from "../src/replacement.ts";
import {
  makeReplacementFixture,
  replacementAssurance,
  replacementAt,
  replacementEvent,
  replacementEvents,
  replacementKeys,
  replacementSubjects,
  type ReplacementFixture,
} from "./replacement-fixture.ts";

const { source, fallback, candidate } = replacementSubjects;

function initialPolicyRevision(fixture = makeReplacementFixture()) {
  const [initial] = fixture.context.policy.document.revisions;
  if (initial === undefined)
    throw new Error("Fixture has no initial policy revision.");
  return initial;
}

function apply(
  state: ReplacementState,
  context: ReplacementContext,
  payload: CompletionEvent | CreationEvent,
  ms: number,
) {
  return transitionReplacement(
    state,
    replacementEvent(state, payload, ms),
    context,
  );
}

function stored(fixture: ReplacementFixture) {
  const events = replacementEvents(fixture);
  const { context } = fixture;
  const state = [
    events.offer,
    events.consent,
    events.created,
    events.registration(3),
    events.registrationStorage(),
  ].reduce((prior, event, index) => {
    const next = apply(prior, context, event, index + 1);
    expect(next.result, event.kind).toBe("applied");
    return next.state;
  }, fixture.state);
  return { events, state, context };
}

function credential(state: ReplacementState, subject: string) {
  return state.credentials.find((row) => row.subject === subject);
}

function proved(fixture = makeReplacementFixture()) {
  const { events, state, context } = stored(fixture);
  const issued = apply(state, context, events.issueProof(), 6);
  const verified = apply(issued.state, context, events.verifyProof(7), 7);
  const committed = apply(verified.state, context, events.proofStorage(), 8);
  expect(committed.effects).toMatchObject([
    { kind: "activated", subject: candidate },
  ]);
  return { events, context, verified: verified.state, state: committed.state };
}

it("leaves a failed proof pending, and reconciles a lost response before another retry", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const issued = apply(state, context, events.issueProof(), 6);
  const verified = apply(issued.state, context, events.verifyProof(7), 7);
  const failed = apply(
    verified.state,
    context,
    events.proofStorage("failed"),
    8,
  );
  expect(failed.effects).toEqual([]);
  expect(credential(failed.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(apply(failed.state, context, events.issueProof(), 9).result).toBe(
    "declined",
  );

  const retry = apply(failed.state, context, events.issueProof("-retry"), 10);
  const checked = apply(
    retry.state,
    context,
    events.verifyProof(11, "-retry"),
    11,
  );
  const lost = apply(
    checked.state,
    context,
    events.proofStorage("unknown", "-retry"),
    12,
  );
  expect(lost).toMatchObject({
    result: "unknown",
    effects: [{ kind: "reconcile-proof" }],
  });
  expect(credential(lost.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(
    apply(lost.state, context, events.issueProof("-third"), 13).result,
  ).toBe("declined");
  const cancelled = apply(lost.state, context, events.cancel, 14);
  expect(credential(cancelled.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(
    apply(cancelled.state, context, events.issueProof("-third"), 15).result,
  ).toBe("declined");

  const confirmation = replacementEvent(
    cancelled.state,
    events.proofStorage("confirmed", "-retry"),
    16,
  );
  const activated = transitionReplacement(
    cancelled.state,
    confirmation,
    context,
  );
  expect(activated.effects).toMatchObject([
    { kind: "activated", subject: candidate },
  ]);
  expect(credential(activated.state, candidate)).toMatchObject({
    lifecycle: "active",
    usable: "yes",
    contexts: ["fixture"],
    persistedAt: replacementAt(5),
    assurance: replacementAssurance(candidate, 11),
  });
  const duplicate = transitionReplacement(
    activated.state,
    confirmation,
    context,
  );
  expect(duplicate).toMatchObject({
    result: "duplicate",
    effects: [],
    state: activated.state,
  });
});

it("does not prove a missing row or an expired, foreign, or misbound assertion", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const missing = {
    ...state,
    credentials: state.credentials.filter((row) => row.subject !== candidate),
  };
  expect(apply(missing, context, events.issueProof(), 6).effects).toEqual([]);
  const differentOwner = {
    ...state,
    credentials: state.credentials.map((row) =>
      row.subject === candidate && row.enrollment
        ? {
            ...row,
            enrollment: { ...row.enrollment, op: "different-operation" },
          }
        : row,
    ),
  };
  expect(
    apply(differentOwner, context, events.issueProof(), 6).effects,
  ).toEqual([]);

  const issued = apply(
    state,
    context,
    { ...events.issueProof(), expiresAt: replacementAt(9) },
    6,
  );
  const proof = events.verifyProof(7);
  const invalid = [
    { ...proof, op: "different-operation" },
    { ...proof, challenge: "different-challenge" },
    { ...proof, key: replacementKeys.source },
    {
      ...proof,
      device: {
        ...proof.device,
        scope: { ...proof.device.scope, browserBuild: "2" },
      },
    },
    { ...proof, assurance: replacementAssurance(fallback, 7) },
    { ...proof, assurance: { ...proof.assurance, account: "foreign-account" } },
    { ...proof, assurance: replacementAssurance(candidate, 5) },
    { ...proof, assurance: replacementAssurance(candidate, 8) },
  ];
  for (const payload of invalid) {
    const result = apply(issued.state, context, payload, 7);
    expect(result).toMatchObject({ result: "declined", effects: [] });
  }
  expect(
    apply(issued.state, context, events.verifyProof(9), 9).effects,
  ).toEqual([]);
  const foreign = {
    ...replacementEvent(issued.state, proof, 7),
    rp: "foreign-rp",
  };
  expect(transitionReplacement(issued.state, foreign, context).effects).toEqual(
    [],
  );
  expect(apply(issued.state, context, proof, 7).effects).toMatchObject([
    { kind: "request-proof-storage", subject: candidate },
  ]);
});

it("resumes a cancelled pending row without accepting its old challenge", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const issued = apply(state, context, events.issueProof(), 6);
  const cancelled = apply(issued.state, context, events.cancel, 7);
  expect(cancelled.result).toBe("applied");
  expect(credential(cancelled.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(
    apply(cancelled.state, context, events.verifyProof(8), 8).effects,
  ).toEqual([]);
  const retry = apply(cancelled.state, context, events.issueProof("-retry"), 9);
  expect(retry.effects).toMatchObject([
    { kind: "request-proof", subject: candidate },
  ]);
  const checked = apply(
    retry.state,
    context,
    events.verifyProof(10, "-retry"),
    10,
  );
  expect(
    apply(
      checked.state,
      context,
      events.proofStorage("confirmed", "-retry"),
      11,
    ).effects,
  ).toMatchObject([{ kind: "activated", subject: candidate }]);
});

it("rejects verification and storage after the policy epoch changes", () => {
  const initial = initialPolicyRevision();
  const fixture = makeReplacementFixture({
    policyRevision: { ...initial, id: "next", effective: replacementAt(8) },
  });
  const { events, context, state } = stored(fixture);
  const issued = apply(state, context, events.issueProof(), 6);
  expect(
    apply(issued.state, context, events.verifyProof(8), 8).effects,
  ).toEqual([]);
  const verified = apply(issued.state, context, events.verifyProof(7), 7);
  expect(verified.effects).toMatchObject([{ kind: "request-proof-storage" }]);
  const stale = apply(verified.state, context, events.proofStorage(), 8);
  expect(stale.effects).toEqual([]);
  expect(credential(stale.state, candidate)).toMatchObject({
    lifecycle: "pendingProof",
  });
});

it("rechecks live authority and preserves device loss during proof storage", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const issued = apply(state, context, events.issueProof(), 6);
  const verified = apply(issued.state, context, events.verifyProof(7), 7);
  const lostAuthority = {
    kind: "record-loss",
    subject: fallback,
    usable: "no",
  } as const;
  const beforeVerification = apply(issued.state, context, lostAuthority, 7);
  expect(
    apply(beforeVerification.state, context, events.verifyProof(8), 8).effects,
  ).toEqual([]);
  const beforeStorage = apply(verified.state, context, lostAuthority, 8);
  const blocked = apply(beforeStorage.state, context, events.proofStorage(), 9);
  expect(blocked.effects).toEqual([]);
  expect(credential(blocked.state, candidate)).toMatchObject({
    lifecycle: "pendingProof",
  });

  for (const usable of ["unknown", "no"] as const) {
    const lostTarget = apply(
      verified.state,
      context,
      { kind: "record-loss", subject: candidate, usable },
      8,
    );
    expect(credential(lostTarget.state, candidate)).toMatchObject({
      lifecycle: "pendingProof",
      usable,
    });
    const committed = apply(
      lostTarget.state,
      context,
      events.proofStorage(),
      9,
    );
    expect(credential(committed.state, candidate)).toMatchObject({
      lifecycle: "active",
      usable,
    });
    expect(
      apply(committed.state, context, events.retire(), 10).effects,
    ).toEqual([]);
  }
});

it("retires the exact source only after proof, separate consent, and known storage", () => {
  const { events, context, verified, state } = proved();
  expect(apply(verified, context, events.retire(), 8).effects).toEqual([]);
  const retire = events.retire();
  for (const payload of [
    { ...retire, consented: false },
    { ...retire, op: "different-operation" },
    { ...retire, source: fallback },
    { ...retire, authorizer: source },
    { ...retire, authorizer: candidate },
    events.retire("failed"),
  ]) {
    const result = apply(state, context, payload, 9);
    expect(result.effects).toEqual([]);
    expect(credential(result.state, source)).toMatchObject({
      lifecycle: "active",
    });
  }
  const remote = {
    ...state,
    requiredContexts: [...state.requiredContexts, "remote"],
  };
  expect(apply(remote, context, retire, 9).effects).toEqual([]);
  const unknown = apply(state, context, events.retire("unknown"), 9);
  expect(unknown).toMatchObject({
    result: "unknown",
    effects: [{ kind: "reconcile-retirement" }],
  });
  expect(credential(unknown.state, source)).toMatchObject({
    lifecycle: "active",
  });
  const otherTransaction = { ...retire, transaction: "different-retirement" };
  expect(apply(unknown.state, context, otherTransaction, 10).effects).toEqual(
    [],
  );
  const reconciled = apply(unknown.state, context, retire, 10);
  expect(credential(reconciled.state, source)).toMatchObject({
    lifecycle: "retired",
  });
  const retired = apply(state, context, retire, 9);
  expect(retired.effects).toMatchObject([{ kind: "retired", subject: source }]);
  expect(credential(retired.state, source)).toMatchObject({
    lifecycle: "retired",
  });
  expect(credential(retired.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(credential(retired.state, fallback)).toEqual(
    credential(state, fallback),
  );
});

it("does not retire after the live policy disables routine retirement", () => {
  const initial = initialPolicyRevision();
  const fixture = makeReplacementFixture({
    policyRevision: {
      ...initial,
      id: "disabled",
      effective: replacementAt(10),
      retirement: "disabled",
    },
  });
  const { events, context, state } = proved(fixture);
  expect(apply(state, context, events.retire(), 9).effects).toMatchObject([
    { kind: "retired" },
  ]);
  const atCutoff = apply(state, context, events.retire(), 10);
  expect(atCutoff.effects).toEqual([]);
  expect(credential(atCutoff.state, source)).toMatchObject({
    lifecycle: "active",
  });
});

it("keeps an unresolved retirement scoped to its original policy epoch", () => {
  const initial = initialPolicyRevision();
  const { events, context, state } = proved(
    makeReplacementFixture({
      policyRevision: {
        ...initial,
        id: "new-epoch",
        effective: replacementAt(10),
      },
    }),
  );
  const unknown = apply(state, context, events.retire("unknown"), 9);
  expect(unknown.result).toBe("unknown");
  const stale = apply(unknown.state, context, events.retire(), 10);
  expect(stale.effects).toEqual([]);
  expect(credential(stale.state, source)).toMatchObject({
    lifecycle: "active",
  });
  const rollback = apply(stale.state, context, events.retire("failed"), 11);
  const fresh = { ...events.retire(), transaction: "retire-after-rollback" };
  expect(apply(rollback.state, context, fresh, 12).effects).toMatchObject([
    { kind: "retired" },
  ]);
});

function emergencyFixture(): ReplacementFixture {
  const fixture = makeReplacementFixture();
  const incident: PolicyIncident = {
    id: "refuse-legacy",
    effective: replacementAt(20),
    suspectedSince: replacementAt(0),
    selector: { kind: "algorithm", alg: -7 },
    priorDigest: null,
    rationale: "Synthetic emergency.",
  };
  const prior = fixture.context.policy.document;
  const document: PolicyDocument = {
    ...prior,
    incidents: [incident],
    revisions: [
      ...prior.revisions,
      {
        ...initialPolicyRevision(fixture),
        id: "incident-freeze",
        effective: incident.effective,
        mode: "freeze",
        register: [],
        authenticate: [-257],
        distrust: [-7],
      },
    ],
  };
  const anchor = {
    rp: document.rp,
    head: policyDigests.incident(document.rp, incident),
    policyDigest: policyDigests.policy(document),
  };
  const context = {
    ...fixture.context,
    policy: compilePolicy(document, policyDigests, anchor),
    currentAnchor: anchor,
  };
  return { ...fixture, context };
}

it("permits a newly bound proof backed by independent authority during an enrollment freeze", () => {
  const { events, context, state } = stored(emergencyFixture());
  const issued = apply(state, context, events.issueProof(), 6);
  expect(
    apply(issued.state, context, events.verifyProof(20), 20).effects,
  ).toEqual([]);
  const fresh = apply(
    issued.state,
    context,
    events.issueProof("-emergency"),
    21,
  );
  const checked = apply(
    fresh.state,
    context,
    events.verifyProof(22, "-emergency"),
    22,
  );
  const activated = apply(
    checked.state,
    context,
    events.proofStorage("confirmed", "-emergency"),
    23,
  );
  expect(activated.effects).toMatchObject([
    { kind: "activated", subject: candidate },
  ]);
});

it("reviews independent recovery without accepting suspect lineage or granting access", () => {
  const fixture = emergencyFixture();
  const { context } = fixture;
  const review = (
    state: ReplacementState,
    path: PolicyPath,
    method: "credential" | "noncredential" = "credential",
  ) => {
    const result = apply(
      state,
      context,
      { kind: "review-recovery", method, path },
      20,
    );
    expect(result.state.credentials).toEqual(state.credentials);
    expect(result.state.attempts).toEqual(state.attempts);
    return result;
  };
  expect(review(fixture.state, fixture.source).effects).toMatchObject([
    { kind: "recovery-reviewed", eligibility: "no" },
  ]);
  expect(review(fixture.state, fixture.fallback).effects).toMatchObject([
    { kind: "recovery-reviewed", eligibility: "yes" },
  ]);
  const suspect = {
    ...fixture.fallback,
    authority: {
      ...fixture.fallback.authority,
      links: [{ ...fixture.source, at: replacementAt(10) }],
    },
  };
  const tainted = { ...fixture.state, credentials: [fixture.source, suspect] };
  expect(review(tainted, fixture.fallback).effects).toMatchObject([
    { eligibility: "no" },
  ]);
  expect(
    review(fixture.state, { ...fixture.fallback, account: "foreign-account" })
      .effects,
  ).toEqual([]);

  const model = { ...fixture.state, mode: "model" } as const;
  const identity = {
    rp: model.rp,
    account: model.account,
    subject: "support-review",
  };
  const external: PolicyPath = {
    ...identity,
    key: null,
    lifecycle: "active",
    assurance: replacementAssurance(identity.subject, 20),
    authority: { ...identity, complete: true, links: [] },
  };
  expect(review(model, external, "noncredential").effects).toMatchObject([
    { eligibility: "yes", basis: "model" },
  ]);
  expect(
    review(fixture.state, external, "noncredential").effects,
  ).toMatchObject([{ eligibility: "no" }]);
  const unknown = review(
    model,
    { ...external, assurance: { ...external.assurance, independent: null } },
    "noncredential",
  );
  expect(unknown).toMatchObject({
    result: "unknown",
    effects: [{ eligibility: "unknown" }],
  });
  expect(review(model, external).effects).toMatchObject([
    { eligibility: "unknown" },
  ]);
});
