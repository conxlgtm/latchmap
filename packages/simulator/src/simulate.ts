import { accountAccess, modeledContext } from "@latchmap/auditor/account-view";
import { policyInstant } from "@latchmap/core/policy-history";
import type { PolicyAssurance } from "@latchmap/core/policy-types";
import type {
  Candidate,
  Effect,
  ReplacementContext,
  ReplacementCredential,
  ReplacementEvent,
} from "@latchmap/core/replacement-types";
import { revisionAt } from "@latchmap/policy/actions";
import { transitionReplacement } from "@latchmap/policy/replacement";
import { independentAuthority } from "./campaign-authority.ts";
import {
  decisionDraw,
  succeedsAt,
  type DrawAccount,
  type DrawDecision,
} from "./draw.ts";
import { compareEventOrder, type EventOrder } from "./event-order.ts";
import { generatePopulation, type PopulationBundle } from "./generate.ts";
import type {
  SimulationResult,
  SimulationTraceEvent,
  SimulationView,
  WaveReview,
} from "./public-result.ts";
import { sessionImpact, type SessionTotals } from "./session-impact.ts";
import {
  authorityPresent,
  candidateKeys,
  candidatePresent,
  deviceFor,
  makeAccount,
} from "./simulation-facts.ts";
import {
  prepareSimulation,
  type Enrollment,
  type SimulationInput,
  type SimulationPlan,
} from "./simulation-plan.ts";
import {
  opportunities,
  PendingEvents,
  type ActivityOpportunity,
} from "./virtual-clock.ts";

export type { CapabilityInput, SimulationInput } from "./simulation-plan.ts";

type EventBody<T> = T extends ReplacementEvent
  ? Omit<T, "rp" | "account" | "id" | "at" | "version">
  : never;
type Body = EventBody<ReplacementEvent>;
type Counts = {
  -readonly [
    K in keyof SimulationResult["replicates"][number]["counts"]
  ]: number;
};
const newCounts = (): Counts => ({
  returns: 0,
  offers: 0,
  consented: 0,
  created: 0,
  persisted: 0,
  proved: 0,
  retired: 0,
  censored: 0,
});

type Slot = { opportunityIndex: number; attemptIndex: number };
type Attempt = Slot & {
  op: string;
  source: string;
  authorizer: string;
  candidate: Candidate;
};
type Stage = EventOrder &
  (
    | { kind: "offer"; slot: Slot; source: string; authorizer: string }
    | {
        kind: "consent" | "create" | "commit" | "proof" | "retirement";
        attempt: Attempt;
      }
  );
type Turn = EventOrder &
  (
    | { kind: "observation"; index: number }
    | { kind: "return"; slot: ActivityOpportunity }
    | Stage
  );

type MutableView = Omit<
  SimulationView,
  "buckets" | "direct" | "recovery" | "pendingProof" | "sessionImpact"
> & {
  buckets: { T: number; O: number; R: number; N: number; U: number };
  direct: { yes: number; no: number; unknown: number };
  recovery: { yes: number; no: number; unknown: number };
  pendingProof: number;
  sessionImpact: SessionTotals;
};

function initialViews(plan: SimulationPlan): MutableView[] {
  return plan.observations.map(({ atMs, view, phase, labels }) => ({
    at: new Date(atMs).toISOString(),
    evaluatesAt: view.asOf,
    phase,
    labels,
    buckets: { T: 0, O: 0, R: 0, N: 0, U: 0 },
    direct: { yes: 0, no: 0, unknown: 0 },
    recovery: { yes: 0, no: 0, unknown: 0 },
    pendingProof: 0,
    sessionImpact: {
      unaffected: 0,
      blocked: 0,
      review: 0,
      expired: 0,
      accountsWithoutInventory: 0,
    },
  }));
}

function win(key: DrawAccount, decision: DrawDecision, rate: number) {
  return (
    rate === 10_000 ||
    (rate > 0 && succeedsAt(decisionDraw(key, decision), rate))
  );
}
type WaveCounts = { stratumAccounts: number; admittedAccounts: number };

