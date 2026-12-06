import assert from "node:assert/strict";
import type { CapabilityEntry } from "@latchmap/core/capabilities";
import type {
  CompletionEvent,
  CreationEvent,
  ReplacementCredential,
} from "@latchmap/core/replacement-types";
import { expect, test } from "vitest";
import { transitionReplacement } from "../src/replacement.ts";
import {
  makeReplacementFixture,
  replacementAssurance,
  replacementAt,
  replacementEvent,
  replacementEvents,
  replacementKeys,
  replacementScope,
  type ReplacementFixture,
} from "./replacement-fixture.ts";

function flow(fixture = makeReplacementFixture()) {
  let state = fixture.state;
  const events = replacementEvents(fixture);
  function send(payload: CreationEvent | CompletionEvent, ms: number) {
    const transition = transitionReplacement(
      state,
      replacementEvent(state, payload, ms),
      fixture.context,
    );
    state = transition.state;
    return transition;
  }
  return {
    events,
    send,
    get state() {
      return state;
    },
  };
}

function throughRegistration(fixture = makeReplacementFixture()) {
  const run = flow(fixture);
  const { send, events } = run;
  send(events.offer, 1);
  send(events.consent, 2);
  send(events.created, 3);
  expect(
    send(events.registration(4), 4).effects.map((effect) => effect.kind),
  ).toEqual(["request-registration-storage"]);
  return run;
}

function coexistence(fixture: ReplacementFixture): CapabilityEntry {
  const { candidate, source } = fixture;
  assert(source.device !== null);
  return {
    id: "pair-observation",
    alg: -257,
    lane: candidate.device.lane,
    scope: candidate.device.scope,
    key: { type: "RSA", modulusBits: 2048, exponent: 65537 },
    peer: {
      alg: -7,
      lane: source.device.lane,
      scope: source.device.scope,
      key: { type: "EC2", curve: "P-256" },
    },
    operation: "coexist",
    class: "observed",
    subtype: candidate.device.lane,
    source: "synthetic fixture",
    at: replacementAt(0),
    expiresAt: null,
    confidence: "high",
    rationale: "Both paths passed the retest.",
    outcome: "positive",
    reason: "completed",
    steps: ["old-retested", "new-retested"],
    supersedes: null,
  };
}

test("offers do not open creation, and verification does not establish persistence", () => {
  const fixture = makeReplacementFixture();
  const { events, send } = flow(fixture);
  expect(send(events.offer, 1)).toMatchObject({
    result: "applied",
    effects: [],
  });
  expect(send(replacementEvents(fixture, "concurrent").offer, 2)).toMatchObject(
    { result: "declined", effects: [] },
  );
  expect(send(events.created, 3)).toMatchObject({
    result: "declined",
    effects: [],
  });
  expect(send(events.consent, 4).effects).toEqual([
    {
      ...replacementScope,
      basis: "execute",
      kind: "open-create",
      op: events.offer.op,
      subject: fixture.candidate.subject,
      challenge: events.consent.challenge,
    },
  ]);
  expect(send(events.registration(5), 5)).toMatchObject({
    result: "declined",
    effects: [],
  });
  const local = send(events.created, 6);
  expect(local.state.attempts[0]?.stage.kind).toBe("device-created");
  expect(local.state.credentials).toEqual(fixture.state.credentials);
  const verified = send(events.registration(7), 7);
  expect(verified.effects).toEqual([
    {
      ...replacementScope,
      basis: "execute",
      kind: "request-registration-storage",
      op: events.offer.op,
      subject: fixture.candidate.subject,
      transaction: events.registrationStorage().transaction,
    },
  ]);
  expect(verified.state.credentials).toEqual(fixture.state.credentials);
});

