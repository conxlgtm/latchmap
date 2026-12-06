import assert from "node:assert/strict";
import type { CapabilityEntry } from "@latchmap/core/capabilities";
import type { ReplacementContext } from "@latchmap/core/replacement-types";
import { expect, test } from "vitest";
import { transitionReplacement } from "../src/replacement.ts";
import {
  makeReplacementFixture,
  replacementAt,
  replacementEvent,
  replacementEvents,
} from "./replacement-fixture.ts";

test("a last usable path needs exact pair evidence before an explicit consent can prompt", () => {
  const fixture = makeReplacementFixture({ lastPath: true });
  const forms = replacementEvents(fixture);
  const { state, context, source } = fixture;
  const assertion = context.capabilities.find(
    (entry) => entry.id === "assertion",
  );
  assert(assertion && source.device);
  const peer = {
    alg: -7,
    scope: source.device.scope,
    lane: source.device.lane,
    key: { type: "EC2", curve: "P-256" },
  } as const;
  const observed: CapabilityEntry = {
    ...assertion,
    id: "exact-pair",
    operation: "coexist",
    peer,
    steps: ["old-retested", "new-retested"],
  };
  function mayOffer(capabilities: ReplacementContext["capabilities"]) {
    return transitionReplacement(
      state,
      replacementEvent(state, forms.offer, 1),
      { ...context, capabilities },
    );
  }
  for (const observation of [
    { ...observed, class: "assumption", subtype: null, steps: [] },
    { ...observed, steps: ["new-retested"] },
    {
      ...observed,
      peer: { ...peer, scope: { ...peer.scope, browserBuild: "other" } },
    },
  ] satisfies CapabilityEntry[]) {
    const attempt = mayOffer([observation]);
    expect(attempt.result).toBe("declined");
    expect(attempt.effects).toEqual([]);
    expect(attempt.state.credentials).toEqual([source]);
  }
  const offered = mayOffer([observed]);
  expect(offered.result).toBe("applied");
  expect(offered.effects).toEqual([]);
  const ctx = { ...context, capabilities: [observed], maxCapabilityAgeMs: 5 };
  const consent = replacementEvent(offered.state, forms.consent, 4);
  const opened = transitionReplacement(offered.state, consent, ctx);
  expect(opened.effects).toEqual([
    {
      kind: "open-create",
      rp: source.rp,
      account: source.account,
      basis: "execute",
      op: forms.offer.op,
      subject: forms.offer.candidate.subject,
      challenge: forms.consent.challenge,
    },
  ]);
  const stale = transitionReplacement(
    offered.state,
    { ...consent, at: replacementAt(5) },
    ctx,
  );
  expect(stale.result).toBe("declined");
  expect(stale.effects).toEqual([]);
  expect(stale.state.credentials).toEqual([source]);
});

test("modeled coexistence cannot replace exact pair evidence in execute mode", () => {
  const fixture = makeReplacementFixture({ lastPath: true });
  const { offer } = replacementEvents(fixture);
  const context: ReplacementContext = {
    ...fixture.context,
    capabilities: [],
    modeledCoexistence: "guaranteed",
  };
  const execute = transitionReplacement(
    fixture.state,
    replacementEvent(fixture.state, offer, 1),
    context,
  );
  expect(execute).toMatchObject({
    result: "declined",
    reason: "CREATION_CONTINUITY_UNCONFIRMED",
    effects: [],
  });
  const model = { ...fixture.state, mode: "model" } as const;
  const simulated = transitionReplacement(
    model,
    replacementEvent(model, offer, 1),
    context,
  );
  expect(simulated).toMatchObject({
    result: "applied",
    reason: "CREATION_OFFERED",
    effects: [],
  });
});

test("a current independent credential does not fill an unobserved required context", () => {
  const fixture = makeReplacementFixture();
  const state = {
    ...fixture.state,
    requiredContexts: [...fixture.state.requiredContexts, "unobserved"],
  };
  const outcome = transitionReplacement(
    state,
    replacementEvent(state, replacementEvents(fixture).offer, 1),
    fixture.context,
  );
  expect(outcome.result).toBe("declined");
  expect(outcome.effects).toEqual([]);
});

test("verified authority does not substitute for required registration options or a device context", () => {
  for (const [lane, options] of [
    ["virtual-browser", "not-required"],
    ["server-only", "required"],
    ["storage-only", "required"],
  ] as const) {
    const fixture = makeReplacementFixture({ lane });
    const forms = replacementEvents(fixture);
    const device = {
      ...fixture.candidate.device,
      scope: { ...fixture.candidate.device.scope, uv: options },
    };
    const request = {
      ...forms.offer,
      candidate: { ...fixture.candidate, device },
    };
    const result = transitionReplacement(
      fixture.state,
      replacementEvent(fixture.state, request, 1),
      fixture.context,
    );
    expect(result.result).toBe("declined");
    expect(result.effects).toEqual([]);
  }
});

test("does not offer creation for a device tuple the configured proof verifier cannot assess", () => {
  const fixture = makeReplacementFixture();
  const { state, context } = fixture;
  const { offer } = replacementEvents(fixture);
  const { candidate } = offer;
  const { device } = candidate;
  for (const scope of [
    { ...device.scope, verifierBuild: "unapproved-build" },
    { ...device.scope, provider: null },
  ]) {
    const request = {
      ...offer,
      candidate: { ...candidate, device: { ...device, scope } },
    };
    const result = transitionReplacement(
      state,
      replacementEvent(state, request, 1),
      context,
    );
    expect(result).toMatchObject({
      result: "declined",
      reason: "CREATION_CONTINUITY_UNCONFIRMED",
      effects: [],
      state,
    });
  }
});

test("a consent replay or another account with the same event ID cannot reopen the prompt", () => {
  const { state, context, ...fixture } = makeReplacementFixture();
  const forms = replacementEvents({ state, context, ...fixture });
  const offered = transitionReplacement(
    state,
    replacementEvent(state, forms.offer, 1),
    context,
  );
  expect(offered.result).toBe("applied");
  const consent = replacementEvent(offered.state, forms.consent, 2);
  const first = transitionReplacement(offered.state, consent, context);
  expect(first.effects.map((effect) => effect.kind)).toEqual(["open-create"]);
  const { id, ...body } = consent;
  const retry = transitionReplacement(first.state, { ...body, id }, context);
  expect(retry.result).toBe("duplicate");
  expect(retry.effects).toEqual([]);
  const foreign = transitionReplacement(
    first.state,
    { ...consent, account: "different-account" },
    context,
  );
  expect(foreign.result).toBe("declined");
  expect(foreign.effects).toEqual([]);
  expect(first.state.credentials).toEqual(state.credentials);
});