function waveReviews(
  plan: SimulationPlan,
  views: readonly MutableView[],
  waveCounts: readonly WaveCounts[],
): WaveReview[] {
  const { goal } = plan.input.scenario;
  // The supplied population and policy must have exactly the same RP scope.
  const total = plan.input.population.accountTotal;
  return plan.waves.map(
    (
      {
        observationIndex,
        at,
        stratum,
        action,
        basisPoints,
        pausePrompts,
        continuation,
      },
      index,
    ) => {
      const numerator = views[observationIndex]?.buckets.T;
      const counts = waveCounts[index];
      if (numerator === undefined || counts === undefined)
        throw new TypeError("SIMULATION_ROLLOUT_OBSERVATION_MISSING");
      return {
        at,
        stratum,
        action,
        basisPoints,
        pausePrompts,
        ...(continuation ? { continuation } : {}),
        ...counts,
        threshold: {
          metric: goal.metric,
          denominator: goal.denominator,
          numerator,
          total,
          basisPoints: goal.basisPoints,
          result:
            total === 0
              ? "not-applicable"
              : numerator * 10_000 >= total * goal.basisPoints
                ? "met"
                : "not-met",
        },
      };
    },
  );
}

function runAccount(
  plan: SimulationPlan,
  data: PopulationBundle,
  replicate: number,
  views: MutableView[],
  waveCounts: WaveCounts[],
  counts: Counts,
  charge: () => void,
  trace: SimulationTraceEvent[] | undefined,
) {
  const { scenario, scenarioDigest, policy } = plan.input;
  const { profile, id: profileId } = plan.profileFor(data);
  const enrollment =
    profile.enrollment.mode === "enabled" ? profile.enrollment : null;
  const { account } = data;
  const identity = { rp: account.rp, account: account.account };
  const draw = { ...identity, seed: scenario.seed, replicate };
  const campaignId = plan.campaign.id;
  let rolloutDraw: ReturnType<typeof decisionDraw> | undefined;
  function inRollout(rate: number): boolean {
    return (
      campaignId !== null &&
      (rate === 10_000 ||
        (rate > 0 &&
          succeedsAt(
            (rolloutDraw ??= decisionDraw(draw, {
              kind: "rollout",
              campaign: campaignId,
            })),
            rate,
          )))
    );
  }
  const start = policyInstant(scenario.start);
  const model = makeAccount(
    data,
    plan.capabilitiesAt(start),
    scenario.snapshot,
    scenarioDigest,
  );
  const observeSessions = sessionImpact(data, model.state.credentials);
  const queue = new PendingEvents<Stage>(
    scenario.limits.maxPendingEventsPerAccount,
    plan.endMs,
  );
  const slots = opportunities(profile.activity);
  const retry = scenario.retry.enrollment;
  let order = 0;
  let eventId = 0;
  let attempts = 0;
  let observationIndex = 0;
  if (win(draw, { kind: "alternative" }, profile.independentDirectBps))
    model.addDirectAlternative();

  function note(
    at: number,
    phase: EventOrder["phase"],
    event: string,
    reason: string,
  ) {
    if (!trace) return;
    if (trace.length >= 1_000) throw new RangeError("SIMULATION_TRACE_LIMIT");
    trace.push({ at: new Date(at).toISOString(), phase, event, reason });
  }
  function scope(
    atMs: number,
    phase: EventOrder["phase"],
    subject: string | null,
  ): EventOrder {
    return { ...identity, atMs, phase, subject, ordinal: order++ };
  }
  function enqueue(next: Stage, cause: Turn) {
    if (queue.schedule(next, cause) !== null) return;
    counts.censored++;
    note(cause.atMs, cause.phase, next.kind, "CENSORED_BY_HORIZON");
  }
  function checkpoint(
    next: Body,
    current: Turn,
    config: Enrollment,
    effect?: Effect["kind"],
  ): boolean {
    charge();
    const at = new Date(current.atMs).toISOString();
    const context: ReplacementContext = {
      policy,
      currentAnchor: null,
      capabilities: plan.capabilitiesAt(current.atMs),
      verifier: null,
      maxCapabilityAgeMs: (config.maxCapabilityAgeSeconds ?? 0) * 1000,
      ...(config.coexistence === "assumedGuaranteed"
        ? { modeledCoexistence: "guaranteed" }
        : {}),
    };
    const result = transitionReplacement(
      model.state,
      {
        ...next,
        ...identity,
        id: `sim-event-${eventId++}`,
        at,
        version: model.state.version,
      },
      context,
    );
    model.state = result.state;
    note(current.atMs, current.phase, next.kind, result.reason);
    return (
      result.result === "applied" &&
      (effect === undefined ||
        result.effects.some(
          (item) => item.kind === effect && item.basis === "model",
        ))
    );
  }
  function nextStage(
    current: Turn,
    kind: Exclude<Stage["kind"], "offer">,
    attempt: Attempt,
    delayMs = 0,
  ) {
    enqueue(
      {
        ...scope(current.atMs + delayMs, kind, attempt.candidate.subject),
        kind,
        attempt,
      },
      current,
    );
  }
  function attemptDraw(
    kind: "consent" | "create" | "commit" | "prove" | "retirement-consent",
    attempt: Attempt,
    rate: number,
  ) {
    return win(
      draw,
      {
        kind,
        device: account.deviceProfile,
        opportunityIndex: attempt.opportunityIndex,
        attemptIndex: attempt.attemptIndex,
      },
      rate,
    );
  }
  function finishOrRetry(
    current: Turn,
    attempt: Attempt,
    config: Enrollment,
    again: boolean,
  ) {
    const live = model.state.attempts.find(({ id }) => id === attempt.op);
    if (live && live.stage.kind !== "closed")
      checkpoint({ kind: "cancel", op: attempt.op }, current, config);
    if (
      !again ||
      retry.mode !== "bounded" ||
      attempt.attemptIndex + 1 >= retry.maxAttempts ||
      attempts >= 20
    )
      return;
    enqueue(
      {
        ...scope(
          current.atMs + retry.cooldownSeconds * 1000,
          "authority",
          attempt.source,
        ),
        kind: "offer",
        source: attempt.source,
        authorizer: attempt.authorizer,
        slot: {
          opportunityIndex: attempt.opportunityIndex,
          attemptIndex: attempt.attemptIndex + 1,
        },
      },
      current,
    );
  }
  function returnPaths(atMs: number, at: string) {
    let source: ReplacementCredential | undefined;
    let sourceAuthorizer: ReplacementCredential | undefined;
    let other: ReplacementCredential | undefined;
    let target: ReplacementCredential | undefined;
    let independent: ReplacementCredential | undefined;
    const mode = plan.campaign.authorityAt(atMs);
    const legacy =
      mode === "independent-authority"
        ? model.state.credentials.find(
            (row) =>
              row.lifecycle === "active" &&
              row.persistedAt !== null &&
              row.key?.alg != null &&
              policy.document.sources.includes(row.key.alg) &&
              (plan.campaign.matchesAffectedSource?.(row.key) ?? true),
          )
        : undefined;
    const rows = plan.capabilitiesAt(atMs);
    accountAccess(
      model.bundle,
      model.evidence,
      modeledContext(policy, at),
      (path) => {
        if (path.status !== "yes") return;
        const row = model.state.credentials.find(
          ({ subject }) => subject === path.subject,
        );
        if (row?.key?.alg == null) return;
        if (path.kind === "target") target ??= row;
        if (path.kind === "other") {
          if (policy.document.sources.includes(row.key.alg)) {
            source ??= row;
            if (
              mode === "source" &&
              !sourceAuthorizer &&
              deviceFor(rows, account, row.key, at)
            )
              sourceAuthorizer = row;
          } else other ??= row;
          if (
            !independent &&
            legacy &&
            independentAuthority(row, legacy.subject) &&
            deviceFor(rows, account, row.key, at)
          )
            independent = row;
        }
      },
    );
    return {
      target,
      authenticated:
        target ?? independent ?? sourceAuthorizer ?? source ?? other,
      source: mode === "source" ? sourceAuthorizer : legacy,
      authorizer: mode === "source" ? sourceAuthorizer : independent,
    };
  }
  function admitted(atMs: number, phase: EventOrder["phase"]) {
    const wave = plan.rollout.at(profileId, atMs);
    if (wave?.pausePrompts) {
      note(atMs, phase, "rollout", "ROLLOUT_PROMPTS_PAUSED");
      return false;
    }
    if (!inRollout(wave?.basisPoints ?? 0)) {
      note(atMs, phase, "rollout", "ACCOUNT_NOT_IN_ROLLOUT");
      return false;
    }
    return true;
  }
  function returned(event: Extract<Turn, { kind: "return" }>) {
    const { atMs, slot } = event;
    if (
      !win(
        draw,
        { kind: "return", opportunityIndex: slot.opportunityIndex },
        slot.returnBps,
      )
    ) {
      note(atMs, event.phase, "return", "NO_RETURN");
      return;
    }
    counts.returns++;
    const at = new Date(atMs).toISOString();
    const { source, target, authenticated, authorizer } = returnPaths(atMs, at);
    if (authenticated && account.environment !== null)
      model.refresh(authenticated, at, plan.capabilitiesAt(atMs));
    note(
      atMs,
      event.phase,
      "return",
      authenticated
        ? "QUALIFYING_CREDENTIAL_RETURN"
        : "NO_QUALIFYING_SOURCE_RETURN",
    );
    const mode = plan.campaign.authorityAt(atMs);
    if (target || enrollment === null || mode === "disabled") return;
    if (!source || !authorizer) {
      if (mode === "independent-authority")
        note(atMs, event.phase, "offer", "INDEPENDENT_AUTHORITY_REQUIRED");
      return;
    }
    if (!admitted(atMs, event.phase)) return;
    enqueue(
      {
        ...scope(atMs, "authority", source.subject),
        kind: "offer",
        source: source.subject,
        authorizer: authorizer.subject,
        slot: { opportunityIndex: slot.opportunityIndex, attemptIndex: 0 },
      },
      event,
    );
  }
  function offer(event: Extract<Stage, { kind: "offer" }>, config: Enrollment) {
    const at = new Date(event.atMs).toISOString();
    const authority = plan.campaign.authorityAt(event.atMs);
    if (authority === "disabled" || !admitted(event.atMs, event.phase)) return;
    if (
      attempts >= 20 ||
      model.state.attempts.some(({ stage }) => stage.kind !== "closed")
    ) {
      note(event.atMs, event.phase, "offer", "ATTEMPT_NOT_AVAILABLE");
      return;
    }
    if (
      accountAccess(model.bundle, model.evidence, modeledContext(policy, at))
        .target === "yes"
    )
      return;
    const source = model.state.credentials.find(
      (row) => row.subject === event.source,
    );
    const authorizer = model.state.credentials.find(
      (row) => row.subject === event.authorizer,
    );
    const rows = plan.capabilitiesAt(event.atMs);
    if (
      !source ||
      !authorizer ||
      (authority === "independent-authority" &&
        !independentAuthority(authorizer, source.subject)) ||
      !authorityPresent(rows, account, authorizer, at) ||
      !win(
        draw,
        { kind: "compatible", device: account.deviceProfile },
        config.compatibleBps,
      )
    ) {
      note(
        event.atMs,
        event.phase,
        "offer",
        "DEVICE_COMPATIBILITY_UNCONFIRMED",
      );
      return;
    }
    const revision = revisionAt(policy, event.atMs);
    const sequence = attempts++;
    const op = `sim-operation-${sequence}`;
    for (const alg of revision?.register ?? []) {
      if (!policy.document.targets.includes(alg)) continue;
      for (const path of candidateKeys(rows, account, alg, at)) {
        const candidate = {
          ...identity,
          ...path,
          subject: `sim-target-${sequence}`,
        };
        if (
          checkpoint(
            {
              kind: "offer",
              op,
              source: source.subject,
              authorizer: authorizer.subject,
              candidate,
            },
            event,
            config,
          )
        ) {
          counts.offers++;
          nextStage(event, "consent", {
            ...event.slot,
            op,
            source: source.subject,
            authorizer: authorizer.subject,
            candidate,
          });
          return;
        }
      }
    }
    note(event.atMs, event.phase, "offer", "NO_ALLOWED_CANDIDATE");
  }
  function stage(event: Stage, config: Enrollment) {
    if (event.kind === "offer") {
      offer(event, config);
      return;
    }
    const { attempt, atMs } = event;
    const { op, candidate, source, authorizer } = attempt;
    const at = new Date(atMs).toISOString();
    const expiresAt = new Date(atMs + 1).toISOString();
    const rows = plan.capabilitiesAt(atMs);
    if (event.kind === "consent" && !admitted(atMs, event.phase)) {
      finishOrRetry(event, attempt, config, false);
      return;
    }
    const assurance: PolicyAssurance = {
      ...identity,
      subject: candidate.subject,
      at,
      uv: candidate.device.scope.uv === "required" ? true : null,
      phishingResistant: true,
      independent: null,
      approved: null,
    };
    if (
      event.kind !== "retirement" &&
      !candidatePresent(rows, account, candidate, at)
    ) {
      note(atMs, event.phase, event.kind, "DEVICE_SUPPORT_CHANGED");
      finishOrRetry(event, attempt, config, false);
      return;
    }
    if (event.kind !== "retirement") {
      const actor = model.state.credentials.find(
        (row) => row.subject === authorizer,
      );
      const authority = plan.campaign.authorityAt(atMs);
      if (
        authority === "disabled" ||
        (authority === "independent-authority" &&
          (!actor || !independentAuthority(actor, source)))
      ) {
        note(
          atMs,
          event.phase,
          event.kind,
          authority === "disabled"
            ? "CAMPAIGN_ENROLLMENT_DISABLED"
            : "INDEPENDENT_AUTHORITY_REQUIRED",
        );
        finishOrRetry(event, attempt, config, false);
        return;
      }
      if (!actor || !authorityPresent(rows, account, actor, at)) {
        note(atMs, event.phase, event.kind, "AUTHORITY_DEVICE_CHANGED");
        finishOrRetry(event, attempt, config, false);
        return;
      }
    }
    const createChallenge = `${op}-create`;
    const proofChallenge = `${op}-proof`;
    const registration = `${op}-registration`;
    const proof = `${op}-assertion`;
    switch (event.kind) {
      case "consent":
        if (!attemptDraw("consent", attempt, config.consentBps)) {
          checkpoint({ kind: "defer", op }, event, config);
          note(atMs, event.phase, "consent", "USER_DEFERRED");
          return;
        }
        if (
          !checkpoint(
            {
              kind: "consent-create",
              op,
              challenge: createChallenge,
              expiresAt,
            },
            event,
            config,
          )
        ) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        counts.consented++;
        nextStage(event, "create", attempt);
        return;
      case "create":
        if (!attemptDraw("create", attempt, config.createBps)) {
          note(atMs, event.phase, "create", "MODELED_CREATION_FAILED");
          finishOrRetry(event, attempt, config, true);
          return;
        }
        if (
          !checkpoint(
            {
              kind: "device-created",
              op,
              challenge: createChallenge,
              subject: candidate.subject,
            },
            event,
            config,
          )
        ) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        counts.created++;
        if (
          !checkpoint(
            {
              kind: "verify-registration",
              op,
              challenge: createChallenge,
              key: candidate.key,
              device: candidate.device,
              keyIdentity: candidate.subject,
              assurance,
              transaction: registration,
            },
            event,
            config,
          )
        ) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        nextStage(event, "commit", attempt);
        return;
      case "commit": {
        if (
          !checkpoint(
            {
              kind: "authorize-registration-storage",
              op,
              transaction: registration,
            },
            event,
            config,
            "write-registration",
          )
        ) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        if (!attemptDraw("commit", attempt, config.commitBps)) {
          checkpoint(
            {
              kind: "registration-storage",
              op,
              transaction: registration,
              ownership: "unowned",
              outcome: "failed",
            },
            event,
            config,
          );
          finishOrRetry(event, attempt, config, true);
          return;
        }
        if (
          !checkpoint(
            {
              kind: "registration-storage",
              op,
              transaction: registration,
              ownership: "unowned",
              outcome: "confirmed",
              committedAt: at,
            },
            event,
            config,
            "stored-pending",
          )
        )
          throw new TypeError("SIMULATION_STORAGE_NOT_CONFIRMED");
        counts.persisted++;
        model.storePending(candidate, at, { ...identity, subject: authorizer });
        nextStage(
          event,
          "proof",
          attempt,
          Math.max(config.proofDelaySeconds, config.visibilityDelaySeconds) *
            1_000,
        );
        return;
      }
      case "proof":
        if (!attemptDraw("prove", attempt, config.proveBps)) {
          note(atMs, event.phase, "proof", "MODELED_PROOF_FAILED");
          if (
            retry.mode === "bounded" &&
            attempt.attemptIndex + 1 < retry.maxAttempts
          )
            nextStage(
              event,
              "proof",
              { ...attempt, attemptIndex: attempt.attemptIndex + 1 },
              retry.cooldownSeconds * 1_000,
            );
          else finishOrRetry(event, attempt, config, false);
          return;
        }
        if (
          !checkpoint(
            { kind: "issue-proof", op, challenge: proofChallenge, expiresAt },
            event,
            config,
          ) ||
          !checkpoint(
            {
              kind: "verify-proof",
              op,
              challenge: proofChallenge,
              key: candidate.key,
              device: candidate.device,
              keyIdentity: candidate.subject,
              assurance,
              transaction: proof,
            },
            event,
            config,
          ) ||
          !checkpoint(
            { kind: "authorize-proof-storage", op, transaction: proof },
            event,
            config,
            "write-proof",
          )
        ) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        if (
          !checkpoint(
            {
              kind: "proof-storage",
              op,
              transaction: proof,
              outcome: "confirmed",
              committedAt: at,
            },
            event,
            config,
            "activated",
          )
        )
          throw new TypeError("SIMULATION_PROOF_NOT_CONFIRMED");
        counts.proved++;
        model.activate(assurance);
        if (config.retirementConsentBps !== undefined)
          nextStage(event, "retirement", attempt);
        return;
      case "retirement": {
        if (
          config.retirementConsentBps === undefined ||
          !attemptDraw(
            "retirement-consent",
            attempt,
            config.retirementConsentBps,
          )
        ) {
          note(
            atMs,
            event.phase,
            "retirement",
            "NO_SEPARATE_RETIREMENT_CONSENT",
          );
          return;
        }
        const transaction = `${op}-retirement`;
        const authorized = model.state.credentials.some(
          (row) =>
            row.subject !== source &&
            row.subject !== candidate.subject &&
            row.assurance.independent === true &&
            authorityPresent(rows, account, row, at) &&
            checkpoint(
              {
                kind: "retire",
                op,
                source,
                authorizer: row.subject,
                consented: true,
                transaction,
              },
              event,
              config,
              "write-retirement",
            ),
        );
        if (!authorized) {
          note(
            atMs,
            event.phase,
            "retirement",
            "RETIREMENT_AUTHORIZER_NOT_INDEPENDENT",
          );
          return;
        }
        if (
          !checkpoint(
            {
              kind: "retirement-storage",
              op,
              transaction,
              outcome: "confirmed",
              committedAt: at,
            },
            event,
            config,
            "retired",
          )
        )
          throw new TypeError("SIMULATION_RETIREMENT_NOT_CONFIRMED");
        counts.retired++;
        model.retire(source);
        return;
      }
    }
  }

  function readReturn(): Extract<Turn, { kind: "return" }> | undefined {
    const next = slots.next();
    return next.done
      ? undefined
      : {
          ...scope(next.value.atMs, "opportunity", null),
          kind: "return",
          slot: next.value,
        };
  }
  let nextReturn = readReturn();
  for (;;) {
    const point = plan.observations[observationIndex];
    const observation: Turn | undefined = point && {
      ...identity,
      atMs: point.atMs,
      phase: point.phase,
      subject: null,
      ordinal: 0,
      kind: "observation",
      index: observationIndex,
    };
    let next: Turn | undefined = observation;
    if (nextReturn && (!next || compareEventOrder(nextReturn, next) < 0))
      next = nextReturn;
    const pending = queue.peek();
    if (pending && (!next || compareEventOrder(pending, next) < 0))
      next = pending;
    if (!next) break;
    charge();
    if (next.kind === "observation") {
      const view = views[next.index];
      if (!view || !point)
        throw new TypeError("SIMULATION_OBSERVATION_MISSING");
      const access = accountAccess(model.bundle, model.evidence, point.view);
      view.buckets[access.bucket]++;
      view.direct[access.direct]++;
      view.recovery[access.recovery]++;
      view.pendingProof += model.pendingProof;
      if (!data.sessionsKnown) view.sessionImpact.accountsWithoutInventory++;
      observeSessions?.(view.sessionImpact, point.view);
      if (point.labels.includes("rollout-milestone")) {
        const wave = plan.rollout.at(profileId, next.atMs);
        if (wave?.atMs === next.atMs) {
          const position = plan.wavePositions.get(wave);
          const tally =
            position === undefined ? undefined : waveCounts[position];
          if (tally) {
            tally.stratumAccounts++;
            if (enrollment && inRollout(wave.basisPoints))
              tally.admittedAccounts++;
          }
        }
      }
      note(next.atMs, next.phase, "observation", access.bucket);
      observationIndex++;
    } else if (next.kind === "return") {
      returned(next);
      nextReturn = readReturn();
    } else {
      queue.shift();
      if (enrollment === null) throw new TypeError("SIMULATION_DISABLED_STAGE");
      stage(next, enrollment);
    }
  }
}