test("only exact fresh coexistence can protect a last path, and consent checks again", () => {
  const fixture = makeReplacementFixture({ lastPath: true });
  const exact = coexistence(fixture);
  assert(exact.peer !== null);
  const { offer } = replacementEvents(fixture);
  for (const evidence of [
    [],
    [{ ...exact, class: "assumption" as const, subtype: null }],
    [
      {
        ...exact,
        peer: {
          ...exact.peer,
          scope: { ...exact.peer.scope, provider: "wrong-provider" },
        },
      },
    ],
  ]) {
    const guarded = {
      ...fixture,
      context: {
        ...fixture.context,
        capabilities: [...fixture.context.capabilities, ...evidence],
      },
    };
    expect(flow(guarded).send(offer, 1)).toMatchObject({
      result: "declined",
      effects: [],
      state: { attempts: [] },
    });
  }
  const short = {
    ...fixture,
    context: {
      ...fixture.context,
      capabilities: [
        ...fixture.context.capabilities,
        { ...exact, expiresAt: replacementAt(3) },
      ],
    },
  };
  const { send, events } = flow(short);
  expect(send(offer, 1).result).toBe("applied");
  expect(send(events.consent, 3)).toMatchObject({
    result: "declined",
    effects: [],
  });
  const fresh = flow({
    ...fixture,
    context: {
      ...fixture.context,
      capabilities: [...fixture.context.capabilities, exact],
    },
  });
  expect(fresh.send(offer, 1).result).toBe("applied");
  expect(
    fresh.send(fresh.events.consent, 2).effects.map((effect) => effect.kind),
  ).toEqual(["open-create"]);
});

test("offer requires an exact source, authorizer and distinct candidate in its account", () => {
  const fixture = makeReplacementFixture();
  const { offer } = replacementEvents(fixture);
  const { state, context, candidate } = fixture;
  for (const payload of [
    { ...offer, source: "absent" },
    { ...offer, authorizer: "absent" },
    { ...offer, candidate: { ...candidate, subject: offer.source } },
    { ...offer, candidate: { ...candidate, subject: offer.authorizer } },
    { ...offer, candidate: { ...candidate, account: "another-account" } },
    { ...offer, candidate: { ...candidate, rp: "another-rp" } },
  ]) {
    expect(
      transitionReplacement(
        state,
        replacementEvent(state, payload, 1),
        context,
      ),
    ).toMatchObject({ result: "declined", state, effects: [] });
  }
  for (const scope of [{ account: "another-account" }, { rp: "another-rp" }]) {
    expect(
      transitionReplacement(
        state,
        { ...replacementEvent(state, offer, 1), ...scope },
        context,
      ),
    ).toMatchObject({ result: "declined", state, effects: [] });
    const foreignSource = { ...fixture.source, ...scope };
    const foreignAuthorizer = { ...fixture.fallback, ...scope };
    expect(
      flow({
        ...fixture,
        state: { ...state, credentials: [foreignSource, fixture.fallback] },
      }).send(offer, 1).result,
    ).toBe("declined");
    expect(
      flow({
        ...fixture,
        state: { ...state, credentials: [fixture.source, foreignAuthorizer] },
      }).send(offer, 1).result,
    ).toBe("declined");
  }
});

test("registration matches the issued challenge, device, key, owner and time", () => {
  const { send, events } = flow();
  send(events.offer, 1);
  send(events.consent, 2);
  expect(send({ ...events.created, subject: "another-target" }, 3).result).toBe(
    "declined",
  );
  expect(
    send({ ...events.created, challenge: "another-challenge" }, 4).result,
  ).toBe("declined");
  send(events.created, 5);
  const verify = events.registration(10);
  for (const [index, payload] of [
    { ...verify, challenge: "another-challenge" },
    { ...verify, key: replacementKeys.source },
    { ...verify, key: { ...verify.key, exponent: 3 } },
    {
      ...verify,
      device: {
        ...verify.device,
        scope: { ...verify.device.scope, browserBuild: "2" },
      },
    },
    { ...verify, assurance: { ...verify.assurance, rp: "another-rp" } },
    {
      ...verify,
      assurance: { ...verify.assurance, account: "another-account" },
    },
    {
      ...verify,
      assurance: { ...verify.assurance, subject: "another-target" },
    },
    { ...verify, assurance: { ...verify.assurance, uv: false } },
    { ...verify, assurance: { ...verify.assurance, at: replacementAt(1) } },
    { ...verify, assurance: { ...verify.assurance, at: replacementAt(4) } },
    { ...verify, assurance: { ...verify.assurance, at: replacementAt(40) } },
  ].entries()) {
    const refused = send(payload, 10 + index);
    expect(refused).toMatchObject({ result: "declined", effects: [] });
    expect(refused.state.attempts[0]?.stage.kind).toBe("device-created");
  }
  expect(
    send(events.registration(20), 20).effects.map((effect) => effect.kind),
  ).toEqual(["request-registration-storage"]);
});

