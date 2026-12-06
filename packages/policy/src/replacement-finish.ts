import { policyInstant } from "@latchmap/core/policy-history";
import type { PolicyAssurance } from "@latchmap/core/policy-types";
import type {
  AttemptStage,
  Availability,
  Ceremony,
  CompletionEvent,
  ReplacementAttempt,
  ReplacementContext,
  ReplacementCredential,
  ReplacementEvent,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import {
  continuesWithout,
  credentialIdentity,
  credentialView,
  decidePath,
  decline,
  deviceEnvironment,
  findCredential,
  findStoredCredential,
  grantMatchesReceipt,
  inCeremony,
  mayBeRetired,
  outcome,
  requestedUV,
  sameDevice,
  sameEnrollment,
  sameEnrollmentIdentity,
  sameKey,
  sameSubject,
  updateAttempt,
  updateCredential,
  type DraftTransition,
} from "./replacement-support.ts";

type EventOf<K extends CompletionEvent["kind"]> = Extract<
  ReplacementEvent,
  { kind: K }
>;

function ownedTarget(state: ReplacementState, attempt: ReplacementAttempt) {
  const row = findStoredCredential(state, attempt.candidate.subject);
  if (
    !row ||
    !sameEnrollment(row, attempt) ||
    !sameKey(row.key, attempt.candidate.key) ||
    !row.device ||
    !sameDevice(row.device, attempt.candidate.device)
  )
    return undefined;
  return row;
}

function hasObservedReachability(
  state: ReplacementState,
  context: ReplacementContext,
  row: ReplacementCredential,
): boolean {
  if (!row.device) return false;
  const environment = deviceEnvironment(
    row.device,
    state.mode,
    context.verifier,
  );
  return environment !== null && row.contexts?.includes(environment) === true;
}

function canActAsAuthorizer(
  state: ReplacementState,
  context: ReplacementContext,
  row: ReplacementCredential,
): boolean {
  return (
    row.usable === "yes" &&
    row.keyIdentity !== null &&
    row.persistedAt !== null &&
    row.assurance.at !== null &&
    policyInstant(row.persistedAt) < policyInstant(row.assurance.at) &&
    !mayBeRetired(state, row.subject) &&
    hasObservedReachability(state, context, row)
  );
}

function proofAuthorityIssue(
  state: ReplacementState,
  context: ReplacementContext,
  target: string,
  subject: string,
  at: string,
): string | null {
  const authorizer = findCredential(state, subject);
  if (
    !authorizer ||
    authorizer.subject === target ||
    !canActAsAuthorizer(state, context, authorizer)
  )
    return "PROOF_AUTHORIZER_UNAVAILABLE";
  const decision = decidePath(state, context, authorizer, "authenticate", at);
  if (decision.verdict !== "allow")
    return `PROOF_AUTHORIZER_${decision.reason}`;
  return decision.binding?.historyHead != null &&
    authorizer.assurance.independent !== true
    ? "PROOF_AUTHORIZER_NOT_INDEPENDENT"
    : null;
}

function checkedProofIssue(
  state: ReplacementState,
  context: ReplacementContext,
  authorizer: string,
  row: ReplacementCredential,
  assurance: PolicyAssurance,
  ceremony: Ceremony,
  at: string,
): string | null {
  if (ceremony.uvRequired === true && assurance.uv !== true)
    return "PROOF_UV_REQUIRED";
  const authorityIssue = proofAuthorityIssue(
    state,
    context,
    row.subject,
    authorizer,
    at,
  );
  if (authorityIssue) return authorityIssue;
  const decision = decidePath(
    state,
    context,
    { ...row, assurance },
    "proof",
    at,
    {
      use: { kind: "resumed", binding: ceremony.binding },
    },
  );
  return decision.verdict === "allow" ? null : decision.reason;
}

function issueProof(
  state: ReplacementState,
  event: EventOf<"issue-proof">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  row: ReplacementCredential,
): DraftTransition {
  const { stage } = attempt;
  if (
    stage.kind !== "pending-proof" &&
    stage.kind !== "proof-issued" &&
    !(
      stage.kind === "closed" &&
      (stage.cause === "cancelled" ||
        stage.cause === "deferred" ||
        stage.cause === "superseded") &&
      stage.deviceCopy === "recorded"
    )
  )
    return decline(state, "PROOF_NOT_READY");
  if (
    stage.kind === "closed" &&
    state.attempts.some((other) => other.stage.kind !== "closed")
  )
    return decline(state, "ATTEMPT_ALREADY_LIVE");
  if (!(policyInstant(event.at) < policyInstant(event.expiresAt)))
    return decline(state, "INVALID_PROOF_WINDOW");
  if (
    deviceEnvironment(
      attempt.candidate.device,
      state.mode,
      context.verifier,
    ) === null
  )
    return decline(state, "MISSING_PROOF_ENVIRONMENT");
  const authorizer = event.authorizer ?? attempt.authorizer;
  const authorityIssue = proofAuthorityIssue(
    state,
    context,
    row.subject,
    authorizer,
    event.at,
  );
  if (authorityIssue) return decline(state, authorityIssue);

  const uvRequired = requestedUV(attempt.candidate.device);
  const decision = decidePath(state, context, row, "proof", event.at, {
    proofOptions: { uvRequired },
  });
  if (decision.verdict !== "allow" || !decision.binding)
    return decline(state, decision.reason);
  const ceremony = {
    challenge: event.challenge,
    issuedAt: event.at,
    expiresAt: event.expiresAt,
    uvRequired,
    binding: decision.binding,
  };
  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: { kind: "proof-issued", ceremony, authorizer },
    }),
    "PROOF_REQUESTED",
    [
      {
        kind: "request-proof",
        op: attempt.id,
        subject: row.subject,
        challenge: event.challenge,
      },
    ],
  );
}

