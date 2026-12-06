import type {
  PolicyDocument,
  PolicyIncident,
  PolicyPath,
} from "@latchmap/core/policy-types";
import type {
  CompletionEvent,
  CreationEvent,
  CredentialRecoveryPath,
  ReplacementContext,
  ReplacementCredential,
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
    events.authorizationRegistration,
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

function preparedProof(fixture = makeReplacementFixture()) {
  const { events, state, context } = stored(fixture);
  const issued = apply(state, context, events.issueProof(), 7);
  const verified = apply(issued.state, context, events.verifyProof(8), 8);
  return {
    events,
    state,
    context,
    issued: issued.state,
    verified: verified.state,
  };
}

function proved(fixture = makeReplacementFixture()) {
  const { events, context, verified } = preparedProof(fixture);
  const authorized = apply(verified, context, events.authorizeProof(), 9);
  const committed = apply(
    authorized.state,
    context,
    events.proofStorage("confirmed", "", 9),
    10,
  );
  expect(committed.effects).toMatchObject([
    { kind: "activated", subject: candidate, committedAt: replacementAt(9) },
  ]);
  return { events, context, verified, state: committed.state };
}

it("leaves a failed proof pending, and reconciles a lost response before another retry", () => {
  const { events, state, context, verified } = preparedProof();
  expect(
    apply(verified, context, events.proofStorage("confirmed", "", 8), 9),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_TRANSACTION_MISMATCH",
    effects: [],
  });
  expect(
    apply(verified, context, events.authorizeProof("-wrong"), 9),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_TRANSACTION_MISMATCH",
    effects: [],
  });
  const authorized = apply(verified, context, events.authorizeProof(), 9);
  expect(authorized.effects).toMatchObject([
    {
      kind: "write-proof",
      subject: candidate,
      transaction: events.authorizeProof().transaction,
      grant: { decidedAt: replacementAt(9), binding: { subject: candidate } },
    },
  ]);
  expect(credential(authorized.state, candidate)).toEqual(
    credential(state, candidate),
  );
  const failed = apply(
    authorized.state,
    context,
    events.proofStorage("failed"),
    10,
  );
  expect(failed.effects).toEqual([]);
  expect(credential(failed.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(apply(failed.state, context, events.issueProof(), 11).result).toBe(
    "declined",
  );

  const retry = apply(failed.state, context, events.issueProof("-retry"), 11);
  const checked = apply(
    retry.state,
    context,
    events.verifyProof(12, "-retry"),
    12,
  );
  const writing = apply(
    checked.state,
    context,
    events.authorizeProof("-retry"),
    13,
  );
  const lost = apply(
    writing.state,
    context,
    events.proofStorage("unknown", "-retry"),
    14,
  );
  expect(lost).toMatchObject({
    result: "unknown",
    effects: [
      {
        kind: "reconcile-proof",
        transaction: events.authorizeProof("-retry").transaction,
      },
    ],
  });
  expect(credential(lost.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(
    apply(lost.state, context, events.proofStorage("unknown", "-retry"), 15),
  ).toMatchObject({ result: "unknown", effects: [] });
  for (const receipt of [
    events.proofStorage("confirmed", "-different", 13),
    events.proofStorage("confirmed", "-retry", 14),
  ]) {
    expect(apply(lost.state, context, receipt, 15)).toMatchObject({
      result: "declined",
      reason: "PROOF_TRANSACTION_MISMATCH",
      effects: [],
    });
  }
  expect(apply(lost.state, context, events.cancel, 15).result).toBe("declined");
  expect(
    apply(lost.state, context, events.issueProof("-third"), 15).result,
  ).toBe("declined");

  const confirmation = replacementEvent(
    lost.state,
    events.proofStorage("confirmed", "-retry", 13),
    16,
  );
  const activated = transitionReplacement(lost.state, confirmation, context);
  expect(activated.effects).toMatchObject([
    { kind: "activated", subject: candidate, committedAt: replacementAt(13) },
  ]);
  expect(credential(activated.state, candidate)).toMatchObject({
    lifecycle: "active",
    usable: "yes",
    contexts: ["fixture"],
    persistedAt: replacementAt(5),
    assurance: replacementAssurance(candidate, 12),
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

it("rejects a proof with a different enrollment, lineage, key, or assertion scope", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const missing = {
    ...state,
    credentials: state.credentials.filter((row) => row.subject !== candidate),
  };
  expect(apply(missing, context, events.issueProof(), 7).reason).toBe(
    "PERSISTED_PENDING_TARGET_REQUIRED",
  );
  const row = credential(state, candidate);
  if (!row?.enrollment) throw new Error("Fixture has no enrolled row.");
  for (const replacement of [
    { ...row, enrollment: { ...row.enrollment, op: "different-operation" } },
    { ...row, enrollment: { ...row.enrollment, transaction: "other-write" } },
    { ...row, keyIdentity: "different-key" },
    { ...row, authority: { ...row.authority, links: [] } },
    { ...row, authority: { ...row.authority, complete: false } },
  ]) {
    const altered = replaceCredential(state, replacement);
    expect(apply(altered, context, events.issueProof(), 7)).toMatchObject({
      result: "declined",
      reason: "PERSISTED_PENDING_TARGET_REQUIRED",
      effects: [],
    });
  }
  const issued = apply(
    state,
    context,
    { ...events.issueProof(), expiresAt: replacementAt(10) },
    7,
  );
  const proof = events.verifyProof(8);
  const invalid = [
    { ...proof, op: "different-operation" },
    { ...proof, challenge: "different-challenge" },
    { ...proof, key: replacementKeys.source },
    { ...proof, keyIdentity: "same-parameters-different-key" },
    {
      ...proof,
      device: {
        ...proof.device,
        scope: { ...proof.device.scope, browserBuild: "2" },
      },
    },
    { ...proof, assurance: replacementAssurance(fallback, 8) },
    { ...proof, assurance: { ...proof.assurance, account: "foreign-account" } },
    { ...proof, assurance: replacementAssurance(candidate, 5) },
    { ...proof, assurance: replacementAssurance(candidate, 9) },
  ];
  for (const payload of invalid) {
    const result = apply(issued.state, context, payload, 8);
    expect(result).toMatchObject({ result: "declined", effects: [] });
  }
  expect(
    apply(issued.state, context, events.verifyProof(10), 10).effects,
  ).toEqual([]);
  const foreign = {
    ...replacementEvent(issued.state, proof, 8),
    rp: "foreign-rp",
  };
  expect(transitionReplacement(issued.state, foreign, context).effects).toEqual(
    [],
  );
  const verified = apply(issued.state, context, proof, 8);
  expect(verified.effects).toMatchObject([
    {
      kind: "request-proof-storage",
      subject: candidate,
      transaction: proof.transaction,
    },
  ]);
  expect(
    apply(verified.state, context, events.authorizeProof(), 10),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_NOT_FRESH_AFTER_PERSISTENCE",
    effects: [],
  });
  const rewrittenIdentity = "different-key";
  const rewritten = replaceCredential(
    {
      ...verified.state,
      attempts: verified.state.attempts.map((attempt) =>
        attempt.enrollment
          ? {
              ...attempt,
              enrollment: {
                ...attempt.enrollment,
                keyIdentity: rewrittenIdentity,
              },
            }
          : attempt,
      ),
    },
    {
      ...row,
      keyIdentity: rewrittenIdentity,
    },
  );
  expect(apply(rewritten, context, events.authorizeProof(), 9)).toMatchObject({
    result: "declined",
    reason: "PROOF_SCOPE_MISMATCH",
    effects: [],
  });
});

function replaceCredential(
  state: ReplacementState,
  replacement: ReplacementCredential,
): ReplacementState {
  const index = state.credentials.findIndex(
    (row) => row.subject === replacement.subject,
  );
  return {
    ...state,
    credentials:
      index === -1
        ? [...state.credentials, replacement]
        : state.credentials.with(index, replacement),
  };
}

it("uses the offered UV option at issue and the new assertion at verification", () => {
  const { events, state, context } = stored(makeReplacementFixture());
  const row = credential(state, candidate);
  if (!row?.device) throw new Error("Fixture has no stored device.");
  const device = {
    ...row.device,
    scope: { ...row.device.scope, uv: "not-required" },
  } as const;
  const noUv = replaceCredential(
    {
      ...state,
      attempts: state.attempts.map((attempt) => ({
        ...attempt,
        candidate: { ...attempt.candidate, device },
      })),
    },
    { ...row, device },
  );
  expect(apply(noUv, context, events.issueProof(), 7)).toMatchObject({
    result: "declined",
    reason: "PROOF_OPTIONS_REQUIRE_UV",
    effects: [],
  });
  const noPriorAssertion = replaceCredential(state, {
    ...row,
    assurance: {
      ...row.assurance,
      at: null,
      uv: null,
      phishingResistant: null,
    },
  });
  const issued = apply(noPriorAssertion, context, events.issueProof(), 7);
  expect(issued.effects).toMatchObject([{ kind: "request-proof" }]);
  const proof = events.verifyProof(8);
  expect(
    apply(
      issued.state,
      context,
      { ...proof, assurance: { ...proof.assurance, uv: false } },
      8,
    ),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_UV_REQUIRED",
    effects: [],
  });
});

it("enforces the bound proof UV option when the policy permits non-UV assertions", () => {
  const fixture = makeReplacementFixture({ requireUV: false });
  const required = stored(fixture);
  const issued = apply(
    required.state,
    required.context,
    required.events.issueProof(),
    7,
  );
  expect(issued.effects).toMatchObject([{ kind: "request-proof" }]);
  const response = required.events.verifyProof(8);
  for (const uv of [false, null]) {
    const unverified = apply(
      issued.state,
      required.context,
      { ...response, assurance: { ...response.assurance, uv } },
      8,
    );
    expect(unverified).toMatchObject({
      result: "declined",
      reason: "PROOF_UV_REQUIRED",
      effects: [],
      state: issued.state,
    });
  }
  expect(
    apply(issued.state, required.context, required.events.authorizeProof(), 9)
      .effects,
  ).toEqual([]);

  const device = fixture.candidate.device;
  const optional = stored({
    ...fixture,
    candidate: {
      ...fixture.candidate,
      device: { ...device, scope: { ...device.scope, uv: "not-required" } },
    },
  });
  const next = apply(
    optional.state,
    optional.context,
    optional.events.issueProof(),
    7,
  );
  const withoutUV = optional.events.verifyProof(8);
  expect(
    apply(
      next.state,
      optional.context,
      { ...withoutUV, assurance: { ...withoutUV.assurance, uv: false } },
      8,
    ).effects,
  ).toMatchObject([{ kind: "request-proof-storage" }]);
});

it("resumes a cancelled pending row without accepting its old challenge", () => {
  const { events, state, context, verified } = preparedProof();
  const cancelled = apply(verified, context, events.cancel, 9);
  expect(cancelled.result).toBe("applied");
  expect(credential(cancelled.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(
    apply(cancelled.state, context, events.verifyProof(10), 10).effects,
  ).toEqual([]);
  expect(
    apply(cancelled.state, context, events.authorizeProof(), 10).effects,
  ).toEqual([]);
  const retry = apply(
    cancelled.state,
    context,
    events.issueProof("-retry"),
    10,
  );
  expect(retry.effects).toMatchObject([
    { kind: "request-proof", subject: candidate },
  ]);
  const checked = apply(
    retry.state,
    context,
    events.verifyProof(11, "-retry"),
    11,
  );
  const authorized = apply(
    checked.state,
    context,
    events.authorizeProof("-retry"),
    12,
  );
  expect(
    apply(
      authorized.state,
      context,
      events.proofStorage("confirmed", "-retry", 12),
      13,
    ).effects,
  ).toMatchObject([{ kind: "activated", subject: candidate }]);
});

it("rejects a prepared proof without a write grant after the policy epoch changes", () => {
  const initial = initialPolicyRevision();
  const fixture = makeReplacementFixture({
    policyRevision: { ...initial, id: "next", effective: replacementAt(9) },
  });
  const { events, context, issued, verified } = preparedProof(fixture);
  expect(apply(issued, context, events.verifyProof(9), 9)).toMatchObject({
    result: "declined",
    reason: "STALE_BINDING",
    effects: [],
  });
  const stale = apply(verified, context, events.authorizeProof(), 9);
  expect(stale).toMatchObject({
    result: "declined",
    reason: "STALE_BINDING",
    effects: [],
  });
  const noGrant = apply(
    stale.state,
    context,
    events.proofStorage("confirmed", "", 9),
    10,
  );
  expect(noGrant).toMatchObject({
    result: "declined",
    reason: "PROOF_TRANSACTION_MISMATCH",
    effects: [],
  });
  expect(credential(noGrant.state, candidate)?.lifecycle).toBe("pendingProof");
});

it("records a delayed proof receipt after expiry and policy change without granting current access", () => {
  const initial = initialPolicyRevision();
  const { events, context, verified } = preparedProof(
    makeReplacementFixture({
      policyRevision: { ...initial, id: "next", effective: replacementAt(10) },
    }),
  );
  const authorized = apply(verified, context, events.authorizeProof(), 9);
  const current = { ...context, verifier: null };
  const committed = apply(
    authorized.state,
    current,
    events.proofStorage("confirmed", "", 9),
    2_001,
  );
  expect(committed.effects).toMatchObject([
    { kind: "activated", subject: candidate, committedAt: replacementAt(9) },
  ]);
  const active = credential(committed.state, candidate);
  expect(active).toMatchObject({
    lifecycle: "active",
    assurance: replacementAssurance(candidate, 8),
  });
  if (!active) throw new Error("Fixture has no committed row.");
  expect(
    apply(
      committed.state,
      current,
      { kind: "review-recovery", method: "credential", path: active },
      2_002,
    ),
  ).toMatchObject({
    reason: "UNTESTED_VERIFIER_PATH",
    effects: [{ kind: "recovery-reviewed", eligibility: "no" }],
  });
});

it.each([
  ["active", "proved", "PROOF_ALREADY_RECORDED"],
  ["revoked", "closed", "PROOF_STORED_TARGET_INACTIVE"],
] as const)(
  "settles a matching proof receipt without rewriting the %s row",
  (lifecycle, stage, reason) => {
    const { events, context, verified } = preparedProof();
    const authorized = apply(verified, context, events.authorizeProof(), 9);
    const uncertain = apply(
      authorized.state,
      context,
      events.proofStorage("unknown"),
      10,
    );
    const row = credential(uncertain.state, candidate);
    if (!row) throw new Error("Fixture has no stored target.");
    const reread: ReplacementCredential = {
      ...row,
      lifecycle,
      assurance: replacementAssurance(candidate, 11),
      usable: "no",
      lossAt: replacementAt(12),
    };
    const current = replaceCredential(
      { ...uncertain.state, asOf: replacementAt(12) },
      reread,
    );
    const matched = apply(
      current,
      context,
      events.proofStorage("confirmed", "", 9),
      13,
    );
    expect(matched).toMatchObject({
      result: "applied",
      reason,
      effects: [],
      state: { attempts: [{ stage: { kind: stage } }] },
    });
    expect(credential(matched.state, candidate)).toEqual(reread);
    expect(apply(matched.state, context, events.retire(), 14).effects).toEqual(
      [],
    );
  },
);

it.each(["lifecycle", "persistence date", "row", "enrollment"] as const)(
  "preserves a confirmed proof when the current %s cannot settle it",
  (missing) => {
    const { events, context, verified } = preparedProof();
    const authorized = apply(verified, context, events.authorizeProof(), 9);
    const pending = credential(authorized.state, candidate);
    if (!pending?.enrollment) throw new Error("Fixture has no stored target.");
    const partial: ReplacementCredential | undefined =
      missing === "row"
        ? undefined
        : missing === "enrollment"
          ? {
              ...pending,
              lifecycle: "active",
              enrollment: {
                ...pending.enrollment,
                transaction: "other-registration",
              },
            }
          : {
              ...pending,
              lifecycle: "unknown",
              usable: "unknown",
              persistedAt:
                missing === "persistence date" ? null : pending.persistedAt,
            };
    const reread = partial
      ? replaceCredential(authorized.state, partial)
      : {
          ...authorized.state,
          credentials: authorized.state.credentials.filter(
            (row) => row.subject !== candidate,
          ),
        };
    const receipt = events.proofStorage("confirmed", "", 9);
    const confirmed = apply(reread, context, receipt, 10);
    expect(confirmed).toMatchObject({
      result: "unknown",
      reason: "PROOF_COMMITTED_STATE_UNCONFIRMED",
      effects: [
        {
          kind: "reconcile-proof",
          subject: candidate,
          transaction: receipt.transaction,
        },
      ],
      state: {
        attempts: [
          {
            stage: {
              kind: "proof-committed",
              grant: { decidedAt: replacementAt(9) },
            },
          },
        ],
      },
    });
    expect(credential(confirmed.state, candidate)).toEqual(partial);
    for (const operation of [
      events.proofStorage("failed"),
      events.proofStorage("unknown"),
      events.cancel,
      events.retire(),
    ]) {
      expect(apply(confirmed.state, context, operation, 11)).toMatchObject({
        result: "declined",
        effects: [],
        state: confirmed.state,
      });
    }
    const lost = apply(
      confirmed.state,
      context,
      {
        kind: "record-loss",
        op: events.offer.op,
        subject: candidate,
        usable: "no",
      },
      11,
    );
    expect(lost).toMatchObject({
      result: "applied",
      effects: [
        { kind: "loss-recorded", op: events.offer.op, subject: candidate },
      ],
      state: {
        attempts: [{ deviceLoss: { at: replacementAt(11), usable: "no" } }],
      },
    });
    const stillPending = apply(
      replaceCredential(lost.state, pending),
      context,
      receipt,
      12,
    );
    expect(stillPending).toMatchObject({
      result: "unknown",
      reason: "PROOF_COMMITTED_STATE_UNCONFIRMED",
      effects: [],
    });
    expect(credential(stillPending.state, candidate)).toEqual(pending);
    const active: ReplacementCredential = {
      ...pending,
      lifecycle: "active",
      assurance: replacementAssurance(candidate, 8),
      usable: "yes",
      contexts: ["fixture"],
    };
    const settled = apply(
      replaceCredential(stillPending.state, active),
      context,
      receipt,
      13,
    );
    expect(settled).toMatchObject({
      result: "applied",
      reason: "PROOF_ALREADY_RECORDED",
      effects: [],
      state: { attempts: [{ stage: { kind: "proved" } }] },
    });
    expect(credential(settled.state, candidate)).toEqual({
      ...active,
      usable: "no",
      lossAt: replacementAt(11),
    });
    const olderRead = replaceCredential(settled.state, active);
    expect(apply(olderRead, context, events.retire(), 14)).toMatchObject({
      result: "declined",
      effects: [],
      state: olderRead,
    });
  },
);

it("rechecks live authority at authorization and preserves device loss at receipt", () => {
  const { events, context, issued, verified } = preparedProof();
  const lostAuthority = {
    kind: "record-loss",
    subject: fallback,
    usable: "no",
  } as const;
  const beforeVerification = apply(issued, context, lostAuthority, 8);
  expect(
    apply(beforeVerification.state, context, events.verifyProof(9), 9),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_AUTHORIZER_UNAVAILABLE",
  });
  const beforeStorage = apply(verified, context, lostAuthority, 9);
  const blocked = apply(
    beforeStorage.state,
    context,
    events.authorizeProof(),
    10,
  );
  expect(blocked).toMatchObject({
    result: "declined",
    reason: "PROOF_AUTHORIZER_UNAVAILABLE",
    effects: [],
  });

  const authorized = apply(verified, context, events.authorizeProof(), 9);
  const afterGrant = apply(authorized.state, context, lostAuthority, 10);
  const formerAuthority = credential(authorized.state, fallback);
  if (!formerAuthority) throw new Error("Fixture has no authorizer.");
  for (const usable of ["unknown", "no"] as const) {
    const lostTarget = apply(
      afterGrant.state,
      context,
      { kind: "record-loss", op: events.offer.op, subject: candidate, usable },
      11,
    );
    const committed = apply(
      lostTarget.state,
      context,
      events.proofStorage("confirmed", "", 9),
      12,
    );
    expect(committed.effects).toMatchObject([{ kind: "activated" }]);
    expect(credential(committed.state, candidate)).toMatchObject({
      lifecycle: "active",
      usable,
      lossAt: replacementAt(11),
    });
    const restoredAuthority = replaceCredential(
      committed.state,
      formerAuthority,
    );
    expect(
      apply(restoredAuthority, context, events.retire(), 13),
    ).toMatchObject({
      result: "declined",
      effects: [],
    });
  }
});

it("records loss for the exact precommit device without making storage or reachability claims", () => {
  const fixture = makeReplacementFixture();
  const { context } = fixture;
  const events = replacementEvents(fixture);
  const offered = apply(fixture.state, context, events.offer, 1);
  const loss = {
    kind: "record-loss",
    op: events.offer.op,
    subject: candidate,
    usable: "no",
  } as const;
  expect(apply(offered.state, context, loss, 2)).toMatchObject({
    result: "declined",
    reason: "LOSS_DEVICE_NOT_RECORDED",
    effects: [],
  });
  const consented = apply(offered.state, context, events.consent, 2);
  const created = apply(consented.state, context, events.created, 3);
  for (const payload of [
    { ...loss, op: "different-operation" },
    { ...loss, subject: "different-device" },
    { kind: "record-loss", subject: candidate, usable: "no" } as const,
  ]) {
    expect(apply(created.state, context, payload, 4)).toMatchObject({
      result: "declined",
      effects: [],
    });
  }
  const lost = apply(created.state, context, loss, 4);
  expect(lost.effects).toMatchObject([
    { kind: "loss-recorded", subject: candidate, op: events.offer.op },
  ]);
  expect(credential(lost.state, candidate)).toBeUndefined();
  const checked = apply(lost.state, context, events.registration(3), 5);
  const authorized = apply(
    checked.state,
    context,
    events.authorizationRegistration,
    6,
  );
  const stopped = apply(authorized.state, context, events.supersede, 7);
  expect(apply(stopped.state, context, events.issueProof(), 8).result).toBe(
    "declined",
  );
  const committed = apply(
    stopped.state,
    context,
    events.registrationStorage("confirmed", "unowned", 6),
    8,
  );
  expect(committed.effects).toMatchObject([
    {
      kind: "stored-pending",
      subject: candidate,
      committedAt: replacementAt(6),
    },
  ]);
  expect(credential(committed.state, candidate)).toMatchObject({
    lifecycle: "pendingProof",
    persistedAt: replacementAt(6),
    lossAt: replacementAt(4),
    contexts: null,
    usable: "no",
  });
  expect(
    apply(committed.state, context, { ...loss, op: "different-operation" }, 9)
      .reason,
  ).toBe("LOSS_OPERATION_MISMATCH");
  expect(
    apply(committed.state, context, events.issueProof(), 9).effects,
  ).toMatchObject([{ kind: "request-proof", subject: candidate }]);
});

it("attributes loss of an earlier device copy without marking the newer enrollment lost", () => {
  const fixture = makeReplacementFixture();
  const { context } = fixture;
  const earlier = replacementEvents(fixture, "earlier");
  const retry = replacementEvents(fixture, "retry");
  const state = [
    earlier.offer,
    earlier.consent,
    earlier.created,
    earlier.cancel,
    retry.offer,
    retry.consent,
    retry.created,
    retry.registration(8),
    retry.authorizationRegistration,
    retry.registrationStorage("confirmed", "unowned", 9),
  ].reduce(
    (before, event, index) => apply(before, context, event, index + 1).state,
    fixture.state,
  );
  const enrolled = credential(state, candidate);
  expect(enrolled).toMatchObject({
    enrollment: { op: retry.offer.op },
    persistedAt: replacementAt(9),
    usable: "unknown",
  });
  const oldCopyLost = apply(
    state,
    context,
    {
      kind: "record-loss",
      op: earlier.offer.op,
      subject: candidate,
      usable: "no",
    },
    11,
  );
  expect(oldCopyLost).toMatchObject({
    result: "applied",
    effects: [
      { kind: "loss-recorded", subject: candidate, op: earlier.offer.op },
    ],
    state: {
      attempts: [
        {
          id: earlier.offer.op,
          deviceLoss: { at: replacementAt(11), usable: "no" },
        },
        { id: retry.offer.op, stage: { kind: "pending-proof" } },
      ],
    },
  });
  expect(credential(oldCopyLost.state, candidate)).toEqual(enrolled);
});

it("retires the exact source only after proof, separate consent, and known storage", () => {
  const { events, context, verified, state } = proved();
  expect(apply(verified, context, events.retire(), 9).reason).toBe(
    "RETIREMENT_NOT_READY",
  );
  const retire = events.retire();
  for (const payload of [
    { ...retire, consented: false },
    { ...retire, op: "different-operation" },
    { ...retire, source: fallback },
    { ...retire, authorizer: source },
    { ...retire, authorizer: candidate },
    events.retirementStorage("confirmed", "", 11),
  ]) {
    const result = apply(state, context, payload, 11);
    expect(result.result).toBe("declined");
    expect(result.effects).toEqual([]);
    expect(credential(result.state, source)).toMatchObject({
      lifecycle: "active",
    });
  }
  const baselineSource = credential(state, source);
  if (!baselineSource) throw new Error("Fixture has no source row.");
  const unknownSource = replaceCredential(state, {
    ...baselineSource,
    keyIdentity: null,
  });
  expect(apply(unknownSource, context, retire, 11)).toMatchObject({
    result: "declined",
    reason: "RETIREMENT_SOURCE_UNAVAILABLE",
    effects: [],
  });
  const identityUnknown = apply(
    unknownSource,
    context,
    {
      kind: "review-recovery",
      method: "credential",
      path: { ...baselineSource, keyIdentity: null },
    },
    11,
  );
  expect(identityUnknown).toMatchObject({
    result: "unknown",
    reason: "RECOVERY_CREDENTIAL_UNRESOLVED",
    effects: [{ kind: "recovery-reviewed", eligibility: "unknown" }],
  });
  const remote = {
    ...state,
    requiredContexts: [...state.requiredContexts, "remote"],
  };
  expect(apply(remote, context, retire, 11).reason).toBe(
    "RETIREMENT_CONTINUITY_FAILED",
  );
  const authorized = apply(state, context, retire, 11);
  expect(authorized.effects).toMatchObject([
    {
      kind: "write-retirement",
      subject: source,
      transaction: retire.transaction,
      grant: { decidedAt: replacementAt(11), binding: { subject: source } },
    },
  ]);
  const old = credential(state, source);
  if (!old) throw new Error("Fixture has no source row.");
  const review = {
    kind: "review-recovery",
    method: "credential",
    path: old,
  } as const;
  expect(apply(state, context, review, 11).effects).toMatchObject([
    { eligibility: "yes" },
  ]);
  expect(apply(authorized.state, context, review, 12)).toMatchObject({
    result: "unknown",
    reason: "RECOVERY_CREDENTIAL_UNRESOLVED",
    effects: [{ eligibility: "unknown" }],
  });
  const unknown = apply(
    authorized.state,
    context,
    events.retirementStorage("unknown"),
    12,
  );
  expect(unknown).toMatchObject({
    result: "unknown",
    effects: [
      {
        kind: "reconcile-retirement",
        subject: source,
        transaction: retire.transaction,
      },
    ],
  });
  expect(credential(unknown.state, source)).toEqual(old);
  expect(apply(unknown.state, context, review, 13)).toMatchObject({
    result: "unknown",
    reason: "RECOVERY_CREDENTIAL_UNRESOLVED",
    effects: [{ eligibility: "unknown" }],
  });
  expect(
    apply(
      { ...unknown.state, mode: "model" },
      context,
      { ...review, method: "noncredential", path: { ...old, key: null } },
      13,
    ).effects,
  ).toMatchObject([{ eligibility: "unknown" }]);
  const unavailable = replaceCredential(unknown.state, {
    ...old,
    usable: "no",
  });
  expect(apply(unavailable, context, review, 13).effects).toMatchObject([
    { eligibility: "no" },
  ]);
  expect(
    apply(unknown.state, context, events.retirementStorage("unknown"), 13),
  ).toMatchObject({ result: "unknown", effects: [] });
  for (const receipt of [
    events.retirementStorage("confirmed", "-different", 11),
    events.retirementStorage("confirmed", "", 12),
  ]) {
    expect(apply(unknown.state, context, receipt, 13)).toMatchObject({
      result: "declined",
      reason: "RETIREMENT_TRANSACTION_MISMATCH",
      effects: [],
    });
  }
  const retired = apply(
    unknown.state,
    context,
    events.retirementStorage("confirmed", "", 11),
    14,
  );
  expect(retired.effects).toMatchObject([
    { kind: "retired", subject: source, committedAt: replacementAt(11) },
  ]);
  expect(credential(retired.state, source)).toMatchObject({
    lifecycle: "retired",
  });
  expect(apply(retired.state, context, review, 15).effects).toMatchObject([
    { eligibility: "no" },
  ]);
  expect(credential(retired.state, candidate)).toEqual(
    credential(state, candidate),
  );
  expect(credential(retired.state, fallback)).toEqual(
    credential(state, fallback),
  );
});

it("records a delayed retirement receipt even if policy and authorizer changed", () => {
  const initial = initialPolicyRevision();
  const fixture = makeReplacementFixture({
    policyRevision: {
      ...initial,
      id: "disabled",
      effective: replacementAt(12),
      retirement: "disabled",
    },
  });
  const { events, context, state } = proved(fixture);
  expect(apply(state, context, events.retire(), 12)).toMatchObject({
    result: "declined",
    reason: "RETIREMENT_NOT_PERMITTED",
    effects: [],
  });
  const authorized = apply(state, context, events.retire(), 11);
  const lost = apply(
    authorized.state,
    context,
    { kind: "record-loss", subject: fallback, usable: "no" },
    12,
  );
  const uncertain = apply(
    lost.state,
    context,
    events.retirementStorage("unknown"),
    13,
  );
  const retired = apply(
    uncertain.state,
    context,
    events.retirementStorage("confirmed", "", 11),
    14,
  );
  expect(retired.effects).toMatchObject([
    { kind: "retired", subject: source, committedAt: replacementAt(11) },
  ]);
  expect(credential(retired.state, source)?.lifecycle).toBe("retired");
  expect(credential(retired.state, fallback)?.usable).toBe("no");
});

it.each(["missing", "different enrollment"] as const)(
  "records the confirmed retirement without rewriting a %s source",
  (variant) => {
    const { events, context, state } = proved();
    const authorized = apply(state, context, events.retire(), 11);
    const original = credential(authorized.state, source);
    if (!original) throw new Error("Fixture has no authorized source.");
    const laterEnrollment: ReplacementCredential = {
      ...original,
      keyIdentity: "other-key",
      persistedAt: replacementAt(12),
      assurance: replacementAssurance(source, 13),
      enrollment: {
        op: "later-source",
        transaction: "later-registration",
      },
    };
    const different = variant === "missing" ? undefined : laterEnrollment;
    const current = different
      ? replaceCredential(authorized.state, different)
      : {
          ...authorized.state,
          credentials: authorized.state.credentials.filter(
            (row) => row.subject !== source,
          ),
        };
    const resumed = apply(
      current,
      context,
      events.retirementStorage("confirmed", "", 11),
      13,
    );
    expect(resumed).toMatchObject({
      result: "applied",
      effects: [
        { kind: "retired", subject: source, committedAt: replacementAt(11) },
      ],
      state: { attempts: [{ stage: { kind: "closed", cause: "retired" } }] },
    });
    expect(credential(resumed.state, source)).toEqual(different);
    expect(
      apply(resumed.state, context, events.retirementStorage("failed"), 14),
    ).toMatchObject({
      result: "declined",
      effects: [],
      state: resumed.state,
    });
    const incomplete: ReplacementCredential = {
      ...original,
      persistedAt: null,
    };
    for (const [row, eligibility, mode] of [
      [original, "no", "execute"],
      [incomplete, "unknown", "model"],
      [{ ...original, keyIdentity: null }, "unknown", "model"],
      [{ ...original, keyIdentity: "other-initial-key" }, "yes", "execute"],
      [laterEnrollment, "yes", "execute"],
    ] as const) {
      const reread = replaceCredential({ ...resumed.state, mode }, row);
      expect(
        apply(
          reread,
          context,
          {
            kind: "review-recovery",
            method: "credential",
            path: row,
          },
          14,
        ),
      ).toMatchObject({
        effects: [
          {
            kind: "recovery-reviewed",
            subject: source,
            eligibility,
            basis: mode,
          },
        ],
      });
    }
    const unknownApproval = {
      ...laterEnrollment,
      assurance: {
        ...laterEnrollment.assurance,
        approved: null,
        independent: null,
      },
    };
    const newState = replaceCredential(resumed.state, unknownApproval);
    for (const [path, reason] of [
      [original, "RECOVERY_ENROLLMENT_MISMATCH"],
      [
        { ...laterEnrollment, assurance: original.assurance },
        "RECOVERY_CREDENTIAL_UNRESOLVED",
      ],
    ] as const) {
      expect(
        apply(
          newState,
          context,
          { kind: "review-recovery", method: "credential", path },
          14,
        ),
      ).toMatchObject({
        result: "unknown",
        reason,
        effects: [{ eligibility: "unknown" }],
      });
    }
    expect(
      apply(
        newState,
        context,
        {
          kind: "review-recovery",
          method: "credential",
          path: laterEnrollment,
        },
        14,
      ),
    ).toMatchObject({ effects: [{ eligibility: "yes" }] });
  },
);

it("allows a fresh retirement only after the original write rolls back", () => {
  const initial = initialPolicyRevision();
  const { events, context, state } = proved(
    makeReplacementFixture({
      policyRevision: {
        ...initial,
        id: "new-epoch",
        effective: replacementAt(12),
      },
    }),
  );
  const authorized = apply(state, context, events.retire(), 11);
  const unknown = apply(
    authorized.state,
    context,
    events.retirementStorage("unknown"),
    12,
  );
  const fresh = events.retire("-second");
  expect(apply(unknown.state, context, fresh, 13).reason).toBe(
    "RETIREMENT_NOT_READY",
  );
  const rollback = apply(
    unknown.state,
    context,
    events.retirementStorage("failed"),
    13,
  );
  expect(rollback.reason).toBe("RETIREMENT_STORAGE_FAILED");
  expect(credential(rollback.state, source)?.lifecycle).toBe("active");
  expect(apply(rollback.state, context, fresh, 14).effects).toMatchObject([
    { kind: "write-retirement", grant: { binding: { revision: "new-epoch" } } },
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

it("requires affirmative independent authority for a fresh emergency proof", () => {
  const fixture = emergencyFixture();
  const alternate = {
    ...fixture.fallback,
    subject: "alternate",
    assurance: replacementAssurance("alternate", 0),
    authority: { ...fixture.fallback.authority, subject: "alternate" },
  };
  const fallbackWithoutIndependence = {
    ...fixture.fallback,
    assurance: { ...fixture.fallback.assurance, independent: null },
  };
  const { events, context, state } = stored({
    ...fixture,
    state: {
      ...fixture.state,
      credentials: [fixture.source, fallbackWithoutIndependence, alternate],
    },
  });
  const issued = apply(state, context, events.issueProof(), 7);
  expect(issued.effects).toMatchObject([{ kind: "request-proof" }]);
  expect(
    apply(issued.state, context, events.verifyProof(20), 20),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_AUTHORIZER_NOT_INDEPENDENT",
    effects: [],
  });
  for (const independent of [null, false] as const) {
    const unconfirmed = replaceCredential(issued.state, {
      ...fixture.fallback,
      assurance: { ...fixture.fallback.assurance, independent },
    });
    expect(
      apply(unconfirmed, context, events.issueProof("-emergency"), 21),
    ).toMatchObject({
      result: "declined",
      reason: "PROOF_AUTHORIZER_NOT_INDEPENDENT",
      effects: [],
    });
  }
  const fresh = apply(
    issued.state,
    context,
    events.issueProof("-emergency", alternate.subject),
    21,
  );
  expect(fresh.effects).toMatchObject([
    { kind: "request-proof", subject: candidate },
  ]);
  const checked = apply(
    fresh.state,
    context,
    events.verifyProof(22, "-emergency"),
    22,
  );
  const otherIndependent = replaceCredential(checked.state, fixture.fallback);
  const unreachable = replaceCredential(otherIndependent, {
    ...alternate,
    contexts: [],
  });
  expect(
    apply(unreachable, context, events.authorizeProof("-emergency"), 23),
  ).toMatchObject({
    result: "declined",
    reason: "PROOF_AUTHORIZER_UNAVAILABLE",
    effects: [],
  });
  const writing = apply(
    checked.state,
    context,
    events.authorizeProof("-emergency"),
    23,
  );
  const activated = apply(
    writing.state,
    context,
    events.proofStorage("confirmed", "-emergency", 23),
    24,
  );
  expect(activated.effects).toMatchObject([
    { kind: "activated", subject: candidate, committedAt: replacementAt(23) },
  ]);
});

it("reviews independent recovery without accepting suspect lineage or granting access", () => {
  const fixture = emergencyFixture();
  const { context } = fixture;
  const review = (
    state: ReplacementState,
    event: Extract<CompletionEvent, { kind: "review-recovery" }>,
  ) => {
    const result = apply(state, context, event, 20);
    expect(result.state.credentials).toEqual(state.credentials);
    expect(result.state.attempts).toEqual(state.attempts);
    return result;
  };
  const reviewCredential = (
    state: ReplacementState,
    path: CredentialRecoveryPath,
  ) => review(state, { kind: "review-recovery", method: "credential", path });
  const reviewMethod = (state: ReplacementState, path: PolicyPath) =>
    review(state, { kind: "review-recovery", method: "noncredential", path });
  expect(reviewCredential(fixture.state, fixture.source).effects).toMatchObject(
    [{ kind: "recovery-reviewed", eligibility: "no" }],
  );
  expect(
    reviewCredential(fixture.state, fixture.fallback).effects,
  ).toMatchObject([{ kind: "recovery-reviewed", eligibility: "yes" }]);
  const suspect = {
    ...fixture.fallback,
    authority: {
      ...fixture.fallback.authority,
      links: [{ ...fixture.source, at: replacementAt(10) }],
    },
  };
  const tainted = { ...fixture.state, credentials: [fixture.source, suspect] };
  expect(reviewCredential(tainted, fixture.fallback).effects).toMatchObject([
    { eligibility: "no" },
  ]);
  expect(
    reviewCredential(fixture.state, {
      ...fixture.fallback,
      account: "foreign-account",
    }).effects,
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
  expect(reviewMethod(model, external).effects).toMatchObject([
    { eligibility: "yes", basis: "model" },
  ]);
  expect(reviewMethod(fixture.state, external).effects).toMatchObject([
    { eligibility: "no" },
  ]);
  const unknown = reviewMethod(model, {
    ...external,
    assurance: { ...external.assurance, independent: null },
  });
  expect(unknown).toMatchObject({
    result: "unknown",
    effects: [{ eligibility: "unknown" }],
  });
  expect(
    reviewCredential(model, {
      ...external,
      keyIdentity: null,
      persistedAt: null,
    }).effects,
  ).toMatchObject([{ eligibility: "unknown" }]);
});