test.each(["created", "registration", "storage"] as const)(
  "expiry during %s leaves only an orphan indication",
  (point) => {
    const fixture = makeReplacementFixture();
    const { send, events } = flow(fixture);
    send(events.offer, 1);
    send(events.consent, 2);
    if (point !== "created") send(events.created, 3);
    if (point === "storage") send(events.registration(4), 4);
    const late = send(
      point === "created"
        ? events.created
        : point === "registration"
          ? events.registration(1_000)
          : events.registrationStorage(),
      1_000,
    );
    expect(late).toMatchObject({
      result: "unknown",
      state: { credentials: fixture.state.credentials },
      effects: [{ kind: "reconcile-registration" }],
    });
    expect(
      send(events.registrationStorage("confirmed", "same-operation"), 1_001)
        .state.credentials,
    ).toEqual(fixture.state.credentials);
  },
);

test.each(["cancel", "defer", "supersede"] as const)(
  "%s preserves recorded device facts and blocks the old operation",
  (stop) => {
    const fixture = makeReplacementFixture();
    const { send, events } = flow(fixture);
    send(events.offer, 1);
    send(events.consent, 2);
    send(events.created, 3);
    const closed = send(events[stop], 4);
    expect(closed).toMatchObject({
      result: "applied",
      effects: [],
      state: {
        credentials: fixture.state.credentials,
        attempts: [{ stage: { kind: "closed", deviceCopy: "recorded" } }],
      },
    });
    expect(send(events.registration(5), 5)).toMatchObject({
      result: "declined",
      effects: [],
    });
    expect(send(events.offer, 6).result).toBe("declined");
    const next = replacementEvents(fixture, "next-operation");
    expect(send(next.offer, 7)).toMatchObject({
      result: "applied",
      effects: [],
    });
    expect(
      send({ ...next.consent, challenge: events.consent.challenge }, 8),
    ).toMatchObject({ result: "declined", effects: [] });
  },
);

test("only a bound late device report after cancellation leaves an orphan indication", () => {
  const { send, events, state: initial } = flow();
  send(events.offer, 1);
  send(events.consent, 2);
  send(events.cancel, 3);
  expect(send({ ...events.created, challenge: "not-issued" }, 4)).toMatchObject(
    { result: "declined", effects: [] },
  );
  expect(send(events.created, 5)).toMatchObject({
    result: "unknown",
    effects: [{ kind: "reconcile-registration" }],
    state: {
      credentials: initial.credentials,
      attempts: [
        {
          stage: { kind: "closed", cause: "cancelled", deviceCopy: "possible" },
        },
      ],
    },
  });
});

test("confirmation stores only pending proof with the current authorizer and every ancestor", () => {
  const fixture = makeReplacementFixture();
  const ancestors = ["ancestor-one", "ancestor-two"].map((subject) => ({
    ...fixture.fallback,
    subject,
    authority: { ...fixture.fallback.authority, subject },
    assurance: replacementAssurance(subject, 0),
  }));
  const links = ancestors.map(({ rp, account, subject, key }, index) => ({
    rp,
    account,
    subject,
    key,
    at: replacementAt(-100 - index),
  }));
  const authorizer = {
    ...fixture.fallback,
    authority: { ...fixture.fallback.authority, links },
  };
  const { send, events, state } = throughRegistration({
    ...fixture,
    state: {
      ...fixture.state,
      credentials: [fixture.source, authorizer, ...ancestors],
    },
  });
  const { op, transaction } = events.registrationStorage();
  const confirmation = replacementEvent(state, events.registrationStorage(), 5);
  const committed = send(events.registrationStorage(), 5);
  expect(committed.effects).toEqual([
    {
      ...replacementScope,
      basis: "execute",
      kind: "stored-pending",
      op,
      subject: fixture.candidate.subject,
    },
  ]);
  expect(committed.state.attempts[0]?.stage.kind).toBe("pending-proof");
  expect(committed.state.credentials.at(-1)).toMatchObject({
    ...replacementScope,
    subject: fixture.candidate.subject,
    lifecycle: "pendingProof",
    key: fixture.candidate.key,
    persistedAt: replacementAt(5),
    usable: "unknown",
    contexts: null,
    enrollment: { op, transaction },
    authority: {
      ...replacementScope,
      subject: fixture.candidate.subject,
      complete: true,
      links: [
        {
          ...replacementScope,
          subject: authorizer.subject,
          key: authorizer.key,
          at: replacementAt(5),
        },
        ...links,
      ],
    },
  });
  expect(
    transitionReplacement(committed.state, confirmation, fixture.context),
  ).toMatchObject({ result: "duplicate", state: committed.state, effects: [] });
  expect(send(events.registrationStorage(), 6)).toMatchObject({
    result: "declined",
    state: committed.state,
    effects: [],
  });
  expect(send(events.cancel, 7)).toMatchObject({
    result: "applied",
    effects: [],
    state: {
      credentials: committed.state.credentials,
      attempts: [
        {
          stage: { kind: "closed", cause: "cancelled", deviceCopy: "recorded" },
        },
      ],
    },
  });
});