export function simulate(
  input: SimulationInput,
  signal?: AbortSignal,
): SimulationResult {
  const { scenario, population } = input;
  const deadline = performance.now() + scenario.limits.maxWallSeconds * 1_000;
  let events = 0;
  function checkExecution() {
    signal?.throwIfAborted();
    if (performance.now() >= deadline)
      throw new RangeError("SIMULATION_TIME_LIMIT");
  }
  const plan = prepareSimulation(input, checkExecution);
  function charge() {
    if (events >= scenario.limits.maxExecutedEvents)
      throw new RangeError("SIMULATION_EVENT_LIMIT");
    events++;
    if (events % 64 === 0) checkExecution();
  }
  const replicates: SimulationResult["replicates"][number][] = [];
  for (let replicate = 0; replicate < scenario.limits.replicates; replicate++) {
    checkExecution();
    const views = initialViews(plan);
    const waveCounts = plan.waves.map(() => ({
      stratumAccounts: 0,
      admittedAccounts: 0,
    }));
    const counts = newCounts();
    let trace: SimulationResult["replicates"][number]["trace"];
    for (const data of generatePopulation(population, input.populationDigest)) {
      const traceEvents: SimulationTraceEvent[] | undefined =
        data.account.account === input.traceAccount ? [] : undefined;
      runAccount(
        plan,
        data,
        replicate,
        views,
        waveCounts,
        counts,
        charge,
        traceEvents,
      );
      if (traceEvents)
        trace = {
          rp: data.account.rp,
          account: data.account.account,
          events: traceEvents,
        };
    }
    if (input.traceAccount !== undefined && trace === undefined)
      throw new TypeError("SIMULATION_TRACE_ACCOUNT_UNKNOWN");
    const waves = waveReviews(plan, views, waveCounts);
    const failed = waves.findIndex(
      (wave) => wave.threshold.result === "not-met",
    );
    replicates.push({
      replicate,
      views,
      waves,
      firstFailedWave: failed < 0 ? null : failed,
      counts,
      ...(trace ? { trace } : {}),
    });
  }
  checkExecution();
  return {
    kind: "simulation",
    schemaVersion: "1.0",
    basis: "modeled",
    sourceClass: "synthetic",
    scenario: scenario.id,
    scenarioDigest: input.scenarioDigest,
    strategy: scenario.strategy.kind,
    policy: {
      digest: input.policy.policyDigest,
      branch: input.policy.branch,
      continuity: input.policy.continuity,
    },
    populationDigest: input.populationDigest,
    scope: scenario.scope,
    seed: scenario.seed,
    drawVersion: scenario.drawVersion,
    modelVersion: scenario.modelVersion,
    accounts: population.accountTotal,
    start: scenario.start,
    endExclusive: scenario.endExclusive,
    replicates,
  };
}