function hasWitnessTime(
  assurance: PolicyAssurance,
): assurance is PolicyAssurance & { readonly at: string } {
  return assurance.at !== null;
}

function verifyProof(
  state: ReplacementState,
  event: EventOf<"verify-proof">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  row: ReplacementCredential,
): DraftTransition {
  const { stage } = attempt;
  if (
    stage.kind !== "proof-issued" ||
    event.challenge !== stage.ceremony.challenge ||
    !inCeremony(stage.ceremony, event.at) ||
    !sameKey(row.key, event.key) ||
    event.keyIdentity !== row.keyIdentity ||
    !sameDevice(attempt.candidate.device, event.device) ||
    !sameSubject(row, event.assurance)
  )
    return decline(state, "PROOF_SCOPE_MISMATCH");
  const { assurance } = event;
  if (
    !hasWitnessTime(assurance) ||
    row.persistedAt === null ||
    !inCeremony(stage.ceremony, assurance.at) ||
    !(
      policyInstant(assurance.at) > policyInstant(row.persistedAt) &&
      policyInstant(assurance.at) <= policyInstant(event.at)
    )
  )
    return decline(state, "PROOF_NOT_FRESH_AFTER_PERSISTENCE");
  const environment = deviceEnvironment(
    attempt.candidate.device,
    state.mode,
    context.verifier,
  );
  if (environment === null) return decline(state, "MISSING_PROOF_ENVIRONMENT");
  const issue = checkedProofIssue(
    state,
    context,
    stage.authorizer,
    row,
    assurance,
    stage.ceremony,
    event.at,
  );
  if (issue) return decline(state, issue);

  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: {
        kind: "proof-verified",
        ceremony: stage.ceremony,
        authorizer: stage.authorizer,
        assurance,
        transaction: event.transaction,
        keyIdentity: event.keyIdentity,
        environment,
      },
    }),
    "PROOF_VERIFIED",
    [
      {
        kind: "request-proof-storage",
        op: attempt.id,
        subject: row.subject,
        transaction: event.transaction,
      },
    ],
  );
}

