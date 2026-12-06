import { policyInstant } from "@latchmap/core/policy-history";
import type {
  ReplacementContext,
  ReplacementEvent,
  ReplacementState,
  TransitionResult,
} from "@latchmap/core/replacement-types";
import { createTransition } from "./replacement-creation.ts";
import { finishTransition } from "./replacement-finish.ts";
import type { DraftTransition } from "./replacement-support.ts";

const alias = /^[A-Za-z0-9_-]{1,96}$/;

function eventShape(event: ReplacementEvent): string {
  return JSON.stringify(event, (_name, item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return item;
    const entries: [string, unknown][] = Object.entries(item);
    // A retry can use a different JSON member order.
    return Object.fromEntries(
      entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

function withheld(
  state: ReplacementState,
  reason: string,
  result: "declined" | "duplicate" = "declined",
): TransitionResult {
  return { state, reason, result, effects: [] };
}

function reservedToken(
  state: ReplacementState,
  event: ReplacementEvent,
): string | null {
  switch (event.kind) {
    case "consent-create":
    case "issue-proof":
      return event.challenge;
    case "verify-registration":
    case "verify-proof":
      return event.transaction;
    case "retire": {
      const stage = state.attempts.find(
        (attempt) => attempt.id === event.op,
      )?.stage;
      return stage?.kind === "retirement-unresolved" &&
        stage.transaction === event.transaction
        ? null
        : event.transaction;
    }
    default:
      return null;
  }
}

function advance(
  state: ReplacementState,
  event: ReplacementEvent,
  context: ReplacementContext,
): DraftTransition {
  switch (event.kind) {
    case "offer":
    case "verify-registration":
      // The caller retains its event. The attempt retains a separate snapshot.
      return createTransition(state, structuredClone(event), context);
    case "defer":
    case "cancel":
    case "supersede":
    case "consent-create":
    case "device-created":
    case "registration-storage":
      return createTransition(state, event, context);
    case "verify-proof":
      return finishTransition(state, structuredClone(event), context);
    case "issue-proof":
    case "proof-storage":
    case "retire":
    case "record-loss":
    case "review-recovery":
      return finishTransition(state, event, context);
  }
}

/** Apply a verified synthetic event. Callers own the clock, trust anchor, and external effects. */
export function transitionReplacement(
  state: ReplacementState,
  event: ReplacementEvent,
  context: ReplacementContext,
): TransitionResult {
  if (event.rp !== state.rp || event.account !== state.account)
    return withheld(state, "EVENT_OWNER_MISMATCH");
  if (!alias.test(event.id) || ("op" in event && !alias.test(event.op)))
    return withheld(state, "INVALID_EVENT_ALIAS");
  const shape = eventShape(event);
  const prior = state.receipts.find((receipt) => receipt.event === event.id);
  if (prior)
    return prior.shape === shape
      ? withheld(state, "EVENT_ALREADY_RECORDED", "duplicate")
      : withheld(state, "EVENT_ID_REUSED");
  if (
    !Number.isSafeInteger(state.version) ||
    state.version < 0 ||
    event.version !== state.version
  )
    return withheld(state, "STALE_STATE_VERSION");
  if (state.version === Number.MAX_SAFE_INTEGER)
    return withheld(state, "STATE_VERSION_EXHAUSTED");
  const at = policyInstant(event.at);
  const previous = policyInstant(state.asOf);
  if (!Number.isFinite(at) || !Number.isFinite(previous))
    return withheld(state, "INVALID_EVENT_TIME");
  if (at < previous) return withheld(state, "EVENT_BEFORE_STATE");
  const token = reservedToken(state, event);
  if (
    token !== null &&
    (!alias.test(token) || state.usedTokens.includes(token))
  )
    return withheld(state, "INVALID_OR_REUSED_TOKEN");

  const next = advance(state, event, context);
  if (next.result === "declined" || next.result === "duplicate")
    return withheld(state, next.reason, next.result);
  const { rp, account, mode: basis } = state;
  return {
    result: next.result,
    reason: next.reason,
    state: {
      ...next.state,
      version: state.version + 1,
      asOf: event.at,
      receipts: [...state.receipts, { event: event.id, shape }],
      usedTokens:
        token === null ? state.usedTokens : [...state.usedTokens, token],
    },
    effects: next.effects.map((effect) => ({ ...effect, rp, account, basis })),
  };
}
