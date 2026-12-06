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

function throughRegistration(
  fixture = makeReplacementFixture(),
  expiresAt = replacementAt(1_000),
) {
  const run = flow(fixture);
  const { send, events } = run;
  send(events.offer, 1);
  send({ ...events.consent, expiresAt }, 2);
  send(events.created, 3);
  expect(
    send(events.registration(4), 4).effects.map((effect) => effect.kind),
  ).toEqual(["request-registration-storage"]);
  return run;
}

test("registration must satisfy required challenge verification even when policy does not require it", () => {
  const fixture = makeReplacementFixture({ requireUV: false });
  const { send, events } = flow(fixture);
  send(events.offer, 1);
  send(events.consent, 2);
  const created = send(events.created, 3);
  const response = events.registration(4);
  for (const uv of [false, null]) {
    expect(
      send({ ...response, assurance: { ...response.assurance, uv } }, 4),
    ).toMatchObject({
      result: "declined",
      reason: "CREATION_UV_REQUIRED",
      state: created.state,
      effects: [],
    });
  }
});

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
    { ...verify, keyIdentity: "not an opaque alias" },
  ].entries()) {
    const refused = send(payload, 10 + index);
    expect(refused).toMatchObject({ result: "declined", effects: [] });
    expect(refused.state.attempts[0]?.stage.kind).toBe("device-created");
  }
  expect(
    send(events.registration(20), 20).effects.map((effect) => effect.kind),
  ).toEqual(["request-registration-storage"]);
});

test.each(["created", "registration", "grant"] as const)(
  "expiry during %s records the device copy but prevents a write",
  (point) => {
    const fixture = makeReplacementFixture();
    const { send, events } = flow(fixture);
    send(events.offer, 1);
    send(events.consent, 2);
    if (point !== "created") send(events.created, 3);
    if (point === "grant") send(events.registration(4), 4);
    const late = send(
      point === "created"
        ? events.created
        : point === "registration"
          ? events.registration(1_000)
          : events.authorizationRegistration,
      1_000,
    );
    expect(late).toMatchObject({
      result: "applied",
      reason: "CREATION_EXPIRED",
      state: {
        credentials: fixture.state.credentials,
        attempts: [{ stage: { kind: "closed", deviceCopy: "recorded" } }],
      },
      effects: [],
    });
    expect(
      send(events.registrationStorage("confirmed", "same-operation"), 1_001),
    ).toMatchObject({
      result: "declined",
      reason: "REGISTRATION_STORAGE_NOT_PENDING",
      state: late.state,
      effects: [],
    });
  },
);

test.each([9, 10, 11] as const)(
  "registration grant at %i with a cutoff of 10",
  (grantAt) => {
    const fixture = makeReplacementFixture();
    const { send, events } = throughRegistration(fixture, replacementAt(10));
    const grant = send(events.authorizationRegistration, grantAt);
    expect(grant.state.credentials).toEqual(fixture.state.credentials);
    if (grantAt < 10) {
      expect(grant.effects).toMatchObject([
        { kind: "write-registration", grant: { decidedAt: replacementAt(9) } },
      ]);
      const committed = send(
        events.registrationStorage("confirmed", "unowned", 9),
        10,
      );
      expect(committed).toMatchObject({
        result: "applied",
        effects: [{ kind: "stored-pending", committedAt: replacementAt(9) }],
      });
      expect(committed.state.credentials.at(-1)).toMatchObject({
        lifecycle: "pendingProof",
        persistedAt: replacementAt(9),
      });
    } else {
      expect(grant).toMatchObject({ reason: "CREATION_EXPIRED", effects: [] });
      expect(
        send(
          events.registrationStorage("confirmed", "same-operation", grantAt),
          12,
        ),
      ).toMatchObject({
        reason: "REGISTRATION_STORAGE_NOT_PENDING",
        state: grant.state,
        effects: [],
      });
    }
  },
);