function authorizeProofStorage(
  state: ReplacementState,
  event: EventOf<"authorize-proof-storage">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  row: ReplacementCredential,
): DraftTransition {
  const { stage } = attempt;
  if (
    stage.kind !== "proof-verified" ||
    event.transaction !== stage.transaction
  )
    return decline(state, "PROOF_TRANSACTION_MISMATCH");
  if (
    stage.keyIdentity !== row.keyIdentity ||
    deviceEnvironment(
      attempt.candidate.device,
      state.mode,
      context.verifier,
    ) !== stage.environment
  )
    return decline(state, "PROOF_SCOPE_MISMATCH");
  const { ceremony, assurance } = stage;
  if (
    !inCeremony(ceremony, event.at) ||
    !inCeremony(ceremony, assurance.at) ||
    row.persistedAt === null ||
    !(policyInstant(row.persistedAt) < policyInstant(assurance.at))
  )
    return decline(state, "PROOF_NOT_FRESH_AFTER_PERSISTENCE");
  const issue = checkedProofIssue(
    state,
    context,
    stage.authorizer,
    row,
    assurance,
    ceremony,
    event.at,
  );
  if (issue) return decline(state, issue);

  const grant = { decidedAt: event.at, binding: ceremony.binding };
  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: { ...stage, kind: "proof-writing", grant },
    }),
    "PROOF_STORAGE_AUTHORIZED",
    [
      {
        kind: "write-proof",
        op: attempt.id,
        subject: row.subject,
        transaction: stage.transaction,
        grant,
      },
    ],
  );
}

function finishProofStorage(
  state: ReplacementState,
  event: EventOf<"proof-storage">,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage } = attempt;
  if (
    (stage.kind !== "proof-writing" &&
      stage.kind !== "proof-unresolved" &&
      stage.kind !== "proof-committed") ||
    event.transaction !== stage.transaction ||
    !grantMatchesReceipt(stage.grant, event)
  )
    return decline(state, "PROOF_TRANSACTION_MISMATCH");
  if (stage.kind === "proof-committed" && event.outcome !== "confirmed")
    return decline(state, "PROOF_COMMIT_ALREADY_CONFIRMED");
  // The receipt answers what was written. Only a matched current row can answer what still exists.
  const current =
    event.outcome === "unknown" ? undefined : ownedTarget(state, attempt);
  const row =
    current &&
    current.keyIdentity === stage.keyIdentity &&
    current.persistedAt !== null &&
    policyInstant(current.persistedAt) < policyInstant(stage.assurance.at)
      ? credentialView(state, current)
      : undefined;
  if (event.outcome === "failed") {
    const settled: AttemptStage =
      !row || row.lifecycle === "pendingProof" || row.lifecycle === "unknown"
        ? { kind: "pending-proof" }
        : { kind: "closed", cause: "superseded", deviceCopy: "recorded" };
    return outcome(
      updateAttempt(state, { ...attempt, stage: settled }),
      "PROOF_STORAGE_FAILED",
    );
  }
  if (
    event.outcome === "unknown" ||
    !row ||
    row.lifecycle === "unknown" ||
    (stage.kind === "proof-committed" && row.lifecycle === "pendingProof")
  ) {
    const kind =
      event.outcome === "confirmed" ? "proof-committed" : "proof-unresolved";
    const reason =
      kind === "proof-committed"
        ? "PROOF_COMMITTED_STATE_UNCONFIRMED"
        : "PROOF_STORAGE_UNKNOWN";
    if (stage.kind === kind) return outcome(state, reason, [], "unknown");
    return outcome(
      updateAttempt(state, {
        ...attempt,
        stage: { ...stage, kind },
      }),
      reason,
      [
        {
          kind: "reconcile-proof",
          op: attempt.id,
          subject: attempt.candidate.subject,
          transaction: stage.transaction,
        },
      ],
      "unknown",
    );
  }
  if (row.lifecycle !== "pendingProof") {
    const settled: AttemptStage =
      row.lifecycle === "active"
        ? { kind: "proved" }
        : { kind: "closed", cause: "superseded", deviceCopy: "recorded" };
    const observed =
      row.lifecycle === "active" && row !== current
        ? updateCredential(state, row)
        : state;
    return outcome(
      updateAttempt(observed, { ...attempt, stage: settled }),
      row.lifecycle === "active"
        ? "PROOF_ALREADY_RECORDED"
        : "PROOF_STORED_TARGET_INACTIVE",
    );
  }
  const { assurance, environment } = stage;

  // A storage result cannot erase a later observation of device loss.
  const reachable =
    row.lossAt === undefined ||
    policyInstant(row.lossAt) < policyInstant(assurance.at);
  const active = updateCredential(state, {
    ...row,
    lifecycle: "active",
    assurance,
    ...(reachable ? { usable: "yes", contexts: [environment] } : {}),
  });
  return outcome(
    updateAttempt(active, { ...attempt, stage: { kind: "proved" } }),
    "PROOF_STORED",
    [
      {
        kind: "activated",
        op: attempt.id,
        subject: row.subject,
        committedAt: event.committedAt,
      },
    ],
  );
}