test.each([
  ["failed", "unowned"],
  ["confirmed", "other-owner"],
] as const)(
  "storage result %s with %s ownership grants no pending row",
  (status, ownership) => {
    const fixture = makeReplacementFixture();
    const { events, send } = throughRegistration(fixture);
    expect(
      send(events.registrationStorage(status, ownership), 5),
    ).toMatchObject({
      effects: [],
      state: {
        credentials: fixture.state.credentials,
        attempts: [
          {
            stage: { kind: "closed", cause: "failed", deviceCopy: "recorded" },
          },
        ],
      },
    });
  },
);

test("a transaction token cannot be reused by a fresh creation attempt", () => {
  const fixture = makeReplacementFixture();
  const { send, events } = throughRegistration(fixture);
  send(events.registrationStorage("failed"), 5);
  const next = replacementEvents(fixture, "another-operation");
  send(next.offer, 6);
  send(next.consent, 7);
  send(next.created, 8);
  const registration = next.registration(9);
  expect(
    send(
      {
        ...registration,
        transaction: events.registrationStorage().transaction,
      },
      9,
    ),
  ).toMatchObject({
    result: "declined",
    effects: [],
    state: { credentials: fixture.state.credentials },
  });
  expect(send(next.registration(10), 10).effects).toMatchObject([
    { kind: "request-registration-storage" },
  ]);
});

test("cancelling an in-flight registration requests reconciliation without accepting late storage", () => {
  const fixture = makeReplacementFixture();
  const { send, events } = throughRegistration(fixture);
  expect(send(events.cancel, 5)).toMatchObject({
    result: "applied",
    effects: [{ kind: "reconcile-registration" }],
  });
  expect(
    send(events.registrationStorage("confirmed", "same-operation"), 6),
  ).toMatchObject({
    result: "declined",
    effects: [],
    state: { credentials: fixture.state.credentials },
  });
});

test.each([
  ["unknown", "unowned"],
  ["confirmed", "unknown"],
] as const)(
  "uncertain storage (%s, %s) requires the same transaction and same-operation ownership",
  (status, ownership) => {
    const fixture = makeReplacementFixture();
    const { events, send } = throughRegistration(fixture);
    expect(
      send(events.registrationStorage(status, ownership), 5),
    ).toMatchObject({
      result: "unknown",
      effects: [{ kind: "reconcile-registration" }],
      state: {
        credentials: fixture.state.credentials,
        attempts: [{ stage: { kind: "registration-unresolved" } }],
      },
    });
    const retry = events.registrationStorage("confirmed", "same-operation");
    expect(
      send({ ...retry, transaction: "other-transaction" }, 6),
    ).toMatchObject({ result: "declined", effects: [] });
    expect(send(events.registrationStorage(), 7)).toMatchObject({
      result: "unknown",
      state: { credentials: fixture.state.credentials },
    });
    expect(send(retry, 8)).toMatchObject({
      result: "applied",
      effects: [{ kind: "stored-pending" }],
    });
    expect(send(retry, 9)).toMatchObject({ result: "declined", effects: [] });
  },
);