test("a receipt must match the granted operation, transaction and commit time", () => {
  const { send, events } = throughRegistration();
  const { op, transaction } = events.authorizationRegistration;
  expect(
    send({ ...events.authorizationRegistration, transaction: "wrong-tx" }, 5),
  ).toMatchObject({ reason: "REGISTRATION_TRANSACTION_MISMATCH", effects: [] });
  const granted = send(events.authorizationRegistration, 5);
  expect(granted.effects).toMatchObject([
    { kind: "write-registration", transaction },
  ]);
  for (const wrongTime of [4, 6, 7]) {
    expect(
      send(
        events.registrationStorage("confirmed", "same-operation", wrongTime),
        6,
      ),
    ).toMatchObject({
      result: "declined",
      reason: "REGISTRATION_RECEIPT_TIME_MISMATCH",
      state: granted.state,
      effects: [],
    });
  }
  for (const wrongBinding of [
    { op: "wrong-op" },
    { transaction: "wrong-tx" },
  ]) {
    expect(
      send({ ...events.registrationStorage(), ...wrongBinding }, 6),
    ).toMatchObject({ result: "declined", state: granted.state, effects: [] });
  }
  expect(send(events.registrationStorage(), 6)).toMatchObject({
    result: "applied",
    effects: [{ kind: "stored-pending", op, committedAt: replacementAt(5) }],
  });
});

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