function retire(
  state: ReplacementState,
  event: EventOf<"retire">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
): DraftTransition {
  if (!event.consented || event.source !== attempt.source)
    return decline(state, "RETIREMENT_SCOPE_OR_CONSENT_MISMATCH");
  if (attempt.stage.kind !== "proved")
    return decline(state, "RETIREMENT_NOT_READY");
  if (mayBeRetired(state, event.source))
    return decline(state, "RETIREMENT_ALREADY_UNRESOLVED");

  const storedReplacement = ownedTarget(state, attempt);
  const replacement =
    storedReplacement && credentialView(state, storedReplacement);
  if (replacement && mayBeRetired(state, replacement.subject))
    return decline(state, "RETIREMENT_REPLACEMENT_UNRESOLVED");
  const source = findCredential(state, event.source);
  const authorizer = findCredential(state, event.authorizer);
  if (
    !source ||
    source.keyIdentity === null ||
    source.persistedAt === null ||
    !(policyInstant(source.persistedAt) <= policyInstant(event.at))
  )
    return decline(state, "RETIREMENT_SOURCE_UNAVAILABLE");
  if (
    !authorizer ||
    authorizer.subject === source.subject ||
    authorizer.subject === attempt.candidate.subject ||
    authorizer.assurance.independent !== true ||
    !canActAsAuthorizer(state, context, authorizer)
  )
    return decline(state, "RETIREMENT_AUTHORIZER_NOT_INDEPENDENT");
  const decision = decidePath(state, context, source, "retire", event.at, {
    authorizer,
    retirement: {
      consented: event.consented,
      continuity: continuesWithout(state, context, source.subject, event.at)
        ? "confirmed"
        : "failed",
      replacement: replacement ?? null,
    },
  });
  if (decision.verdict !== "allow" || !decision.binding)
    return decline(state, decision.reason);
  const grant = { decidedAt: event.at, binding: decision.binding };
  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: {
        kind: "retirement-writing",
        source: event.source,
        sourceIdentity: {
          key: source.key,
          keyIdentity: source.keyIdentity,
          persistedAt: source.persistedAt,
          ...(source.enrollment === undefined
            ? {}
            : { enrollment: source.enrollment }),
        },
        authorizer: event.authorizer,
        transaction: event.transaction,
        grant,
      },
    }),
    "RETIREMENT_STORAGE_AUTHORIZED",
    [
      {
        kind: "write-retirement",
        op: attempt.id,
        subject: source.subject,
        transaction: event.transaction,
        grant,
      },
    ],
  );
}

