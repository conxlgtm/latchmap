import { scopeFields } from "@latchmap/core/capabilities";
import { policyInstant } from "@latchmap/core/policy-history";
import type {
  PolicyAssurance,
  PolicyBinding,
} from "@latchmap/core/policy-types";
import type {
  Availability,
  CompletionEvent,
  DeviceContext,
  ReplacementAttempt,
  ReplacementContext,
  ReplacementCredential,
  ReplacementEvent,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import {
  continuesWithout,
  decidePath,
  decline,
  findCredential,
  inCeremony,
  outcome,
  sameDevice,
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
  const row = findCredential(state, attempt.candidate.subject);
  if (
    !row ||
    row.enrollment?.op !== attempt.id ||
    !sameSubject(row, attempt.candidate) ||
    !sameKey(row.key, attempt.candidate.key) ||
    !row.device ||
    !sameDevice(row.device, attempt.candidate.device)
  )
    return undefined;
  return row;
}

function proofEnvironment(
  device: DeviceContext,
  mode: ReplacementState["mode"],
  verifier: ReplacementContext["verifier"],
): string | null {
  const { lane, scope } = device;
  if (
    lane === "server-only" ||
    lane === "storage-only" ||
    scope.assertionMode !== "allowlisted" ||
    scopeFields.some((field) => scope[field] === null) ||
    typeof scope.environment !== "string" ||
    !scope.environment.trim() ||
    typeof scope.verifier !== "string" ||
    typeof scope.verifierBuild !== "string" ||
    (mode === "execute" &&
      `${scope.verifier}-${scope.verifierBuild}` !== verifier)
  )
    return null;
  return scope.environment;
}

function proofAuthorityIssue(
  state: ReplacementState,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  at: string,
): string | null {
  const authorizer = findCredential(state, attempt.authorizer);
  if (
    !authorizer ||
    authorizer.subject === attempt.candidate.subject ||
    authorizer.usable !== "yes" ||
    authorizer.persistedAt === null ||
    !(policyInstant(authorizer.persistedAt) <= policyInstant(at))
  )
    return "PROOF_AUTHORIZER_UNAVAILABLE";
  const decision = decidePath(state, context, authorizer, "authenticate", at);
  return decision.verdict === "allow"
    ? null
    : `PROOF_AUTHORIZER_${decision.reason}`;
}

function checkedProofIssue(
  state: ReplacementState,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  row: ReplacementCredential,
  assurance: PolicyAssurance,
  binding: PolicyBinding,
  at: string,
): string | null {
  const authorityIssue = proofAuthorityIssue(state, context, attempt, at);
  if (authorityIssue) return authorityIssue;
  const decision = decidePath(
    state,
    context,
    { ...row, assurance },
    "proof",
    at,
    {
      use: { kind: "resumed", binding },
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
      stage.cause === "cancelled" &&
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
    proofEnvironment(attempt.candidate.device, state.mode, context.verifier) ===
    null
  )
    return decline(state, "MISSING_PROOF_ENVIRONMENT");
  const authorityIssue = proofAuthorityIssue(state, context, attempt, event.at);
  if (authorityIssue) return decline(state, authorityIssue);

  const decision = decidePath(state, context, row, "proof", event.at);
  // Issuing a challenge does not count as proof. The next assertion supplies its own assurance.
  if (
    !decision.binding ||
    (decision.verdict !== "allow" &&
      decision.reason !== "MISSING_ASSURANCE" &&
      decision.reason !== "ASSURANCE_NOT_MET" &&
      decision.reason !== "PROOF_OUTSIDE_WINDOW")
  )
    return decline(state, decision.reason);
  const ceremony = {
    challenge: event.challenge,
    issuedAt: event.at,
    expiresAt: event.expiresAt,
    binding: decision.binding,
  };
  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: { kind: "proof-issued", ceremony },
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
    !sameDevice(attempt.candidate.device, event.device) ||
    !sameSubject(row, event.assurance)
  )
    return decline(state, "PROOF_SCOPE_MISMATCH");
  const { assurance } = event;
  if (
    assurance.at === null ||
    row.persistedAt === null ||
    !inCeremony(stage.ceremony, assurance.at) ||
    !(
      policyInstant(assurance.at) > policyInstant(row.persistedAt) &&
      policyInstant(assurance.at) <= policyInstant(event.at)
    )
  )
    return decline(state, "PROOF_NOT_FRESH_AFTER_PERSISTENCE");
  const issue = checkedProofIssue(
    state,
    context,
    attempt,
    row,
    assurance,
    stage.ceremony.binding,
    event.at,
  );
  if (issue) return decline(state, issue);

  return outcome(
    updateAttempt(state, {
      ...attempt,
      stage: {
        kind: "proof-verified",
        ceremony: stage.ceremony,
        assurance,
        transaction: event.transaction,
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

function finishProofStorage(
  state: ReplacementState,
  event: EventOf<"proof-storage">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
  row: ReplacementCredential,
): DraftTransition {
  const { stage } = attempt;
  if (
    (stage.kind !== "proof-verified" && stage.kind !== "proof-unresolved") ||
    event.transaction !== stage.transaction
  )
    return decline(state, "PROOF_TRANSACTION_MISMATCH");
  if (event.outcome === "failed") {
    return outcome(
      updateAttempt(state, { ...attempt, stage: { kind: "pending-proof" } }),
      "PROOF_STORAGE_FAILED",
    );
  }
  if (event.outcome === "unknown") {
    if (stage.kind === "proof-unresolved")
      return outcome(state, "PROOF_STORAGE_UNKNOWN", [], "unknown");
    return outcome(
      updateAttempt(state, {
        ...attempt,
        stage: { ...stage, kind: "proof-unresolved" },
      }),
      "PROOF_STORAGE_UNKNOWN",
      [{ kind: "reconcile-proof", op: attempt.id, subject: row.subject }],
      "unknown",
    );
  }
  const { assurance, ceremony } = stage;
  if (
    assurance.at === null ||
    row.persistedAt === null ||
    !inCeremony(ceremony, assurance.at) ||
    !(policyInstant(assurance.at) > policyInstant(row.persistedAt))
  )
    return decline(state, "PROOF_NOT_FRESH_AFTER_PERSISTENCE");
  const issue = checkedProofIssue(
    state,
    context,
    attempt,
    row,
    assurance,
    ceremony.binding,
    event.at,
  );
  if (issue) return decline(state, issue);
  const environment = proofEnvironment(
    attempt.candidate.device,
    state.mode,
    context.verifier,
  );
  if (environment === null) return decline(state, "MISSING_PROOF_ENVIRONMENT");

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
    [{ kind: "activated", op: attempt.id, subject: row.subject }],
  );
}

function retire(
  state: ReplacementState,
  event: EventOf<"retire">,
  context: ReplacementContext,
  attempt: ReplacementAttempt,
): DraftTransition {
  const { stage } = attempt;
  if (!event.consented || event.source !== attempt.source)
    return decline(state, "RETIREMENT_SCOPE_OR_CONSENT_MISMATCH");
  if (
    stage.kind !== "proved" &&
    !(
      stage.kind === "retirement-unresolved" &&
      stage.source === event.source &&
      stage.authorizer === event.authorizer &&
      stage.transaction === event.transaction
    )
  )
    return decline(state, "RETIREMENT_NOT_READY");
  if (
    state.attempts.some(
      (other) =>
        other.id !== attempt.id &&
        other.stage.kind === "retirement-unresolved" &&
        other.stage.source === event.source,
    )
  )
    return decline(state, "RETIREMENT_ALREADY_UNRESOLVED");

  // A known rollback resolves the transaction even if authority changed during storage.
  if (event.outcome === "failed" && stage.kind === "retirement-unresolved") {
    return outcome(
      updateAttempt(state, { ...attempt, stage: { kind: "proved" } }),
      "RETIREMENT_STORAGE_FAILED",
    );
  }
  const source = findCredential(state, event.source);
  const authorizer = findCredential(state, event.authorizer);
  if (!source) return decline(state, "RETIREMENT_SOURCE_UNAVAILABLE");
  if (
    !authorizer ||
    authorizer.subject === source.subject ||
    authorizer.subject === attempt.candidate.subject ||
    authorizer.usable !== "yes" ||
    authorizer.assurance.independent !== true ||
    authorizer.persistedAt === null ||
    !(policyInstant(authorizer.persistedAt) <= policyInstant(event.at))
  )
    return decline(state, "RETIREMENT_AUTHORIZER_NOT_INDEPENDENT");
  const replacement = ownedTarget(state, attempt);
  const decision = decidePath(state, context, source, "retire", event.at, {
    ...(stage.kind === "retirement-unresolved"
      ? { use: { kind: "resumed", binding: stage.binding } }
      : {}),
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
  if (event.outcome === "failed")
    return outcome(state, "RETIREMENT_STORAGE_FAILED");
  if (event.outcome === "unknown") {
    if (stage.kind === "retirement-unresolved")
      return outcome(state, "RETIREMENT_STORAGE_UNKNOWN", [], "unknown");
    return outcome(
      updateAttempt(state, {
        ...attempt,
        stage: {
          kind: "retirement-unresolved",
          source: event.source,
          authorizer: event.authorizer,
          transaction: event.transaction,
          binding: decision.binding,
        },
      }),
      "RETIREMENT_STORAGE_UNKNOWN",
      [
        {
          kind: "reconcile-retirement",
          op: attempt.id,
          subject: source.subject,
        },
      ],
      "unknown",
    );
  }
  const retired = updateCredential(state, { ...source, lifecycle: "retired" });
  return outcome(
    updateAttempt(retired, {
      ...attempt,
      stage: { kind: "closed", cause: "retired", deviceCopy: "recorded" },
    }),
    "RETIREMENT_STORED",
    [{ kind: "retired", op: attempt.id, subject: source.subject }],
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
  let eligibility: Availability;
  let reason: string;
  if (event.method === "credential" && !row) {
    eligibility = "unknown";
    reason = "RECOVERY_CREDENTIAL_UNRESOLVED";
  } else if (
    row &&
    (row.usable === "no" ||
      (row.key !== null && path.key !== null && !sameKey(row.key, path.key)))
  ) {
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
      row &&
      (path.key === null ||
        row.usable === "unknown" ||
        row.persistedAt === null ||
        !(policyInstant(row.persistedAt) <= policyInstant(event.at)))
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

export function finishTransition(
  state: ReplacementState,
  event: ReplacementEvent & CompletionEvent,
  context: ReplacementContext,
): DraftTransition {
  if (event.kind === "review-recovery")
    return reviewRecovery(state, event, context);
  if (event.kind === "record-loss") {
    const row = findCredential(state, event.subject);
    if (!row) return decline(state, "LOSS_CREDENTIAL_UNKNOWN");
    return outcome(
      updateCredential(state, {
        ...row,
        usable: event.usable,
        lossAt: event.at,
      }),
      "LOSS_RECORDED",
      [{ kind: "loss-recorded", subject: row.subject }],
    );
  }
  const attempt = state.attempts.find((item) => item.id === event.op);
  if (!attempt) return decline(state, "UNKNOWN_OPERATION");
  if (event.kind === "retire") return retire(state, event, context, attempt);

  const row = ownedTarget(state, attempt);
  if (
    !row ||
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
    case "proof-storage":
      return finishProofStorage(state, event, context, attempt, row);
  }
}