test("only a bound late device report records the copy after cancellation", () => {
  const run = flow();
  const { send, events, state: initial } = run;
  send(events.offer, 1);
  send(events.consent, 2);
  send(events.cancel, 3);
  for (const report of [
    { ...events.created, challenge: "not-issued" },
    { ...events.created, subject: "different-device-subject" },
    { ...events.created, op: "different-operation" },
  ]) {
    const before = run.state;
    expect(send(report, 4)).toMatchObject({
      result: "declined",
      state: before,
      effects: [],
    });
  }
  for (const scope of [{ account: "wrong-account" }, { rp: "wrong-rp" }]) {
    const before = run.state;
    const event = replacementEvent(before, events.created, 4);
    expect(
      transitionReplacement(
        before,
        { ...event, ...scope },
        makeReplacementFixture().context,
      ),
    ).toMatchObject({
      result: "declined",
      reason: "EVENT_OWNER_MISMATCH",
      state: before,
      effects: [],
    });
  }
  const late = send(events.created, 1_001);
  expect(late).toMatchObject({
    result: "applied",
    reason: "LATE_DEVICE_CREATION",
    effects: [],
    state: {
      credentials: initial.credentials,
      attempts: [
        {
          stage: { kind: "closed", cause: "cancelled", deviceCopy: "recorded" },
        },
      ],
    },
  });
  expect(send(events.created, 1_002)).toMatchObject({
    result: "declined",
    reason: "DEVICE_CREATION_ALREADY_RECORDED",
    state: late.state,
    effects: [],
  });
  expect(send(events.registration(1_003), 1_003)).toMatchObject({
    result: "declined",
    state: late.state,
    effects: [],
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
  const run = throughRegistration({
    ...fixture,
    state: {
      ...fixture.state,
      credentials: [fixture.source, authorizer, ...ancestors],
    },
  });
  const { send, events } = run;
  const { op, transaction } = events.authorizationRegistration;
  const { keyIdentity } = events.registration(4);
  const granted = send(events.authorizationRegistration, 5);
  expect(granted).toMatchObject({
    reason: "REGISTRATION_STORAGE_AUTHORIZED",
    effects: [
      {
        ...replacementScope,
        basis: "execute",
        kind: "write-registration",
        op,
        subject: fixture.candidate.subject,
        transaction,
        grant: { decidedAt: replacementAt(5) },
      },
    ],
  });
  expect(granted.state.credentials).toEqual([
    fixture.source,
    authorizer,
    ...ancestors,
  ]);
  const confirmation = replacementEvent(
    run.state,
    events.registrationStorage(),
    6,
  );
  const committed = send(events.registrationStorage(), 6);
  expect(committed.effects).toEqual([
    {
      ...replacementScope,
      basis: "execute",
      kind: "stored-pending",
      op,
      subject: fixture.candidate.subject,
      committedAt: replacementAt(5),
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
    enrollment: { op, transaction, keyIdentity },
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
  expect(send(events.registrationStorage(), 7)).toMatchObject({
    result: "declined",
    state: committed.state,
    effects: [],
  });
  expect(send(events.cancel, 8)).toMatchObject({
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
    send(events.authorizationRegistration, 5);
    expect(
      send(events.registrationStorage(status, ownership), 6),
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
  send(events.authorizationRegistration, 5);
  send(events.registrationStorage("failed"), 6);
  const next = replacementEvents(fixture, "another-operation");
  send(next.offer, 7);
  send(next.consent, 8);
  send(next.created, 9);
  const registration = next.registration(10);
  expect(
    send(
      {
        ...registration,
        transaction: events.registrationStorage().transaction,
      },
      10,
    ),
  ).toMatchObject({
    result: "declined",
    effects: [],
    state: { credentials: fixture.state.credentials },
  });
  expect(send(next.registration(11), 11).effects).toMatchObject([
    { kind: "request-registration-storage" },
  ]);
});

test("a verified registration does not authorize storage before or after cancellation", () => {
  const fixture = makeReplacementFixture();
  const { send, events } = throughRegistration(fixture);
  expect(send(events.registrationStorage(), 5)).toMatchObject({
    result: "declined",
    reason: "REGISTRATION_STORAGE_NOT_PENDING",
    effects: [],
  });
  const cancelled = send(events.cancel, 6);
  expect(cancelled).toMatchObject({
    result: "applied",
    effects: [],
    state: {
      credentials: fixture.state.credentials,
      attempts: [{ stage: { kind: "closed", cause: "cancelled" } }],
    },
  });
  for (const payload of [
    events.authorizationRegistration,
    events.registrationStorage("confirmed", "same-operation"),
  ]) {
    expect(send(payload, 7)).toMatchObject({
      result: "declined",
      effects: [],
      state: cancelled.state,
    });
  }
});

test.each([
  ["cancel", "cancelled"],
  ["defer", "deferred"],
  ["supersede", "superseded"],
] as const)(
  "%s stops control but preserves an earlier commit",
  (stop, cause) => {
    const fixture = makeReplacementFixture();
    const { send, events } = throughRegistration(fixture);
    const { op, transaction } = events.authorizationRegistration;
    send(events.authorizationRegistration, 5);
    const stopped = send(events[stop], 6);
    expect(stopped).toMatchObject({
      result: "applied",
      effects: [{ kind: "reconcile-registration", op, transaction }],
      state: { credentials: fixture.state.credentials },
    });
    expect(send(events.cancel, 7)).toMatchObject({
      result: "declined",
      state: stopped.state,
      effects: [],
    });
    expect(send(events.authorizationRegistration, 8)).toMatchObject({
      result: "declined",
      state: stopped.state,
      effects: [],
    });
    const pending = send(events.registrationStorage("unknown"), 9);
    expect(pending).toMatchObject({
      result: "unknown",
      effects: [],
      state: {
        attempts: [
          { stage: { kind: "registration-unresolved", stopped: cause } },
        ],
      },
    });
    const receipt = events.registrationStorage("confirmed", "same-operation");
    const confirmed = send(receipt, 1_001);
    expect(confirmed).toMatchObject({
      result: "applied",
      reason: "REGISTRATION_STORED_PENDING",
      effects: [{ kind: "stored-pending", op, committedAt: replacementAt(5) }],
      state: {
        attempts: [
          { stage: { kind: "closed", cause, deviceCopy: "recorded" } },
        ],
      },
    });
    expect(confirmed.state.credentials.at(-1)).toMatchObject({
      lifecycle: "pendingProof",
      persistedAt: replacementAt(5),
      usable: "unknown",
      enrollment: {
        op,
        transaction,
        keyIdentity: events.registration(4).keyIdentity,
      },
    });
    expect(send(receipt, 1_002)).toMatchObject({
      result: "declined",
      state: confirmed.state,
      effects: [],
    });
    const resumed = send(events.issueProof(), 1_003);
    expect(resumed).toMatchObject({
      result: "applied",
      effects: [
        { kind: "request-proof", op, challenge: events.issueProof().challenge },
      ],
    });
    expect(resumed.state.credentials).toEqual(confirmed.state.credentials);
  },
);

test.each([
  ["unknown", "unowned"],
  ["confirmed", "unknown"],
] as const)(
  "uncertain storage (%s, %s) requires the same transaction and same-operation ownership",
  (status, ownership) => {
    const fixture = makeReplacementFixture();
    const { events, send } = throughRegistration(fixture);
    const { op, transaction } = events.authorizationRegistration;
    send(events.authorizationRegistration, 5);
    expect(
      send(events.registrationStorage(status, ownership), 6),
    ).toMatchObject({
      result: "unknown",
      effects: [{ kind: "reconcile-registration", op, transaction }],
      state: {
        credentials: fixture.state.credentials,
        attempts: [{ stage: { kind: "registration-unresolved" } }],
      },
    });
    expect(send(events.authorizationRegistration, 7)).toMatchObject({
      result: "declined",
      reason: "REGISTRATION_NOT_READY_TO_WRITE",
      effects: [],
    });
    const retry = events.registrationStorage("confirmed", "same-operation");
    expect(
      send({ ...retry, transaction: "other-transaction" }, 7),
    ).toMatchObject({ result: "declined", effects: [] });
    expect(send(events.registrationStorage(), 8)).toMatchObject({
      result: "unknown",
      effects: [],
      state: { credentials: fixture.state.credentials },
    });
    expect(send(retry, 9)).toMatchObject({
      result: "applied",
      effects: [{ kind: "stored-pending", committedAt: replacementAt(5) }],
    });
    expect(send(retry, 10)).toMatchObject({ result: "declined", effects: [] });
  },
);

test("reconciliation preserves an exact durable row and never rewrites a distinct row", () => {
  const fixture = makeReplacementFixture();
  const { source, fallback, state: initial } = fixture;
  const ancestor = {
    ...replacementScope,
    subject: "ancestor",
    key: fallback.key,
    at: replacementAt(-100),
  };
  const authorizer = {
    ...fallback,
    authority: { ...fallback.authority, links: [ancestor] },
  };
  const ancestorRow = {
    ...fallback,
    subject: ancestor.subject,
    authority: { ...fallback.authority, subject: ancestor.subject },
    assurance: replacementAssurance(ancestor.subject, 0),
  };
  const { events, send } = throughRegistration({
    ...fixture,
    state: { ...initial, credentials: [source, authorizer, ancestorRow] },
  });
  send(events.authorizationRegistration, 5);
  const unknown = send(events.registrationStorage("unknown"), 6);
  const retry = events.registrationStorage("confirmed", "same-operation");
  const owner = { ...replacementScope, subject: fixture.candidate.subject };
  const enrollment = {
    op: retry.op,
    transaction: retry.transaction,
    keyIdentity: events.registration(4).keyIdentity,
  };
  const { rp, account, subject, key } = fixture.fallback;
  const link = { rp, account, subject, key, at: replacementAt(5) };
  const pending: ReplacementCredential = {
    ...owner,
    key: fixture.candidate.key,
    device: fixture.candidate.device,
    contexts: null,
    usable: "unknown",
    lifecycle: "pendingProof",
    persistedAt: replacementAt(5),
    assurance: replacementAssurance(owner.subject, 4),
    enrollment,
    authority: { ...owner, complete: true, links: [link, ancestor] },
  };
  const active: ReplacementCredential = {
    ...pending,
    lifecycle: "active",
    assurance: replacementAssurance(owner.subject, 6),
    usable: "yes",
    contexts: fixture.state.requiredContexts,
  };
  const conflicts: ReplacementCredential[] = [
    { ...pending, account: "other-account" },
    { ...pending, rp: "other-rp" },
    { ...pending, subject: "other-subject" },
    { ...pending, key: replacementKeys.source },
    { ...pending, device: null },
    {
      ...pending,
      device: { ...fixture.candidate.device, failureDomain: "other-device" },
    },
    { ...pending, persistedAt: replacementAt(4) },
    {
      ...pending,
      enrollment: { ...enrollment, transaction: "other-transaction" },
    },
    { ...pending, enrollment: { ...enrollment, op: "other-operation" } },
    {
      ...pending,
      enrollment: { ...enrollment, keyIdentity: "other-identity" },
    },
    { ...pending, authority: { ...pending.authority, links: [link] } },
    { ...pending, authority: { ...pending.authority, complete: false } },
    {
      ...pending,
      authority: {
        ...pending.authority,
        links: [{ ...link, at: replacementAt(4) }, ancestor],
      },
    },
    {
      ...pending,
      authority: {
        ...pending.authority,
        links: [link, { ...ancestor, subject: "other-ancestor" }],
      },
    },
  ];
  for (const [row, reason, kind] of [
    [pending, "REGISTRATION_ALREADY_RECORDED", "pending-proof"],
    [active, "REGISTRATION_ALREADY_RECORDED", "closed"],
    [
      { ...pending, lifecycle: "unknown" },
      "REGISTRATION_CURRENT_ROW_UNCONFIRMED",
      "registration-committed",
    ],
    ...conflicts.map(
      (row) =>
        [row, "REGISTRATION_ROW_CONFLICT", "registration-committed"] as const,
    ),
  ] as const) {
    const state = {
      ...unknown.state,
      credentials: [...unknown.state.credentials, row],
    };
    const result = transitionReplacement(
      state,
      replacementEvent(state, retry, 7),
      fixture.context,
    );
    expect(result.state.credentials).toBe(state.credentials);
    expect(result).toMatchObject({
      result: kind === "registration-committed" ? "unknown" : "applied",
      reason,
      effects: [],
      state: { attempts: [{ stage: { kind } }] },
    });
    if (kind === "registration-committed") {
      const failed = events.registrationStorage("failed");
      expect(
        transitionReplacement(
          result.state,
          replacementEvent(result.state, failed, 8),
          fixture.context,
        ),
      ).toMatchObject({
        result: "declined",
        reason: "REGISTRATION_COMMIT_ALREADY_CONFIRMED",
        effects: [],
        state: result.state,
      });
      const resolved = {
        ...result.state,
        credentials: [...unknown.state.credentials, pending],
      };
      expect(
        transitionReplacement(
          resolved,
          replacementEvent(resolved, retry, 9),
          fixture.context,
        ),
      ).toMatchObject({
        result: "applied",
        reason: "REGISTRATION_ALREADY_RECORDED",
        effects: [],
        state: { attempts: [{ stage: { kind: "pending-proof" } }] },
      });
    }
  }
  const loss = send(
    { kind: "record-loss", op: retry.op, subject: owner.subject, usable: "no" },
    8,
  );
  const newerAssertion = {
    ...active,
    assurance: replacementAssurance(owner.subject, 9),
  };
  const newerLoss = {
    ...active,
    usable: "unknown",
    lossAt: replacementAt(9),
  } as const;
  for (const [imported, expected] of [
    [pending, { ...pending, usable: "no", lossAt: replacementAt(8) }],
    [active, { ...active, usable: "no", lossAt: replacementAt(8) }],
    [newerAssertion, newerAssertion],
    [newerLoss, newerLoss],
  ] as const) {
    const state = {
      ...loss.state,
      credentials: [...loss.state.credentials, imported],
    };
    const resolved = transitionReplacement(
      state,
      replacementEvent(state, retry, 10),
      fixture.context,
    );
    expect(resolved).toMatchObject({
      result: "applied",
      reason: "REGISTRATION_ALREADY_RECORDED",
      effects: [],
    });
    expect(resolved.state.credentials.at(-1)).toEqual(expected);
  }
});

test.each([
  ["consent", "freeze"],
  ["verification", "freeze"],
  ["grant", "freeze"],
  ["verification", "ordinary"],
  ["grant", "ordinary"],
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
    if (step === "grant")
      expect(send(events.registration(4), 4).result).toBe("applied");
    const after = send(
      step === "consent"
        ? events.consent
        : step === "verification"
          ? events.registration(10)
          : events.authorizationRegistration,
      10,
    );
    expect(after).toMatchObject({
      result: "declined",
      state: { credentials: fixture.state.credentials },
      effects: [],
    });
    if (mode === "ordinary") expect(after.reason).toBe("STALE_BINDING");
  },
);

test("a confirmed earlier registration keeps its original facts after a policy freeze", () => {
  const fixture = makeReplacementFixture({
    policyRevision: {
      id: "next-policy",
      effective: replacementAt(10),
      mode: "freeze",
      register: [],
      authenticate: [-7, -257],
      deprecatedForRegistration: [-7],
      distrust: [],
      eligibleCohorts: ["pilot"],
      restrictions: [],
      retirement: "after-proof",
    },
  });
  const { send, events } = throughRegistration(fixture, replacementAt(10));
  expect(send(events.authorizationRegistration, 5).effects).toMatchObject([
    { kind: "write-registration", grant: { decidedAt: replacementAt(5) } },
  ]);
  send(events.cancel, 6);
  const committed = send(events.registrationStorage(), 11);
  expect(committed).toMatchObject({
    result: "applied",
    effects: [{ kind: "stored-pending", committedAt: replacementAt(5) }],
    state: { attempts: [{ stage: { kind: "closed", cause: "cancelled" } }] },
  });
  expect(committed.state.credentials.at(-1)).toMatchObject({
    lifecycle: "pendingProof",
    persistedAt: replacementAt(5),
    usable: "unknown",
    authority: {
      links: [{ subject: fixture.authorizer, at: replacementAt(5) }],
    },
  });
  const proof = send(events.issueProof(), 12);
  expect(proof).toMatchObject({
    result: "applied",
    effects: [
      { kind: "request-proof", challenge: events.issueProof().challenge },
    ],
    state: {
      attempts: [
        {
          stage: {
            kind: "proof-issued",
            ceremony: { binding: { revision: "next-policy" } },
          },
        },
      ],
    },
  });
  expect(proof.state.credentials).toEqual(committed.state.credentials);
});

test("the conditional grant refuses a key identity stored for another enrollment", () => {
  const fixture = makeReplacementFixture();
  const { state, events } = throughRegistration(fixture);
  const collided = {
    ...state,
    credentials: [
      ...state.credentials,
      {
        ...fixture.source,
        subject: "another-enrollment",
        enrollment: {
          op: "another-op",
          transaction: "another-tx",
          keyIdentity: events.registration(4).keyIdentity,
        },
      },
    ],
  };
  expect(
    transitionReplacement(
      collided,
      replacementEvent(collided, events.authorizationRegistration, 5),
      fixture.context,
    ),
  ).toMatchObject({
    result: "declined",
    reason: "REGISTRATION_ROW_CONFLICT",
    state: collided,
    effects: [],
  });
});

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
    const grant = send(events.authorizationRegistration, 6);
    if (authority === "source") {
      expect(grant).toMatchObject({
        result: "declined",
        reason: "ENROLLMENT_AUTHORITY_NOT_USABLE",
        effects: [],
        state: loss.state,
      });
    } else {
      expect(grant.effects).toMatchObject([{ kind: "write-registration" }]);
      const confirmed = send(
        events.registrationStorage("confirmed", "unowned", 6),
        7,
      );
      expect(confirmed).toMatchObject({
        result: "applied",
        effects: [{ kind: "stored-pending", committedAt: replacementAt(6) }],
      });
      expect(
        confirmed.state.credentials.find(
          (row) => row.subject === fixture.source.subject,
        ),
      ).toBe(lost);
    }
  },
);

test.each([
  ["before-grant", "no", 5, 6],
  ["after-grant", "unknown", 6, 5],
] as const)(
  "candidate loss %s remains %s when storage is confirmed",
  (when, usable, lossAt, grantAt) => {
    const fixture = makeReplacementFixture();
    const { send, events } = throughRegistration(fixture);
    const { op } = events.authorizationRegistration;
    const loss = {
      kind: "record-loss",
      subject: fixture.candidate.subject,
      usable,
    } as const;
    if (when === "after-grant") send(events.authorizationRegistration, grantAt);
    for (const report of [loss, { ...loss, op: "wrong-op" }]) {
      expect(send(report, lossAt)).toMatchObject({
        result: "declined",
        effects: [],
      });
    }
    expect(send({ ...loss, op }, lossAt)).toMatchObject({
      result: "applied",
      effects: [
        { kind: "loss-recorded", subject: fixture.candidate.subject, op },
      ],
      state: { credentials: fixture.state.credentials },
    });
    if (when === "before-grant")
      send(events.authorizationRegistration, grantAt);
    const confirmed = send(
      events.registrationStorage("confirmed", "unowned", grantAt),
      7,
    );
    expect(confirmed.effects).toMatchObject([
      { kind: "stored-pending", committedAt: replacementAt(grantAt) },
    ]);
    expect(confirmed.state.credentials.at(-1)).toMatchObject({
      lifecycle: "pendingProof",
      persistedAt: replacementAt(grantAt),
      usable,
      lossAt: replacementAt(lossAt),
      contexts: null,
    });
    expect(send(events.proofStorage("confirmed", "", 7), 8)).toMatchObject({
      result: "declined",
      state: confirmed.state,
      effects: [],
    });
  },
);