function finishRetirementStorage(
  state: ReplacementState,
  event: EventOf<"retirement-storage">,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage } = attempt;
  if (
    (stage.kind !== "retirement-writing" &&
      stage.kind !== "retirement-unresolved") ||
    event.transaction !== stage.transaction ||
    !grantMatchesReceipt(stage.grant, event)
  )
    return decline(state, "RETIREMENT_TRANSACTION_MISMATCH");
  if (event.outcome !== "confirmed") {
    if (event.outcome === "failed")
      return outcome(
        updateAttempt(state, { ...attempt, stage: { kind: "proved" } }),
        "RETIREMENT_STORAGE_FAILED",
      );
    if (stage.kind === "retirement-unresolved")
      return outcome(state, "RETIREMENT_STORAGE_UNKNOWN", [], "unknown");
    return outcome(
      updateAttempt(state, {
        ...attempt,
        stage: { ...stage, kind: "retirement-unresolved" },
      }),
      "RETIREMENT_STORAGE_UNKNOWN",
      [
        {
          kind: "reconcile-retirement",
          op: attempt.id,
          subject: stage.source,
          transaction: stage.transaction,
        },
      ],
      "unknown",
    );
  }
  const source = findStoredCredential(state, stage.source);
  const retired =
    source?.lifecycle === "active" &&
    credentialIdentity(source, stage.sourceIdentity) === "same"
      ? updateCredential(state, { ...source, lifecycle: "retired" })
      : state;
  return outcome(
    updateAttempt(retired, {
      ...attempt,
      stage: {
        kind: "closed",
        cause: "retired",
        deviceCopy: "recorded",
        sourceIdentity: stage.sourceIdentity,
        committedAt: event.committedAt,
      },
    }),
    "RETIREMENT_STORED",
    [
      {
        kind: "retired",
        op: attempt.id,
        subject: stage.source,
        committedAt: event.committedAt,
      },
    ],
  );
}

function reviewRecovery(
  state: ReplacementState,
  event: EventOf<"review-recovery">,
  context: ReplacementContext,
): DraftTransition {
  const { path } = event;
  if (
    !path.subject ||
    path.rp !== state.rp ||
    path.account !== state.account ||
    !sameSubject(path, path.assurance) ||
    !sameSubject(path, path.authority)
  )
    return decline(state, "RECOVERY_SCOPE_MISMATCH");
  const row =
    event.method === "credential"
      ? findCredential(state, path.subject)
      : undefined;
  const identity =
    event.method === "credential"
      ? row
        ? credentialIdentity(row, event.path)
        : "unknown"
      : "same";
  let eligibility: Availability;
  let reason: string;
  if (identity !== "same") {
    eligibility = "unknown";
    reason =
      identity === "different"
        ? "RECOVERY_ENROLLMENT_MISMATCH"
        : "RECOVERY_CREDENTIAL_UNRESOLVED";
  } else if (row?.usable === "no") {
    eligibility = "no";
    reason = "RECOVERY_CREDENTIAL_UNAVAILABLE";
  } else {
    const decision = decidePath(
      state,
      context,
      row ? { ...row, assurance: path.assurance } : path,
      "recover",
      event.at,
      event.method === "noncredential"
        ? { recoveryMethod: "noncredential" }
        : {},
    );
    if (
      decision.verdict === "allow" &&
      (mayBeRetired(state, path.subject) ||
        (row &&
          (row.usable === "unknown" ||
            row.persistedAt === null ||
            !hasWitnessTime(path.assurance) ||
            !hasObservedReachability(state, context, row) ||
            !(
              policyInstant(row.persistedAt) < policyInstant(path.assurance.at)
            ))))
    ) {
      eligibility = "unknown";
      reason = "RECOVERY_CREDENTIAL_UNRESOLVED";
    } else {
      eligibility =
        decision.verdict === "allow"
          ? "yes"
          : decision.verdict === "deny"
            ? "no"
            : "unknown";
      reason = decision.reason;
    }
  }
  return outcome(
    state,
    reason,
    [{ kind: "recovery-reviewed", subject: path.subject, eligibility }],
    eligibility === "unknown" ? "unknown" : "applied",
  );
}

