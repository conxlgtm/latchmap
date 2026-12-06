import { policyInstant } from "@latchmap/core/policy-history";
import type { PolicyBinding } from "@latchmap/core/policy-types";
import type {
  AttemptStage,
  CreationEvent,
  Effect,
  ReplacementAttempt,
  ReplacementContext,
  ReplacementEvent,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import {
  canOpenCreation,
  decline,
  findCredential,
  inCeremony,
  outcome,
  registrationDecision,
  sameDevice,
  sameKey,
  sameSubject,
  updateAttempt,
  updateCredential,
  type DraftTransition,
} from "./replacement-support.ts";

type Event = ReplacementEvent & CreationEvent;
type Closed = Extract<AttemptStage, { kind: "closed" }>;

function withStage(
  state: ReplacementState,
  attempt: ReplacementAttempt,
  stage: AttemptStage,
): ReplacementState {
  return updateAttempt(state, { ...attempt, stage });
}

function close(
  state: ReplacementState,
  attempt: ReplacementAttempt,
  cause: Closed["cause"],
  deviceCopy: Closed["deviceCopy"],
): ReplacementState {
  const { stage } = attempt;
  const ceremony =
    stage.kind === "create-issued" ||
    stage.kind === "device-created" ||
    stage.kind === "registration-verified" ||
    stage.kind === "registration-unresolved"
      ? stage.ceremony
      : undefined;
  return withStage(state, attempt, {
    kind: "closed",
    cause,
    deviceCopy,
    ...(ceremony === undefined ? {} : { ceremony }),
  });
}

function reconcile(attempt: ReplacementAttempt): Effect {
  return {
    kind: "reconcile-registration",
    op: attempt.id,
    subject: attempt.candidate.subject,
  };
}

function checkOpen(
  state: ReplacementState,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  at: string,
): { binding: PolicyBinding } | { reason: string } {
  const { source, authorizer, candidate } = attempt;
  if (candidate.rp !== state.rp || candidate.account !== state.account)
    return { reason: "CANDIDATE_SCOPE_MISMATCH" };
  if (
    !candidate.subject ||
    candidate.subject === source ||
    candidate.subject === authorizer ||
    findCredential(state, candidate.subject)
  )
    return { reason: "CANDIDATE_NOT_DISTINCT" };
  const sourceRow = findCredential(state, source);
  if (
    !sourceRow ||
    sourceRow.lifecycle !== "active" ||
    sourceRow.persistedAt === null ||
    !(policyInstant(sourceRow.persistedAt) <= policyInstant(at)) ||
    sourceRow.key?.alg == null ||
    !context.policy.document.sources.includes(sourceRow.key.alg)
  )
    return { reason: "SOURCE_NOT_ELIGIBLE" };
  const decision = registrationDecision(state, context, attempt, at);
  if (decision.verdict !== "allow" || decision.binding === null)
    return { reason: decision.reason };
  if (!canOpenCreation(state, context, attempt, at))
    return { reason: "CREATION_CONTINUITY_UNCONFIRMED" };
  return { binding: decision.binding };
}

function confirmRegistration(
  state: ReplacementState,
  event: Extract<Event, { kind: "registration-storage" }>,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage, candidate } = attempt;
  if (
    stage.kind !== "registration-verified" &&
    stage.kind !== "registration-unresolved"
  )
    return decline(state, "REGISTRATION_STORAGE_NOT_PENDING");
  if (event.transaction !== stage.transaction)
    return decline(state, "REGISTRATION_TRANSACTION_MISMATCH");
  if (event.outcome === "failed" || event.ownership === "other-owner") {
    return outcome(
      close(state, attempt, "failed", "recorded"),
      event.outcome === "failed"
        ? "REGISTRATION_STORAGE_FAILED"
        : "REGISTRATION_OWNERSHIP_UNSAFE",
    );
  }
  const unresolved = (reason: string) =>
    outcome(
      withStage(state, attempt, { ...stage, kind: "registration-unresolved" }),
      reason,
      [reconcile(attempt)],
      "unknown",
    );
  if (
    event.outcome === "unknown" ||
    event.ownership === "unknown" ||
    (stage.kind === "registration-unresolved" &&
      event.ownership !== "same-operation")
  )
    return unresolved("REGISTRATION_STORAGE_UNRESOLVED");
  if (!inCeremony(stage.ceremony, event.at))
    return unresolved("CREATION_EXPIRED");
  const authorizer = findCredential(state, attempt.authorizer);
  if (!authorizer) return unresolved("ENROLLMENT_AUTHORITY_NOT_USABLE");
  const decision = registrationDecision(
    state,
    context,
    attempt,
    event.at,
    stage.registration.assurance,
    stage.ceremony.binding,
  );
  if (decision.verdict !== "allow") return unresolved(decision.reason);
  const existing = findCredential(state, candidate.subject);
  if (existing) {
    if (
      event.ownership !== "same-operation" ||
      existing.enrollment?.op !== attempt.id ||
      existing.enrollment.transaction !== event.transaction ||
      !sameKey(candidate.key, existing.key) ||
      existing.persistedAt === null ||
      !inCeremony(stage.ceremony, existing.persistedAt) ||
      !(
        policyInstant(stage.registration.createdAt) <=
          policyInstant(existing.persistedAt) &&
        policyInstant(existing.persistedAt) <= policyInstant(event.at)
      )
    )
      return unresolved("REGISTRATION_ROW_CONFLICT");
    return outcome(
      existing.lifecycle === "pendingProof"
        ? withStage(state, attempt, { kind: "pending-proof" })
        : state,
      "REGISTRATION_ALREADY_RECORDED",
    );
  }

  const owner = {
    rp: candidate.rp,
    account: candidate.account,
    subject: candidate.subject,
  };
  const stored = updateCredential(state, {
    ...owner,
    key: stage.registration.key,
    device: candidate.device,
    lifecycle: "pendingProof",
    persistedAt: event.at,
    usable: "unknown",
    contexts: null,
    enrollment: { op: attempt.id, transaction: event.transaction },
    assurance: stage.registration.assurance,
    authority: {
      ...owner,
      complete: authorizer.authority.complete,
      links: [
        {
          rp: authorizer.rp,
          account: authorizer.account,
          subject: authorizer.subject,
          key: authorizer.key,
          at: event.at,
        },
        ...authorizer.authority.links,
      ],
    },
  });
  return outcome(
    withStage(stored, attempt, { kind: "pending-proof" }),
    "REGISTRATION_STORED_PENDING",
    [{ kind: "stored-pending", op: attempt.id, subject: candidate.subject }],
  );
}

