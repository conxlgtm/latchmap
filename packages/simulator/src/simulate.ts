import type { InventoryData } from "@latchmap/adapters/contracts";
import { accountAccess, modeledContext } from "@latchmap/auditor/account-view";
import { policyInstant } from "@latchmap/core/policy-history";
import type { PolicyAssurance } from "@latchmap/core/policy-types";
import {
  maxPopulationChildren,
  maxPopulationRows,
  type CohortAllocationReceipt,
} from "@latchmap/core/population";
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
import { decisionDraw, succeedsAt, winsDecision as win } from "./draw.ts";
import { compareEventOrder, type EventOrder } from "./event-order.ts";
import {
  generatePopulation,
  populationSnapshot,
  type PopulationBundle,
} from "./generate.ts";
import {
  replayMaterializedPopulation,
  type IndexedSyntheticPopulation,
  type SyntheticStreamExpectation,
  verifiedIndexedBundles,
} from "./population-source.ts";
import type {
  SimulationProgressCounts,
  SimulationResult,
  SimulationTraceEvent,
  SimulationView,
  SimulationStage,
  WaveReview,
} from "./public-result.ts";
import { createRecoveryWorkload } from "./recovery-workload.ts";
import { sessionImpact, type SessionTotals } from "./session-impact.ts";
import {
  duringOutage,
  newFaultCounts,
  type FaultCounts,
} from "./simulation-faults.ts";
import {
  authorityPresent,
  candidateKeys,
  candidatePresent,
  deviceFor,
  makeAccount,
} from "./simulation-facts.ts";
import {
  childBudget,
  lineageCost,
  prepareInventorySimulation,
  prepareSimulation,
  prepareSnapshotSimulation,
  type Enrollment,
  type SimulationInput,
  type SimulationPlan,
  type SnapshotSimulationInput,
} from "./simulation-plan.ts";
import { loadSnapshot, snapshotAccount } from "./snapshot-source.ts";
import { accountRecovery, type RecoveryTurn } from "./simulation-recovery.ts";
import {
  activeWindowMs,
  beginTimelineAccount,
  observationMetrics,
  type TimelineAccount,
} from "./timeline-metrics.ts";
import { createProgressTimeline, simulationGoal } from "./timeline-progress.ts";
import {
  opportunities,
  PendingEvents,
  type ActivityOpportunity,
} from "./virtual-clock.ts";

export type { CapabilityInput, SimulationInput } from "./simulation-plan.ts";
export {
  materializePopulation,
  type MaterializedPopulation,
} from "./population-source.ts";

type EventBody<T> = T extends ReplacementEvent
  ? Omit<T, "rp" | "account" | "id" | "at" | "version">
  : never;
type Body = EventBody<ReplacementEvent>;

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
    | RecoveryTurn
  );

type MutableView = Omit<
  SimulationView,
  | "buckets"
  | "direct"
  | "recovery"
  | "pendingProof"
  | "sessionImpact"
  | "metrics"
  | "progress"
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

type WaveCounts = { stratumAccounts: number; admittedAccounts: number };
type SimulationTrace = SimulationResult["replicates"][number]["trace"];
type MeasuredSimulation = { result: SimulationResult; events: number };
type SnapshotPopulation = NonNullable<SimulationResult["population"]>;

interface ReplicateTallies {
  readonly views: MutableView[];
  readonly metrics: readonly ReturnType<typeof observationMetrics>[];
  readonly waveCounts: WaveCounts[];
  readonly progress: ReturnType<typeof createProgressTimeline>;
  readonly faults: FaultCounts;
  readonly workload: ReturnType<typeof createRecoveryWorkload> | undefined;
}

type ReplicateExecution = {
  replicate: number;
  tally: ReplicateTallies;
  charge: () => void;
};

type SimulationExecution = Generator<
  ReplicateExecution,
  MeasuredSimulation,
  SimulationTrace
>;