test("reconciliation preserves an exact durable row and never rewrites a distinct row", () => {
  const fixture = makeReplacementFixture();
  const { events, send } = throughRegistration(fixture);
  const unknown = send(events.registrationStorage("unknown"), 5);
  const retry = events.registrationStorage("confirmed", "same-operation");
  const owner = { ...replacementScope, subject: fixture.candidate.subject };
  const pending: ReplacementCredential = {
    ...owner,
    key: fixture.candidate.key,
    device: fixture.candidate.device,
    contexts: null,
    usable: "unknown",
    lifecycle: "pendingProof",
    persistedAt: replacementAt(4),
    assurance: replacementAssurance(owner.subject, 4),
    enrollment: { op: retry.op, transaction: retry.transaction },
    authority: { ...owner, complete: true, links: [] },
  };
  const distinct = {
    ...pending,
    enrollment: { op: retry.op, transaction: "other-transaction" },
  };
  const active: ReplacementCredential = {
    ...pending,
    lifecycle: "active",
    usable: "yes",
    contexts: fixture.state.requiredContexts,
  };
  for (const [row, intended] of [
    [pending, "pending-proof"],
    [distinct, "registration-unresolved"],
    [active, "registration-unresolved"],
  ] as const) {
    const state = {
      ...unknown.state,
      credentials: [...unknown.state.credentials, row],
    };
    const result = transitionReplacement(
      state,
      replacementEvent(state, retry, 6),
      fixture.context,
    );
    expect(result.state.credentials.at(-1)).toBe(row);
    expect(result.state.attempts[0]?.stage.kind).toBe(intended);
    expect(
      result.effects.some(
        ({ kind }) => kind === "stored-pending" || kind === "activated",
      ),
    ).toBe(false);
  }
});

test.each([
  ["consent", "freeze"],
  ["verification", "freeze"],
  ["storage", "freeze"],
  ["verification", "ordinary"],
  ["storage", "ordinary"],
] as const)(
  "the policy epoch at %s must permit creation (%s)",
  (step, mode) => {
    const fixture = makeReplacementFixture({
      policyRevision: {
        id: "next-policy",
        effective: replacementAt(10),
        mode,
        register: mode === "ordinary" ? [-257] : [],
        authenticate: [-7, -257],
        deprecatedForRegistration: [-7],
        distrust: [],
        eligibleCohorts: ["pilot"],
        restrictions: [],
        retirement: "after-proof",
      },
    });
    const { send, events } = flow(fixture);
    expect(send(events.offer, 1).result).toBe("applied");
    if (step !== "consent") {
      expect(send(events.consent, 2).result).toBe("applied");
      expect(send(events.created, 3).result).toBe("applied");
    }
    if (step === "storage")
      expect(send(events.registration(4), 4).result).toBe("applied");
    const after = send(
      step === "consent"
        ? events.consent
        : step === "verification"
          ? events.registration(10)
          : events.registrationStorage(),
      10,
    );
    expect(after.state.credentials).toEqual(fixture.state.credentials);
    expect(after.effects.map(({ kind }) => kind)).toEqual(
      step === "storage" ? ["reconcile-registration"] : [],
    );
    if (mode === "ordinary") expect(after.reason).toBe("STALE_BINDING");
  },
);

test.each(["source", "independent"] as const)(
  "source loss before commit uses the current %s authorizer",
  (authority) => {
    const fixture = makeReplacementFixture();
    const authorizer =
      authority === "source"
        ? fixture.source.subject
        : fixture.fallback.subject;
    const { send, events } = throughRegistration({ ...fixture, authorizer });
    const loss = send(events.loss, 5);
    const lost = loss.state.credentials.find(
      (row) => row.subject === fixture.source.subject,
    );
    expect(lost).toMatchObject({ lifecycle: "active", usable: "no" });
    const confirmed = send(events.registrationStorage(), 6);
    if (authority === "source") {
      expect(confirmed).toMatchObject({
        result: "unknown",
        effects: [{ kind: "reconcile-registration" }],
        state: { credentials: loss.state.credentials },
      });
    } else {
      expect(confirmed).toMatchObject({
        result: "applied",
        effects: [{ kind: "stored-pending" }],
      });
      expect(
        confirmed.state.credentials.find(
          (row) => row.subject === fixture.source.subject,
        ),
      ).toBe(lost);
    }
  },
);
