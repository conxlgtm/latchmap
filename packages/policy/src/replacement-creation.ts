import { policyInstant } from "@latchmap/core/policy-history";
import type { PolicyBinding } from "@latchmap/core/policy-types";
import type {
  AttemptStage,
  CreationEvent,
  Effect,
  ReplacementAttempt,
  ReplacementContext,
  ReplacementCredential,
  ReplacementEvent,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import {
  canOpenCreation,
  decline,
  findCredential,
  grantMatchesReceipt,
  inCeremony,
  mayBeRetired,
  outcome,
  registrationDecision,
  requestedUV,
  sameDevice,
  sameEnrollment,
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
    stage.kind === "registration-writing" ||
    stage.kind === "registration-unresolved" ||
    stage.kind === "registration-committed"
      ? stage.ceremony
      : undefined;
  return withStage(state, attempt, {
    kind: "closed",
    cause,
    deviceCopy,
    ...(ceremony === undefined ? {} : { ceremony }),
  });
}

function reconcile(attempt: ReplacementAttempt, transaction: string): Effect {
  return {
    kind: "reconcile-registration",
    op: attempt.id,
    subject: attempt.candidate.subject,
    transaction,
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
    mayBeRetired(state, source) ||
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

function authorizeRegistration(
  state: ReplacementState,
  event: Extract<Event, { kind: "authorize-registration-storage" }>,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage, candidate } = attempt;
  if (stage.kind !== "registration-verified")
    return decline(state, "REGISTRATION_NOT_READY_TO_WRITE");
  if (event.transaction !== stage.transaction)
    return decline(state, "REGISTRATION_TRANSACTION_MISMATCH");
  if (!inCeremony(stage.ceremony, event.at))
    return outcome(
      close(state, attempt, "failed", "recorded"),
      "CREATION_EXPIRED",
    );
  const { registration } = stage;
  if (
    findCredential(state, candidate.subject) ||
    state.credentials.some(
      (row) => row.enrollment?.keyIdentity === registration.keyIdentity,
    )
  )
    return decline(state, "REGISTRATION_ROW_CONFLICT");
  const authorizer = findCredential(state, attempt.authorizer);
  if (!authorizer) return decline(state, "ENROLLMENT_AUTHORITY_NOT_USABLE");
  const decision = registrationDecision(state, context, attempt, event.at, {
    assurance: registration.assurance,
    ceremony: stage.ceremony,
  });
  if (decision.verdict !== "allow" || decision.binding === null)
    return decline(state, decision.reason);
  const grant = { decidedAt: event.at, binding: decision.binding };
  const enrollment = {
    op: attempt.id,
    transaction: stage.transaction,
    keyIdentity: registration.keyIdentity,
    authority: {
      rp: candidate.rp,
      account: candidate.account,
      subject: candidate.subject,
      complete: authorizer.authority.complete,
      links: [
        {
          rp: authorizer.rp,
          account: authorizer.account,
          subject: authorizer.subject,
          key: authorizer.key,
          at: grant.decidedAt,
        },
        ...authorizer.authority.links,
      ],
    },
  };
  return outcome(
    updateAttempt(state, {
      ...attempt,
      enrollment,
      stage: { ...stage, kind: "registration-writing", grant },
    }),
    "REGISTRATION_STORAGE_AUTHORIZED",
    [
      {
        kind: "write-registration",
        op: event.op,
        subject: candidate.subject,
        transaction: event.transaction,
        grant,
      },
    ],
  );
}

function applyEarlierDeviceLoss(
  state: ReplacementState,
  row: ReplacementCredential,
  loss: ReplacementAttempt["deviceLoss"],
  committed: number,
): ReplacementState {
  if (!loss) return state;
  const observed = policyInstant(loss.at);
  if (row.lossAt !== undefined && policyInstant(row.lossAt) >= observed)
    return state;
  if (
    row.lifecycle === "active" &&
    row.usable === "yes" &&
    row.assurance.at !== null &&
    policyInstant(row.assurance.at) > Math.max(committed, observed)
  )
    return state;
  return updateCredential(state, {
    ...row,
    usable: loss.usable,
    lossAt: loss.at,
  });
}

function confirmRegistration(
  state: ReplacementState,
  event: Extract<Event, { kind: "registration-storage" }>,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage, candidate, enrollment, deviceLoss } = attempt;
  if (
    (stage.kind !== "registration-writing" &&
      stage.kind !== "registration-unresolved" &&
      stage.kind !== "registration-committed") ||
    !enrollment
  )
    return decline(state, "REGISTRATION_STORAGE_NOT_PENDING");
  if (event.transaction !== stage.transaction)
    return decline(state, "REGISTRATION_TRANSACTION_MISMATCH");
  if (!grantMatchesReceipt(stage.grant, event))
    return decline(state, "REGISTRATION_RECEIPT_TIME_MISMATCH");
  if (
    stage.kind === "registration-committed" &&
    (event.outcome !== "confirmed" || event.ownership === "other-owner")
  )
    return decline(state, "REGISTRATION_COMMIT_ALREADY_CONFIRMED");
  if (event.outcome === "failed" || event.ownership === "other-owner") {
    return outcome(
      close(state, attempt, stage.stopped ?? "failed", "recorded"),
      event.outcome === "failed"
        ? "REGISTRATION_STORAGE_FAILED"
        : "REGISTRATION_OWNERSHIP_UNSAFE",
    );
  }
  const unresolved = (
    reason: string,
    kind: "registration-unresolved" | "registration-committed",
  ) =>
    outcome(
      stage.kind === kind
        ? state
        : withStage(state, attempt, {
            ...stage,
            kind,
          }),
      reason,
      stage.kind === "registration-writing" && !stage.stopped
        ? [reconcile(attempt, stage.transaction)]
        : [],
      "unknown",
    );
  if (
    event.outcome !== "confirmed" ||
    event.ownership === "unknown" ||
    (stage.kind === "registration-unresolved" &&
      event.ownership !== "same-operation")
  )
    return unresolved(
      "REGISTRATION_STORAGE_UNRESOLVED",
      stage.kind === "registration-committed"
        ? stage.kind
        : "registration-unresolved",
    );
  const { committedAt } = event;
  const committed = policyInstant(committedAt);
  const existing =
    findCredential(state, candidate.subject) ??
    state.credentials.find(
      (row) =>
        row.enrollment?.keyIdentity === enrollment.keyIdentity ||
        (row.enrollment?.op === enrollment.op &&
          row.enrollment.transaction === enrollment.transaction),
    );
  if (
    existing &&
    (!sameSubject(candidate, existing) ||
      event.ownership !== "same-operation" ||
      !sameEnrollment(existing, attempt) ||
      !sameKey(stage.registration.key, existing.key) ||
      existing.device === null ||
      !sameDevice(candidate.device, existing.device) ||
      existing.persistedAt === null ||
      policyInstant(existing.persistedAt) !== committed)
  )
    return unresolved("REGISTRATION_ROW_CONFLICT", "registration-committed");
  if (
    existing?.lifecycle === "unknown" ||
    (!existing && stage.kind === "registration-committed")
  )
    return unresolved(
      "REGISTRATION_CURRENT_ROW_UNCONFIRMED",
      "registration-committed",
    );
  const { op, transaction, keyIdentity, authority } = enrollment;
  const stored = existing
    ? applyEarlierDeviceLoss(state, existing, deviceLoss, committed)
    : updateCredential(state, {
        rp: candidate.rp,
        account: candidate.account,
        subject: candidate.subject,
        key: stage.registration.key,
        device: candidate.device,
        lifecycle: "pendingProof",
        persistedAt: committedAt,
        usable: deviceLoss?.usable ?? "unknown",
        ...(deviceLoss === undefined ? {} : { lossAt: deviceLoss.at }),
        contexts: null,
        enrollment: { op, transaction, keyIdentity },
        assurance: stage.registration.assurance,
        authority,
      });
  const next =
    stage.stopped || (existing && existing.lifecycle !== "pendingProof")
      ? close(stored, attempt, stage.stopped ?? "superseded", "recorded")
      : withStage(stored, attempt, { kind: "pending-proof" });
  if (existing) return outcome(next, "REGISTRATION_ALREADY_RECORDED");
  return outcome(next, "REGISTRATION_STORED_PENDING", [
    { kind: "stored-pending", op, subject: candidate.subject, committedAt },
  ]);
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
      if (stage.kind === "proof-writing" || stage.kind === "proof-unresolved")
        return decline(state, "PROOF_STORAGE_IN_FLIGHT");
      if (stage.kind === "proof-committed")
        return decline(state, "PROOF_COMMITTED_STATE_UNCONFIRMED");
      if (
        stage.kind === "retirement-writing" ||
        stage.kind === "retirement-unresolved"
      )
        return decline(state, "RETIREMENT_STORAGE_IN_FLIGHT");
      const cause =
        event.kind === "defer"
          ? "deferred"
          : event.kind === "cancel"
            ? "cancelled"
            : "superseded";
      if (
        stage.kind === "registration-writing" ||
        stage.kind === "registration-unresolved" ||
        stage.kind === "registration-committed"
      ) {
        if (stage.stopped) return decline(state, "ATTEMPT_ALREADY_STOPPED");
        return outcome(
          withStage(state, attempt, { ...stage, stopped: cause }),
          "ATTEMPT_STOPPED",
          stage.kind === "registration-writing"
            ? [reconcile(attempt, stage.transaction)]
            : [],
        );
      }
      const copy =
        stage.kind === "offered"
          ? "none"
          : stage.kind === "create-issued"
            ? "possible"
            : "recorded";
      return outcome(close(state, attempt, cause, copy), "ATTEMPT_CLOSED");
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
        uvRequired: requestedUV(candidate.device),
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
        return stage.deviceCopy === "possible"
          ? outcome(
              withStage(state, attempt, { ...stage, deviceCopy: "recorded" }),
              "LATE_DEVICE_CREATION",
            )
          : decline(state, "DEVICE_CREATION_ALREADY_RECORDED");
      if (!inCeremony(ceremony, event.at))
        return outcome(
          close(state, attempt, "failed", "recorded"),
          "CREATION_EXPIRED",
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
      const decision = registrationDecision(state, context, attempt, event.at, {
        assurance: event.assurance,
        ceremony,
      });
      if (decision.verdict !== "allow") return decline(state, decision.reason);
      return outcome(
        withStage(state, attempt, {
          kind: "registration-verified",
          ceremony,
          registration: {
            key: event.key,
            keyIdentity: event.keyIdentity,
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
    case "authorize-registration-storage":
      return authorizeRegistration(state, event, context, attempt);
    case "registration-storage":
      return confirmRegistration(state, event, attempt);
  }
}