function waveReviews(
  plan: SimulationPlan,
  views: readonly MutableView[],
  waveCounts: readonly WaveCounts[],
  total: number,
): WaveReview[] {
  const { goal } = plan.input.scenario;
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

function observeAccount(
  tally: ReplicateTallies,
  index: number,
  timeline: TimelineAccount,
  pendingProof: number,
  hasSessionInventory: boolean,
) {
  const view = tally.views[index];
  const counter = tally.metrics[index];
  if (!view || !counter) throw new TypeError("SIMULATION_OBSERVATION_MISSING");
  const access = counter.count(timeline);
  view.buckets[access.bucket]++;
  view.direct[access.direct]++;
  view.recovery[access.recovery]++;
  view.pendingProof += pendingProof;
  if (!hasSessionInventory) view.sessionImpact.accountsWithoutInventory++;
  return { view, access };
}

function runAccount(
  plan: SimulationPlan,
  data: PopulationBundle,
  replicate: number,
  tally: ReplicateTallies,
  charge: () => void,
  trace: SimulationTraceEvent[] | undefined,
) {
  const { waveCounts, progress, faults, workload } = tally;
  progress.startAccount();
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
  const queue = new PendingEvents<Stage | RecoveryTurn>(
    scenario.limits.maxPendingEventsPerAccount,
    plan.endMs,
  );
  const slots = opportunities(profile.activity);
  const outages = plan.outages.get(profileId);
  const retry = scenario.retry.enrollment;
  let order = 0;
  let eventId = 0;
  let attempts = 0;
  let observationIndex = 0;
  let secondaryDeviceAvailable: boolean | undefined;
  if (win(draw, { kind: "alternative" }, profile.independentDirectBps))
    model.addDirectAlternative();
  const timeline = beginTimelineAccount(
    model,
    plan,
    enrollment
      ? win(
          draw,
          { kind: "compatible", device: account.deviceProfile },
          enrollment.compatibleBps,
        )
      : null,
  );

  function count(atMs: number, event: keyof SimulationProgressCounts) {
    progress.record(observationIndex, atMs, event);
  }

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
  function enqueue(next: Stage | RecoveryTurn, cause: EventOrder) {
    if (queue.schedule(next, cause) !== null) return;
    count(cause.atMs, "censored");
    note(cause.atMs, cause.phase, next.kind, "CENSORED_BY_HORIZON");
  }
  function blocked(stage: SimulationStage, event: EventOrder) {
    if (!duringOutage(outages, stage, event.atMs)) return false;
    faults.stageOutages[stage] = (faults.stageOutages[stage] ?? 0) + 1;
    note(event.atMs, event.phase, stage, "SHARED_STAGE_OUTAGE");
    return true;
  }
  const recovery =
    workload && profile.recovery.mode === "enabled"
      ? accountRecovery({
          config: profile.recovery,
          retry: scenario.retry.recovery,
          workload,
          endMs: plan.endMs,
          policy,
          model,
          draw,
          scope,
          enqueue,
          blocked,
          note,
        })
      : undefined;
  function updateRecovery(event: EventOrder) {
    if (!recovery) return;
    const context = modeledContext(policy, new Date(event.atMs).toISOString());
    recovery.observe(
      accountAccess(model.bundle, model.evidence, context).direct,
      event,
    );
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
    kind:
      | "consent"
      | "abandon"
      | "create"
      | "local-overwrite"
      | "commit"
      | "prove"
      | "retirement-consent",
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
  function retryProof(event: Turn, attempt: Attempt, config: Enrollment) {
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
    count(atMs, "returns");
    timeline.lastActivityMs = atMs;
    if (blocked("opportunity", event)) return;
    const at = new Date(atMs).toISOString();
    const { source, target, authenticated, authorizer } = returnPaths(atMs, at);
    if (authenticated && account.environment !== null) {
      model.refresh(authenticated, at, plan.capabilitiesAt(atMs));
      (timeline.modeledProofs ??= new Set()).add(authenticated.subject);
    }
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
      !timeline.modeledCompatible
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
          count(event.atMs, "offers");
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
      if (!blocked("offer", event)) offer(event, config);
      return;
    }
    const { attempt, atMs } = event;
    const { op, candidate, source, authorizer } = attempt;
    const at = new Date(atMs).toISOString();
    const creationDelay =
      event.kind === "consent" ? (config.commitDelaySeconds ?? 0) * 1_000 : 0;
    const expiresAt = new Date(atMs + creationDelay + 1).toISOString();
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
        if (blocked("consent", event)) {
          finishOrRetry(event, attempt, config, false);
          return;
        }
        if (!attemptDraw("consent", attempt, config.consentBps)) {
          faults.enrollmentRefusals++;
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
        count(atMs, "consented");
        if (attemptDraw("abandon", attempt, config.abandonBps ?? 0)) {
          faults.abandonedPrompts++;
          note(atMs, event.phase, "consent", "MODELED_PROMPT_ABANDONED");
          finishOrRetry(event, attempt, config, false);
          return;
        }
        nextStage(event, "create", attempt);
        return;
      case "create":
        if (blocked("create", event)) {
          finishOrRetry(event, attempt, config, true);
          return;
        }
        if (!attemptDraw("create", attempt, config.createBps)) {
          faults.creationFailures++;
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
        count(atMs, "created");
        if (
          attemptDraw(
            "local-overwrite",
            attempt,
            config.unsafeCounterfactual?.localOverwriteBps ?? 0,
          ) &&
          model.state.credentials.some(
            (row) => row.subject === source && row.usable !== "no",
          )
        ) {
          if (
            !checkpoint(
              { kind: "record-loss", subject: source, usable: "no" },
              event,
              config,
              "loss-recorded",
            )
          )
            throw new TypeError("SIMULATION_LOCAL_LOSS_NOT_RECORDED");
          model.loseSource(source);
          faults.localSourceLosses++;
          note(atMs, event.phase, "create", "COUNTERFACTUAL_SOURCE_OVERWRITE");
          updateRecovery(event);
        }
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
        nextStage(
          event,
          "commit",
          attempt,
          (config.commitDelaySeconds ?? 0) * 1_000,
        );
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
        if (
          blocked("commit", event) ||
          !attemptDraw("commit", attempt, config.commitBps)
        ) {
          faults.registrationCommitFailures++;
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
        count(atMs, "persisted");
        (timeline.replacements ??= new Set()).add(candidate.subject);
        (timeline.mappedSources ??= new Set()).add(source);
        model.storePending(candidate, at, { ...identity, subject: authorizer });
        if (config.visibilityDelaySeconds > config.proofDelaySeconds) {
          faults.visibilityWaits++;
          note(atMs, event.phase, "commit", "WAITING_FOR_MODELED_VISIBILITY");
        }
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
        if (
          config.secondaryDeviceAvailabilityBps !== undefined &&
          !(secondaryDeviceAvailable ??= win(
            draw,
            {
              kind: "secondary-device-available",
              device: account.deviceProfile,
            },
            config.secondaryDeviceAvailabilityBps,
          ))
        ) {
          faults.secondaryDeviceUnavailable++;
          note(
            atMs,
            event.phase,
            "proof",
            "MODELED_SECONDARY_DEVICE_UNAVAILABLE",
          );
          finishOrRetry(event, attempt, config, false);
          return;
        }
        if (blocked("proof", event)) {
          retryProof(event, attempt, config);
          return;
        }
        if (!attemptDraw("prove", attempt, config.proveBps)) {
          faults.proofFailures++;
          note(atMs, event.phase, "proof", "MODELED_PROOF_FAILED");
          retryProof(event, attempt, config);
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
        count(atMs, "proved");
        timeline.firstNewProofAt ??= atMs;
        (timeline.modeledProofs ??= new Set()).add(candidate.subject);
        model.activate(assurance);
        updateRecovery(event);
        if (config.retirementConsentBps !== undefined)
          nextStage(event, "retirement", attempt);
        return;
      case "retirement": {
        if (blocked("retirement", event)) return;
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
        count(atMs, "retired");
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
      if (!point) throw new TypeError("SIMULATION_OBSERVATION_MISSING");
      const { view, access } = observeAccount(
        tally,
        next.index,
        timeline,
        model.pendingProof,
        data.account.sessionCoverage === "complete",
      );
      if (point.recoverySample) recovery?.observe(access.direct, next);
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
      if (
        next.kind === "recovery-contact" ||
        next.kind === "recovery-complete"
      ) {
        if (!recovery) throw new TypeError("SIMULATION_DISABLED_RECOVERY");
        recovery.handle(next);
      } else {
        if (enrollment === null)
          throw new TypeError("SIMULATION_DISABLED_STAGE");
        stage(next, enrollment);
      }
    }
  }
  recovery?.finish();
}

export function simulate(
  input: SimulationInput,
  signal?: AbortSignal,
): SimulationResult {
  return simulateWithinBudget(input, signal);
}

export function simulateWithinBudget(
  input: SimulationInput,
  signal: AbortSignal | undefined,
  experimentDeadline?: number,
): SimulationResult {
  return simulateMeasured(input, signal, experimentDeadline).result;
}

export function simulateMeasured(
  input: SimulationInput,
  signal?: AbortSignal,
  experimentDeadline?: number,
): MeasuredSimulation {
  const checkExecution = executionCheckpoint(
    input.scenario.limits.maxWallSeconds,
    signal,
    experimentDeadline,
  );
  const plan = prepareSimulation(input, checkExecution);
  const { population, size } = plan;
  const expanded =
    input.materializedPopulation === undefined
      ? undefined
      : replayMaterializedPopulation(
          input.materializedPopulation,
          input.populationDigest,
        );
  return runSynchronous(
    executeSimulation(
      plan,
      checkExecution,
      "synthetic",
      size.accounts,
      undefined,
      size.allocationReceipt,
    ),
    (replicate) => {
      const runner = syntheticRunner(plan, input, replicate);
      for (const data of expanded ??
        generatePopulation(population, input.populationDigest))
        runner.run(data);
      return runner.finish();
    },
  );
}

function syntheticRunner(
  plan: SimulationPlan,
  { traceAccount }: SimulationInput,
  { replicate, tally, charge }: ReplicateExecution,
) {
  let trace: SimulationTrace;
  return {
    run(data: PopulationBundle) {
      const traceEvents: SimulationTraceEvent[] | undefined =
        data.account.account === traceAccount ? [] : undefined;
      runAccount(plan, data, replicate, tally, charge, traceEvents);
      if (traceEvents)
        trace = {
          rp: data.account.rp,
          account: data.account.account,
          events: traceEvents,
        };
    },
    finish() {
      if (traceAccount !== undefined && trace === undefined)
        throw new TypeError("SIMULATION_TRACE_ACCOUNT_UNKNOWN");
      return trace;
    },
  };
}
type SyntheticBundles = () =>
  Iterable<PopulationBundle> | AsyncIterable<PopulationBundle>;

/** Replay a validated synthetic roster in alias order for each replicate. */
export function simulateSyntheticStream(
  input: SimulationInput,
  bundles: SyntheticBundles,
  signal?: AbortSignal,
): Promise<MeasuredSimulation> {
  return runSyntheticStream(input, () => bundles, signal);
}

/** Match normalized inventory against its synthetic definition or fixed fixture. */
export function simulateIndexedSynthetic(
  input: SimulationInput,
  inventory: IndexedSyntheticPopulation,
  signal?: AbortSignal,
  expected?: SyntheticStreamExpectation,
): Promise<MeasuredSimulation> {
  return runSyntheticStream(
    input,
    ({ population, size }) => {
      const { snapshot } = inventory.facts;
      if (
        snapshot.sourceClass !== "synthetic" ||
        snapshot.scope.length !== 1 ||
        snapshot.scope[0] !== population.rp ||
        snapshot.asOf !== population.asOf ||
        snapshot.accountUniverse !== size.accounts
      )
        throw new TypeError("EXPANDED_POPULATION_MISMATCH: snapshot");
      return verifiedIndexedBundles(
        inventory,
        expected ?? {
          snapshot: populationSnapshot(population),
          counts: size,
          bundles: () => generatePopulation(population, input.populationDigest),
        },
      );
    },
    signal,
  );
}

async function runSyntheticStream(
  input: SimulationInput,
  source: (plan: ReturnType<typeof prepareSimulation>) => SyntheticBundles,
  signal?: AbortSignal,
): Promise<MeasuredSimulation> {
  const checkExecution = executionCheckpoint(
    input.scenario.limits.maxWallSeconds,
    signal,
  );
  const plan = prepareSimulation(input, checkExecution);
  const { population, size } = plan;
  const bundles = source(plan);
  const execution = executeSimulation(
    plan,
    checkExecution,
    "synthetic",
    size.accounts,
    undefined,
    size.allocationReceipt,
  );
  let step = execution.next();
  while (!step.done) {
    const runner = syntheticRunner(plan, input, step.value);
    let count = 0;
    let previous: string | undefined;
    let remainingLineage = Math.floor(
      maxPopulationRows / input.scenario.limits.replicates,
    );
    for await (const data of bundles()) {
      const { account, rp } = data.account;
      if (
        ++count > size.accounts ||
        rp !== population.rp ||
        (previous !== undefined && account <= previous)
      )
        throw new TypeError("EXPANDED_POPULATION_MISMATCH: accounts");
      checkExecution();
      childBudget(
        data.credentials.length +
          data.methods.length +
          data.evidence.length +
          data.sessions.length,
      );
      remainingLineage -= lineageCost(
        data.credentials,
        Math.min(maxPopulationChildren, remainingLineage),
      );
      runner.run(data);
      previous = account;
    }
    if (count !== size.accounts)
      throw new TypeError("EXPANDED_POPULATION_MISMATCH: accounts");
    checkExecution();
    step = execution.next(runner.finish());
  }
  return step.value;
}

/** Takes ownership of a fresh decoded inventory; the source file stays unchanged. */
export function simulateInventory(
  input: SnapshotSimulationInput & { inventory: InventoryData },
  signal?: AbortSignal,
): SimulationResult {
  const { inventory } = input;
  const checkExecution = executionCheckpoint(
    input.scenario.limits.maxWallSeconds,
    signal,
  );
  const { sourceClass, coverage } = inventory.snapshot;
  const plan = prepareInventorySimulation(input, checkExecution);
  const { graph, evidence } = loadSnapshot(inventory, checkExecution);
  return runSynchronous(
    executeSimulation(
      plan,
      checkExecution,
      sourceClass,
      graph.observedAccounts,
      {
        included: graph.observedAccounts,
        declared: graph.declaredUniverse,
        omitted: graph.unobservedAccounts,
        coverage: coverage.accounts,
      },
    ),
    ({ tally, charge }) => {
      for (const bundle of graph.accounts) {
        const model = snapshotAccount(bundle, evidence, plan.baseline.now);
        const timeline = beginTimelineAccount(model, plan, null);
        const observeSessions = sessionImpact(bundle, model.state.credentials);
        const pendingProof = bundle.credentials.reduce(
          (count, row) => count + Number(row.state === "pendingProof"),
          0,
        );
        const hasSessionInventory =
          coverage.sessions === "complete" ||
          bundle.account.sessionCoverage === "complete";
        tally.progress.startAccount();
        for (const [index, point] of plan.observations.entries()) {
          charge();
          const { view } = observeAccount(
            tally,
            index,
            timeline,
            pendingProof,
            hasSessionInventory,
          );
          observeSessions?.(view.sessionImpact, point.view);
        }
      }
      return undefined;
    },
  ).result;
}

export function checkTotalsScenario(
  input: SnapshotSimulationInput & { rp: string; asOf: string },
  signal?: AbortSignal,
): void {
  const checkExecution = executionCheckpoint(
    input.scenario.limits.maxWallSeconds,
    signal,
  );
  prepareSnapshotSimulation(
    input,
    "provider-totals",
    input.rp,
    input.asOf,
    0,
    checkExecution,
  );
  checkExecution();
}

function executionCheckpoint(
  maxWallSeconds: number,
  signal?: AbortSignal,
  experimentDeadline?: number,
) {
  const runDeadline = performance.now() + maxWallSeconds * 1_000;
  const gridExpiresFirst =
    experimentDeadline !== undefined && experimentDeadline <= runDeadline;
  const deadline = gridExpiresFirst ? experimentDeadline : runDeadline;
  return () => {
    signal?.throwIfAborted();
    if (performance.now() >= deadline)
      throw new RangeError(
        gridExpiresFirst ? "SCENARIO_GRID_TIME_LIMIT" : "SIMULATION_TIME_LIMIT",
      );
  };
}

function runSynchronous(
  execution: SimulationExecution,
  runAccounts: (step: ReplicateExecution) => SimulationTrace,
): MeasuredSimulation {
  let step = execution.next();
  while (!step.done) step = execution.next(runAccounts(step.value));
  return step.value;
}

function* executeSimulation(
  plan: SimulationPlan,
  checkExecution: () => void,
  sourceClass: SimulationResult["sourceClass"],
  accounts: number,
  population?: SnapshotPopulation,
  allocationReceipt?: CohortAllocationReceipt,
): SimulationExecution {
  const { input } = plan;
  const { scenario } = input;
  const incomplete =
    population !== undefined &&
    (population.coverage !== "complete" || population.omitted !== 0);
  let events = 0;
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
    const metrics = plan.observations.map((point) =>
      observationMetrics(plan, point, sourceClass),
    );
    const progress = createProgressTimeline(
      plan.observations,
      policyInstant(scenario.start),
      plan.endMs,
    );
    const faults = newFaultCounts();
    const workload = plan.recoveryEnabled
      ? createRecoveryWorkload(
          policyInstant(scenario.start),
          plan.endMs,
          scenario.capacity,
        )
      : undefined;
    const tally: ReplicateTallies = {
      views,
      metrics,
      waveCounts,
      progress,
      faults,
      workload,
    };
    const trace = yield { replicate, tally, charge };
    const waves = waveReviews(plan, views, waveCounts, accounts);
    const failed = waves.findIndex(
      (wave) => wave.threshold.result === "not-met",
    );
    const { byView, activity } = progress.finish();
    const counts = byView.at(-1);
    if (!counts) throw new TypeError("SIMULATION_HORIZON_MISSING");
    const timeline = views.map((view, index): SimulationView => {
      const counter = metrics[index];
      const progressCounts = byView[index];
      if (!counter || !progressCounts)
        throw new TypeError("SIMULATION_OBSERVATION_MISSING");
      return { ...view, metrics: counter.finish(), progress: progressCounts };
    });
    function* goalSamples() {
      for (const { at, phase, metrics } of timeline)
        yield { at, phase, targetCoverage: metrics.targetCoverage };
    }
    const goal = incomplete
      ? {
          metric: "targetCoverage" as const,
          basisPoints: scenario.goal.basisPoints,
          basis: "observed-points" as const,
          first: { status: "unknown" as const },
          sustained: { status: "unknown" as const },
          reason: "INCOMPLETE_ACCOUNT_ROSTER" as const,
        }
      : simulationGoal(goalSamples(), scenario.goal.basisPoints);
    replicates.push({
      replicate,
      views: timeline,
      waves,
      firstFailedWave: failed < 0 ? null : failed,
      counts,
      activity,
      goal: { ...goal, denominator: scenario.goal.denominator },
      faults: {
        ...faults,
        uncommittedDeviceCreations: counts.created - counts.persisted,
      },
      ...(workload ? { recoveryWorkload: workload.finish() } : {}),
      ...(trace ? { trace } : {}),
    });
  }
  checkExecution();
  const result: SimulationResult = {
    kind: "simulation",
    schemaVersion: "1.0",
    basis: "modeled",
    sourceClass,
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
    accounts,
    ...(population === undefined ? {} : { population }),
    start: scenario.start,
    endExclusive: scenario.endExclusive,
    analysis: {
      snapshot: scenario.snapshot,
      activeWindowMs,
      refusal: input.policy.document.sources,
      sampling: "reported-observations",
      ...(allocationReceipt === undefined
        ? {}
        : { populationAllocation: allocationReceipt }),
    },
    replicates,
  };
  return { result, events };
}