export function createTransition(
  state: ReplacementState,
  event: Event,
  context: ReplacementContext,
): DraftTransition {
  if (event.kind === "offer") {
    if (state.attempts.some((attempt) => attempt.id === event.op))
      return decline(state, "OPERATION_REUSED");
    if (state.attempts.some((attempt) => attempt.stage.kind !== "closed"))
      return decline(state, "ATTEMPT_ALREADY_LIVE");
    const attempt: ReplacementAttempt = {
      id: event.op,
      source: event.source,
      authorizer: event.authorizer,
      candidate: event.candidate,
      stage: { kind: "offered" },
    };
    const open = checkOpen(state, context, attempt, event.at);
    if ("reason" in open) return decline(state, open.reason);
    return outcome(updateAttempt(state, attempt), "CREATION_OFFERED");
  }

  const attempt = state.attempts.find((row) => row.id === event.op);
  if (!attempt) return decline(state, "ATTEMPT_NOT_FOUND");
  const { stage, candidate } = attempt;
  if (candidate.rp !== state.rp || candidate.account !== state.account)
    return decline(state, "CANDIDATE_SCOPE_MISMATCH");
  switch (event.kind) {
    case "defer":
    case "cancel":
    case "supersede": {
      if (stage.kind === "closed") return decline(state, "ATTEMPT_CLOSED");
      if (stage.kind === "proof-verified" || stage.kind === "proof-unresolved")
        return decline(state, "PROOF_STORAGE_IN_FLIGHT");
      if (stage.kind === "retirement-unresolved")
        return decline(state, "RETIREMENT_STORAGE_IN_FLIGHT");
      const cause =
        event.kind === "defer"
          ? "deferred"
          : event.kind === "cancel"
            ? "cancelled"
            : "superseded";
      const copy =
        stage.kind === "offered"
          ? "none"
          : stage.kind === "create-issued"
            ? "possible"
            : "recorded";
      const effects =
        stage.kind === "registration-verified" ||
        stage.kind === "registration-unresolved"
          ? [reconcile(attempt)]
          : [];
      return outcome(
        close(state, attempt, cause, copy),
        "ATTEMPT_CLOSED",
        effects,
      );
    }
    case "consent-create": {
      if (stage.kind !== "offered")
        return decline(state, "ATTEMPT_NOT_OFFERED");
      if (!(policyInstant(event.at) < policyInstant(event.expiresAt)))
        return decline(state, "INVALID_CREATION_EXPIRY");
      const open = checkOpen(state, context, attempt, event.at);
      if ("reason" in open) return decline(state, open.reason);
      const ceremony = {
        challenge: event.challenge,
        issuedAt: event.at,
        expiresAt: event.expiresAt,
        binding: open.binding,
      };
      return outcome(
        withStage(state, attempt, { kind: "create-issued", ceremony }),
        "CREATION_ISSUED",
        [
          {
            kind: "open-create",
            op: event.op,
            subject: candidate.subject,
            challenge: event.challenge,
          },
        ],
      );
    }
    case "device-created": {
      const ceremony =
        stage.kind === "create-issued" || stage.kind === "closed"
          ? stage.ceremony
          : undefined;
      if (
        !ceremony ||
        event.challenge !== ceremony.challenge ||
        event.subject !== candidate.subject
      )
        return decline(state, "CREATION_BINDING_MISMATCH");
      if (stage.kind === "closed")
        return outcome(
          state,
          "LATE_DEVICE_CREATION",
          [reconcile(attempt)],
          "unknown",
        );
      if (!inCeremony(ceremony, event.at))
        return outcome(
          close(state, attempt, "failed", "possible"),
          "CREATION_EXPIRED",
          [reconcile(attempt)],
          "unknown",
        );
      return outcome(
        withStage(state, attempt, {
          kind: "device-created",
          ceremony,
          createdAt: event.at,
        }),
        "DEVICE_CREATION_RECORDED",
      );
    }
    case "verify-registration": {
      if (stage.kind !== "device-created")
        return decline(state, "DEVICE_CREATION_REQUIRED");
      const { ceremony, createdAt } = stage;
      if (
        event.challenge !== ceremony.challenge ||
        !sameKey(candidate.key, event.key) ||
        !sameDevice(candidate.device, event.device) ||
        !sameSubject(candidate, event.assurance)
      )
        return decline(state, "CREATION_BINDING_MISMATCH");
      if (!inCeremony(ceremony, event.at))
        return outcome(
          close(state, attempt, "failed", "recorded"),
          "CREATION_EXPIRED",
          [reconcile(attempt)],
          "unknown",
        );
      const verifiedAt = event.assurance.at;
      if (
        verifiedAt === null ||
        !inCeremony(ceremony, verifiedAt) ||
        policyInstant(verifiedAt) < policyInstant(createdAt) ||
        policyInstant(verifiedAt) > policyInstant(event.at)
      )
        return decline(state, "REGISTRATION_TIME_MISMATCH");
      if (findCredential(state, candidate.subject))
        return decline(state, "REGISTRATION_ROW_CONFLICT");
      const decision = registrationDecision(
        state,
        context,
        attempt,
        event.at,
        event.assurance,
        ceremony.binding,
      );
      if (decision.verdict !== "allow") return decline(state, decision.reason);
      return outcome(
        withStage(state, attempt, {
          kind: "registration-verified",
          ceremony,
          registration: {
            key: event.key,
            assurance: event.assurance,
            createdAt,
          },
          transaction: event.transaction,
        }),
        "REGISTRATION_VERIFIED",
        [
          {
            kind: "request-registration-storage",
            op: event.op,
            subject: candidate.subject,
            transaction: event.transaction,
          },
        ],
      );
    }
    case "registration-storage":
      return confirmRegistration(state, event, context, attempt);
  }
}