function recordLoss(
  state: ReplacementState,
  event: EventOf<"record-loss">,
): DraftTransition {
  const row = findStoredCredential(state, event.subject);
  const deviceLoss = { at: event.at, usable: event.usable };
  if (event.op === undefined) {
    if (!row || row.enrollment)
      return decline(
        state,
        row ? "LOSS_OPERATION_MISMATCH" : "LOSS_CREDENTIAL_UNKNOWN",
      );
    return outcome(
      updateCredential(state, {
        ...row,
        usable: event.usable,
        lossAt: deviceLoss.at,
      }),
      "LOSS_RECORDED",
      [{ kind: "loss-recorded", subject: event.subject }],
    );
  }

  const attempt = state.attempts.find((item) => item.id === event.op);
  if (!attempt || !sameSubject(attempt.candidate, event))
    return decline(
      state,
      row ? "LOSS_OPERATION_MISMATCH" : "LOSS_CREDENTIAL_UNKNOWN",
    );
  const { stage } = attempt;
  const hasCopy =
    stage.kind === "closed"
      ? stage.deviceCopy === "recorded"
      : stage.kind === "device-created" ||
        stage.kind === "registration-verified" ||
        attempt.enrollment !== undefined;
  if (!hasCopy) return decline(state, "LOSS_DEVICE_NOT_RECORDED");
  const recorded = updateAttempt(state, { ...attempt, deviceLoss });
  const next =
    row?.enrollment &&
    row.keyIdentity === attempt.enrollment?.keyIdentity &&
    sameEnrollmentIdentity(row.enrollment, attempt.enrollment)
      ? updateCredential(recorded, {
          ...row,
          usable: deviceLoss.usable,
          lossAt: deviceLoss.at,
        })
      : recorded;
  return outcome(next, "LOSS_RECORDED", [
    { kind: "loss-recorded", subject: event.subject, op: attempt.id },
  ]);
}

export function finishTransition(
  state: ReplacementState,
  event: ReplacementEvent & CompletionEvent,
  context: ReplacementContext,
): DraftTransition {
  if (event.kind === "review-recovery")
    return reviewRecovery(state, event, context);
  if (event.kind === "record-loss") return recordLoss(state, event);
  const attempt = state.attempts.find((item) => item.id === event.op);
  if (!attempt) return decline(state, "UNKNOWN_OPERATION");
  if (
    attempt.candidate.rp !== state.rp ||
    attempt.candidate.account !== state.account
  )
    return decline(state, "CANDIDATE_SCOPE_MISMATCH");
  if (event.kind === "retire") return retire(state, event, context, attempt);
  if (event.kind === "retirement-storage")
    return finishRetirementStorage(state, event, attempt);

  if (event.kind === "proof-storage")
    return finishProofStorage(state, event, attempt);
  const stored = ownedTarget(state, attempt);
  if (!stored) return decline(state, "PERSISTED_PENDING_TARGET_REQUIRED");
  const row = credentialView(state, stored);
  if (
    row.lifecycle !== "pendingProof" ||
    row.persistedAt === null ||
    !(policyInstant(row.persistedAt) <= policyInstant(event.at))
  )
    return decline(state, "PERSISTED_PENDING_TARGET_REQUIRED");
  switch (event.kind) {
    case "issue-proof":
      return issueProof(state, event, context, attempt, row);
    case "verify-proof":
      return verifyProof(state, event, context, attempt, row);
    case "authorize-proof-storage":
      return authorizeProofStorage(state, event, context, attempt, row);
  }
}
