import assert from "node:assert/strict";
import type {
  PolicyIncident,
  PolicyLineage,
  PolicyRevision,
} from "@latchmap/core/policy-types";
import type {
  CompletionEvent,
  CreationEvent,
  CredentialRecoveryPath,
  Effect,
  Enrollment,
  ReplacementContext,
  ReplacementEvent,
  ReplacementState,
  StorageGrant,
  TransitionResult,
} from "@latchmap/core/replacement-types";
import { expect, it } from "vitest";
import { replacementHistorySeed as seed } from "../../../tools/release-workspace.ts";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { compilePolicy } from "../src/compile.ts";
import { transitionReplacement } from "../src/replacement.ts";
import {
  makeReplacementFixture,
  replacementAt,
  replacementEvent,
  replacementEvents,
  replacementScope,
  replacementSubjects,
  type ReplacementFixture,
} from "./replacement-fixture.ts";

const cases =
  process.env["LATCHMAP_RELEASE_HISTORIES"] === "1" ? 10_000 : 1_024;
const revision: PolicyRevision = {
  id: "new-epoch",
  effective: replacementAt(1),
  mode: "ordinary",
  register: [-257],
  authenticate: [-7, -257],
  deprecatedForRegistration: [-7],
  distrust: [],
  eligibleCohorts: ["pilot"],
  restrictions: [],
  retirement: "disabled",
};
const safe = makeReplacementFixture();
const last = makeReplacementFixture({ lastPath: true });
const current = makeReplacementFixture({ policyRevision: revision }).context;
const renewed = makeReplacementFixture({
  policyRevision: { ...revision, retirement: "after-proof" },
}).context;
const { source, fallback, candidate } = replacementSubjects;

type Result = TransitionResult["result"];
type Payload = CreationEvent | CompletionEvent;
type Forms = ReturnType<typeof replacementEvents>;
type Eligibility = Extract<
  Effect,
  { kind: "recovery-reviewed" }
>["eligibility"];
type Stage = ReplacementState["attempts"][number]["stage"];
type Closed = Extract<Stage, { kind: "closed" }>;
type StageObservation =
  | Exclude<Stage["kind"], "closed">
  | Pick<Closed, "kind" | "cause" | "deviceCopy">;
type Facts = {
  target: null | {
    lifecycle: "pendingProof" | "active";
    persistedAt: string;
    assuranceAt: string;
    keyIdentity: string;
    enrollment: Enrollment;
    authority: PolicyLineage;
    usable: "unknown" | "no" | "yes";
    lossAt?: string;
  };
  source: "active" | "retired";
  enrollments: Record<
    string,
    Enrollment & { keyIdentity: string; authority: PolicyLineage }
  >;
  deviceLoss: Record<string, { at: string; usable: "no" | "unknown" }>;
  usable: "yes" | "no";
  lossAt?: string;
  stages: Record<string, StageObservation>;
};
type Step = {
  readonly ms: number;
  readonly label: string;
  readonly payload: Payload;
  readonly expected: Result;
  readonly effects: readonly Effect[];
  readonly reason: string;
  readonly change?: (facts: Facts, ms: number) => void;
  readonly context?: ReplacementContext;
  readonly replay?: number;
  readonly foreign?: "rp" | "account";
  readonly staleVersion?: true;
};
type StepOptions = Pick<
  Step,
  "change" | "context" | "replay" | "foreign" | "staleVersion" | "reason"
>;
type Plan = {
  readonly steps: readonly Step[];
  readonly time: () => number;
  readonly add: (
    label: string,
    payload: Payload,
    expected: Result,
    effects: readonly Effect[],
    options: StepOptions,
  ) => number;
};

function plan(start = 10, stride = 1): Plan {
  const steps: Step[] = [];
  const time = () => start + steps.length * stride;
  function add(
    label: string,
    payload: Payload,
    expected: Result,
    effects: readonly Effect[],
    options: StepOptions,
  ) {
    const ms = time();
    steps.push({ ms, label, payload, expected, effects, ...options });
    return ms;
  }
  return { steps, add, time };
}

const stage = (op: string, value: StageObservation) => (facts: Facts) => {
  facts.stages[op] = value;
};

const close = (
  op: string,
  cause: Closed["cause"],
  deviceCopy: Closed["deviceCopy"],
) => stage(op, { kind: "closed", cause, deviceCopy });

function creation(p: Plan, fixture: ReplacementFixture, op: string) {
  const events = replacementEvents(fixture, op);
  const { add } = p;
  add("offer", events.offer, "applied", [], {
    reason: "CREATION_OFFERED",
    change: stage(op, "offered"),
  });
  add(
    "consent",
    events.consent,
    "applied",
    [
      {
        kind: "open-create",
        op,
        subject: fixture.candidate.subject,
        challenge: events.consent.challenge,
      },
    ],
    { reason: "CREATION_ISSUED", change: stage(op, "create-issued") },
  );
  add("device created", events.created, "applied", [], {
    reason: "DEVICE_CREATION_RECORDED",
    change: stage(op, "device-created"),
  });
  return events;
}

function grant(
  ms: number,
  subject: string,
  context: ReplacementContext,
  revisionId = "initial",
  historyHead: string | null = null,
): StorageGrant {
  return {
    decidedAt: replacementAt(ms),
    binding: {
      ...replacementScope,
      subject,
      revision: revisionId,
      policyDigest: context.policy.policyDigest,
      historyHead,
    },
  };
}

function checkRegistration(p: Plan, events: Forms) {
  const { op, candidate: target } = events.offer;
  const verified = events.registration(p.time());
  p.add(
    "verify registration",
    verified,
    "applied",
    [
      {
        kind: "request-registration-storage",
        op,
        subject: target.subject,
        transaction: verified.transaction,
      },
    ],
    {
      reason: "REGISTRATION_VERIFIED",
      change: stage(op, "registration-verified"),
    },
  );
  return verified;
}

function authorizeRegistration(
  p: Plan,
  events: Forms,
  context: ReplacementContext,
) {
  const { op, candidate: target, authorizer } = events.offer;
  const transaction = events.authorizationRegistration.transaction;
  const storageGrant = grant(p.time(), target.subject, context);
  assert.equal(authorizer, fallback);
  return p.add(
    "authorize registration storage",
    events.authorizationRegistration,
    "applied",
    [
      {
        kind: "write-registration",
        op,
        subject: target.subject,
        transaction,
        grant: storageGrant,
      },
    ],
    {
      context,
      reason: "REGISTRATION_STORAGE_AUTHORIZED",
      change: (facts) => {
        facts.enrollments[op] = {
          op,
          transaction,
          keyIdentity: `${op}-key`,
          authority: {
            ...replacementScope,
            subject: target.subject,
            complete: true,
            links: [
              {
                ...replacementScope,
                subject: fallback,
                key: safe.fallback.key,
                at: storageGrant.decidedAt,
              },
            ],
          },
        };
        facts.stages[op] = "registration-writing";
      },
    },
  );
}

function persistRegistration(
  p: Plan,
  events: Forms,
  verified: ReturnType<Forms["registration"]>,
  authorizedAt: number,
  receipt: ReturnType<Forms["registrationStorage"]>,
  context: ReplacementContext,
) {
  const { op } = events.offer;
  const committedAt = replacementAt(authorizedAt);
  const assuranceAt = verified.assurance.at;
  assert.ok(assuranceAt);
  return p.add(
    "receive registration commit",
    receipt,
    "applied",
    [{ kind: "stored-pending", op, subject: candidate, committedAt }],
    {
      context,
      reason: "REGISTRATION_STORED_PENDING",
      change: (facts) => {
        const loss = facts.deviceLoss[op];
        const enrolled = facts.enrollments[op];
        assert.ok(enrolled);
        const { authority, keyIdentity, ...enrollment } = enrolled;
        facts.target = {
          lifecycle: "pendingProof",
          persistedAt: committedAt,
          assuranceAt,
          keyIdentity,
          enrollment,
          authority,
          usable: loss?.usable ?? "unknown",
          ...(loss ? { lossAt: loss.at } : {}),
        };
        facts.stages[op] = "pending-proof";
      },
    },
  );
}

function issueProof(
  p: Plan,
  events: Forms,
  issue: ReturnType<Forms["issueProof"]>,
  context: ReplacementContext,
) {
  const { op } = events.offer;
  p.add(
    "issue proof",
    issue,
    "applied",
    [
      {
        kind: "request-proof",
        op,
        subject: candidate,
        challenge: issue.challenge,
      },
    ],
    { context, reason: "PROOF_REQUESTED", change: stage(op, "proof-issued") },
  );
}

function checkProof(
  p: Plan,
  events: Forms,
  suffix: string,
  context: ReplacementContext,
) {
  const { op } = events.offer;
  const proofAt = p.time();
  const proof = events.verifyProof(proofAt, suffix);
  p.add(
    "verify assertion",
    proof,
    "applied",
    [
      {
        kind: "request-proof-storage",
        op,
        subject: candidate,
        transaction: proof.transaction,
      },
    ],
    { context, reason: "PROOF_VERIFIED", change: stage(op, "proof-verified") },
  );
  return proofAt;
}

function authorizeProof(
  p: Plan,
  events: Forms,
  suffix: string,
  context: ReplacementContext,
  revisionId?: string,
  historyHead?: string,
) {
  const { op } = events.offer;
  const payload = events.authorizeProof(suffix);
  return p.add(
    "authorize proof storage",
    payload,
    "applied",
    [
      {
        kind: "write-proof",
        op,
        subject: candidate,
        transaction: payload.transaction,
        grant: grant(p.time(), candidate, context, revisionId, historyHead),
      },
    ],
    {
      context,
      reason: "PROOF_STORAGE_AUTHORIZED",
      change: stage(op, "proof-writing"),
    },
  );
}

function activate(
  p: Plan,
  events: Forms,
  proofAt: number,
  authorizedAt: number,
  suffix: string,
  context: ReplacementContext,
) {
  const { op } = events.offer;
  const receipt = events.proofStorage("confirmed", suffix, authorizedAt);
  const ms = p.add(
    "receive proof commit",
    receipt,
    "applied",
    [
      {
        kind: "activated",
        op,
        subject: candidate,
        committedAt: replacementAt(authorizedAt),
      },
    ],
    {
      context,
      reason: "PROOF_STORED",
      change: (facts) => {
        assert.ok(facts.target);
        const witnessedAt = replacementAt(proofAt);
        facts.target.lifecycle = "active";
        facts.target.assuranceAt = witnessedAt;
        if (!facts.target.lossAt || facts.target.lossAt < witnessedAt)
          facts.target.usable = "yes";
        facts.stages[op] = "proved";
      },
    },
  );
  return { receipt, ms };
}

function authorizeRetirement(
  p: Plan,
  events: Forms,
  context: ReplacementContext,
  revisionId?: string,
  suffix = "",
) {
  const { op } = events.offer;
  const retirement = events.retire(suffix);
  return p.add(
    "authorize retirement",
    retirement,
    "applied",
    [
      {
        kind: "write-retirement",
        op,
        subject: source,
        transaction: retirement.transaction,
        grant: grant(p.time(), source, context, revisionId),
      },
    ],
    {
      context,
      reason: "RETIREMENT_STORAGE_AUTHORIZED",
      change: stage(op, "retirement-writing"),
    },
  );
}

function retire(
  p: Plan,
  events: Forms,
  authorizedAt: number,
  context: ReplacementContext,
  suffix = "",
) {
  const { op } = events.offer;
  const receipt = events.retirementStorage("confirmed", suffix, authorizedAt);
  const ms = p.add(
    "receive retirement commit",
    receipt,
    "applied",
    [
      {
        kind: "retired",
        op,
        subject: source,
        committedAt: replacementAt(authorizedAt),
      },
    ],
    {
      context,
      reason: "RETIREMENT_STORED",
      change: (facts) => {
        facts.source = "retired";
        close(op, "retired", "recorded")(facts);
      },
    },
  );
  return { receipt, ms };
}

function history(index: number): readonly Step[] {
  // The first 1,024 cases exhaust all combinations of these ten switches.
  const choices = (index ^ seed) >>> 0;
  const has = (bit: number) => (choices & (1 << bit)) !== 0;
  const abort = has(0);
  const cancel = has(1);
  const loss = has(2);
  const otherOwner = has(3);
  const unknownRegistration = has(4);
  const rollover = has(5);
  const replay = has(6);
  const retirementRace = has(7);
  const proofRetry = has(8);
  const unknownProof = has(9);
  const p = plan(10 + (index % 512), 1 + Math.floor(index / 512));
  const { add, time } = p;
  if (abort) {
    const prior = "prior";
    const before = replacementEvents(safe, prior);
    if (cancel) {
      creation(p, safe, prior);
      add("cancel after device creation", before.cancel, "applied", [], {
        reason: "ATTEMPT_CLOSED",
        change: close(prior, "cancelled", "recorded"),
      });
    } else {
      add("offer before deferral", before.offer, "applied", [], {
        reason: "CREATION_OFFERED",
        change: stage(prior, "offered"),
      });
      add("defer before consent", before.defer, "applied", [], {
        reason: "ATTEMPT_CLOSED",
        change: close(prior, "deferred", "none"),
      });
    }
    add(
      "late registration after close",
      before.registration(time()),
      "declined",
      [],
      {
        reason: "DEVICE_CREATION_REQUIRED",
      },
    );
  }
  if (otherOwner || (!abort && cancel)) {
    const before = creation(p, safe, "failed-write");
    checkRegistration(p, before);
    const decisionAt = authorizeRegistration(p, before, safe.context);
    const receipt = otherOwner
      ? before.registrationStorage("confirmed", "other-owner", decisionAt)
      : before.registrationStorage("failed");
    add(
      "reject confirmed foreign ownership or failed write",
      receipt,
      "applied",
      [],
      {
        reason: otherOwner
          ? "REGISTRATION_OWNERSHIP_UNSAFE"
          : "REGISTRATION_STORAGE_FAILED",
        change: close(before.offer.op, "failed", "recorded"),
      },
    );
  }

  const op = "replacement";
  const events = creation(p, safe, op);
  const verified = checkRegistration(p, events);
  if (replay) {
    add(
      "receipt cannot authorize registration",
      events.registrationStorage("confirmed", "unowned", time()),
      "declined",
      [],
      {
        reason: "REGISTRATION_STORAGE_NOT_PENDING",
      },
    );
  }
  const registrationAt = authorizeRegistration(p, events, safe.context);
  const policy = rollover ? renewed : safe.context;
  const revisionId = rollover ? revision.id : "initial";
  if (loss) {
    add(
      "record candidate loss before persistence",
      {
        kind: "record-loss",
        op,
        subject: candidate,
        usable: "no",
      },
      "applied",
      [{ kind: "loss-recorded", subject: candidate, op }],
      {
        context: policy,
        reason: "LOSS_RECORDED",
        change: (facts, ms) => {
          facts.deviceLoss[op] = { at: replacementAt(ms), usable: "no" };
        },
      },
    );
  }
  if (unknownRegistration) {
    const pending = events.registrationStorage("unknown");
    add(
      "registration write unknown",
      pending,
      "unknown",
      [
        {
          kind: "reconcile-registration",
          op,
          subject: candidate,
          transaction: verified.transaction,
        },
      ],
      {
        context: policy,
        reason: "REGISTRATION_STORAGE_UNRESOLVED",
        change: stage(op, "registration-unresolved"),
      },
    );
    if (replay) {
      add(
        "registration reconciliation is issued once",
        pending,
        "unknown",
        [],
        {
          context: policy,
          reason: "REGISTRATION_STORAGE_UNRESOLVED",
        },
      );
      add(
        "unowned does not settle an unknown write",
        events.registrationStorage("confirmed", "unowned", registrationAt),
        "unknown",
        [],
        { context: policy, reason: "REGISTRATION_STORAGE_UNRESOLVED" },
      );
    }
  }
  const owner = unknownRegistration ? "same-operation" : "unowned";
  if (replay) {
    add(
      "registration receipt has the wrong commit time",
      events.registrationStorage("confirmed", owner, time()),
      "declined",
      [],
      { context: policy, reason: "REGISTRATION_RECEIPT_TIME_MISMATCH" },
    );
  }
  const stored = events.registrationStorage("confirmed", owner, registrationAt);
  const storedAt = persistRegistration(
    p,
    events,
    verified,
    registrationAt,
    stored,
    policy,
  );
  if (replay) {
    add("duplicate registration receipt", stored, "duplicate", [], {
      context: policy,
      replay: storedAt,
      reason: "EVENT_ALREADY_RECORDED",
    });
    add("new event cannot store registration twice", stored, "declined", [], {
      context: policy,
      reason: "REGISTRATION_STORAGE_NOT_PENDING",
    });
  }
  if (retirementRace) {
    add("retire before proof", events.retire(), "declined", [], {
      context: policy,
      reason: "RETIREMENT_NOT_READY",
    });
  }

  let suffix = "";
  issueProof(p, events, events.issueProof(), policy);
  let proofAt = checkProof(p, events, suffix, policy);
  let proofGrantAt = authorizeProof(p, events, suffix, policy, revisionId);
  if (retirementRace) {
    add(
      "retire while proof write is pending",
      events.retire(),
      "declined",
      [],
      {
        context: policy,
        reason: "RETIREMENT_NOT_READY",
      },
    );
  }
  if (proofRetry) {
    add("proof write failed", events.proofStorage("failed"), "applied", [], {
      context: policy,
      reason: "PROOF_STORAGE_FAILED",
      change: stage(op, "pending-proof"),
    });
    suffix = "-retry";
    add(
      "failed proof challenge stays spent",
      events.issueProof(),
      "declined",
      [],
      {
        context: policy,
        reason: "INVALID_OR_REUSED_TOKEN",
      },
    );
    issueProof(p, events, events.issueProof(suffix), policy);
    proofAt = checkProof(p, events, suffix, policy);
    proofGrantAt = authorizeProof(p, events, suffix, policy, revisionId);
  }
  if (unknownProof) {
    const pending = events.proofStorage("unknown", suffix);
    add(
      "proof write unknown",
      pending,
      "unknown",
      [
        {
          kind: "reconcile-proof",
          op,
          subject: candidate,
          transaction: events.authorizeProof(suffix).transaction,
        },
      ],
      {
        context: policy,
        reason: "PROOF_STORAGE_UNKNOWN",
        change: stage(op, "proof-unresolved"),
      },
    );
    if (replay)
      add("proof reconciliation is issued once", pending, "unknown", [], {
        context: policy,
        reason: "PROOF_STORAGE_UNKNOWN",
      });
  }
  const proofPolicy =
    !rollover && proofRetry && unknownProof ? renewed : policy;
  const proofRevision = proofPolicy === renewed ? revision.id : "initial";
  const activated = activate(
    p,
    events,
    proofAt,
    proofGrantAt,
    suffix,
    proofPolicy,
  );
  if (replay) {
    add("duplicate activation", activated.receipt, "duplicate", [], {
      context: proofPolicy,
      replay: activated.ms,
      reason: "EVENT_ALREADY_RECORDED",
    });
    add("new event cannot activate twice", activated.receipt, "declined", [], {
      context: proofPolicy,
      reason: "PROOF_TRANSACTION_MISMATCH",
    });
  }
  if (retirementRace) {
    const decisionAt = authorizeRetirement(
      p,
      events,
      proofPolicy,
      proofRevision,
    );
    const retired = retire(p, events, decisionAt, current);
    add("duplicate retirement receipt", retired.receipt, "duplicate", [], {
      context: current,
      replay: retired.ms,
      reason: "EVENT_ALREADY_RECORDED",
    });
  } else {
    add(
      "retirement at current policy cutoff",
      events.retire(),
      "declined",
      [],
      {
        context: current,
        reason: "RETIREMENT_NOT_PERMITTED",
      },
    );
  }
  return p.steps;
}

class Mismatch extends Error {
  constructor(
    readonly step: Step,
    readonly check: string,
    cause: unknown,
  ) {
    super(`${step.label}: ${check}`, { cause });
  }
}

function run(
  fixture: ReplacementFixture,
  steps: readonly Step[],
  observe?: (result: TransitionResult) => TransitionResult,
): void {
  let state = fixture.state;
  let version = 0;
  let asOf = state.asOf;
  const originals = new Map<number, ReplacementEvent>();
  const baselineSubjects = fixture.state.credentials
    .map((row) => row.subject)
    .sort();
  const withTargetSubjects = [...baselineSubjects, candidate].sort();
  const facts: Facts = {
    target: null,
    source: "active",
    enrollments: {},
    deviceLoss: {},
    usable: "yes",
    stages: {},
  };
  for (const step of steps) {
    let check = "transition";
    try {
      let event: ReplacementEvent;
      if (step.replay !== undefined) {
        const original = originals.get(step.replay);
        if (original === undefined) throw new Error("missing original event");
        event = original;
      } else {
        event = replacementEvent(
          { ...state, version: version - (step.staleVersion ? 1 : 0) },
          step.payload,
          step.ms,
        );
        if (step.foreign) event = { ...event, [step.foreign]: "foreign" };
        originals.set(step.ms, event);
      }
      const transition = transitionReplacement(
        state,
        event,
        step.context ?? fixture.context,
      );
      const actual = observe?.(transition) ?? transition;
      check = "outcome";
      expect(actual.result).toBe(step.expected);
      check = "decision reason";
      assert.equal(actual.reason, step.reason);
      check = "effects";
      if (step.effects.length === 0) assert.equal(actual.effects.length, 0);
      else
        assert.deepEqual(
          actual.effects,
          step.effects.map((effect) => ({
            ...effect,
            ...replacementScope,
            basis: fixture.state.mode,
          })),
        );
      if (step.expected === "applied" || step.expected === "unknown") {
        version++;
        asOf = event.at;
        step.change?.(facts, step.ms);
      } else {
        check = "unchanged state";
        assert.deepEqual(actual.state, state);
      }
      state = actual.state;
      check = "state basis";
      assert.deepEqual(
        [state.version, state.asOf, state.rp, state.account, state.mode],
        [
          version,
          asOf,
          replacementScope.rp,
          replacementScope.account,
          fixture.state.mode,
        ],
      );
      check = "attempts";
      assert.equal(state.attempts.length, Object.keys(facts.stages).length);
      const observed = Object.fromEntries(
        state.attempts.map(({ id, stage }) => [
          id,
          stage.kind === "closed"
            ? {
                kind: stage.kind,
                cause: stage.cause,
                deviceCopy: stage.deviceCopy,
              }
            : stage.kind,
        ]),
      );
      assert.deepEqual(observed, facts.stages);
      for (const { id, deviceLoss, enrollment } of state.attempts) {
        check = "attempt device observation";
        assert.deepEqual(deviceLoss, facts.deviceLoss[id]);
        check = "enrollment identity and lineage";
        assert.deepEqual(enrollment, facts.enrollments[id]);
      }
      check = "credential subjects";
      const expectedSubjects = facts.target
        ? withTargetSubjects
        : baselineSubjects;
      assert.deepEqual(
        state.credentials.map((row) => row.subject).sort(),
        expectedSubjects,
      );
      check = "source retention and local usability";
      const expectedSource = {
        ...fixture.source,
        lifecycle: facts.source,
        usable: facts.usable,
        ...(facts.lossAt === undefined ? {} : { lossAt: facts.lossAt }),
      };
      assert.deepEqual(
        state.credentials.find((row) => row.subject === source),
        expectedSource,
      );
      check = "other credential rows retained";
      for (const existing of fixture.state.credentials) {
        if (existing.subject !== source)
          assert.deepEqual(
            state.credentials.find((row) => row.subject === existing.subject),
            existing,
          );
      }
      if (facts.target) {
        check = "replacement persistence and proof";
        const row = state.credentials.find((row) => row.subject === candidate);
        assert.ok(row);
        assert.deepEqual(
          [row.lifecycle, row.persistedAt, row.key, row.rp, row.account],
          [
            facts.target.lifecycle,
            facts.target.persistedAt,
            fixture.candidate.key,
            replacementScope.rp,
            replacementScope.account,
          ],
        );
        assert.equal(row.assurance.at, facts.target.assuranceAt);
        assert.equal(row.usable, facts.target.usable);
        assert.equal(row.lossAt, facts.target.lossAt);
        assert.equal(row.keyIdentity, facts.target.keyIdentity);
        assert.deepEqual(row.enrollment, facts.target.enrollment);
        assert.deepEqual(row.authority, facts.target.authority);
        assert.deepEqual(
          row.contexts,
          facts.target.usable === "yes"
            ? [fixture.candidate.device.scope.environment]
            : null,
        );
      }
    } catch (error) {
      throw new Mismatch(step, check, error);
    }
  }
}

function checkHistory(
  fixture: ReplacementFixture,
  trace: readonly Step[],
  name: string,
) {
  try {
    run(fixture, trace);
  } catch (error) {
    if (!(error instanceof Mismatch)) throw error;
    // Keep the first failing assertion. Never regenerate a trace during reduction.
    let reduced = trace.slice(0, trace.indexOf(error.step) + 1);
    for (let i = 0; i < reduced.length - 1;) {
      const shorter = reduced.filter((_, index) => index !== i);
      try {
        run(fixture, shorter);
      } catch (next) {
        if (
          next instanceof Mismatch &&
          next.step === error.step &&
          next.check === error.check
        ) {
          reduced = shorter;
          i = 0;
          continue;
        }
      }
      i++;
    }
    const sequence = reduced.map((step) => ({
      ms: step.ms,
      event: step.payload.kind,
      op: "op" in step.payload ? step.payload.op : undefined,
      label: step.label,
      expected: step.expected,
      reason: step.reason,
      replay: step.replay,
      foreign: step.foreign,
      staleVersion: step.staleVersion,
      policy:
        step.context === current
          ? "retirement-disabled"
          : step.context === renewed
            ? "renewed"
            : undefined,
    }));
    throw new Error(
      `${name}; seed=0x${seed.toString(16)}; minimized=${JSON.stringify(sequence)}; ${error.message}`,
      { cause: error },
    );
  }
}

for (let start = 0; start < cases; start += 1024) {
  const end = Math.min(start + 1024, cases);
  it(`preserves replacement invariants in histories ${start} through ${end - 1} of ${cases}`, ({
    task,
  }) => {
    let index = start;
    for (; index < end; index++)
      checkHistory(safe, history(index), `case=${index}`);
    task.meta.latchmapRelease = {
      kind: "histories",
      span: { first: start, count: index - start, seed },
    };
  });
}

it("does not open creation on a last path without coexistence evidence", () => {
  const p = plan();
  const events = replacementEvents(last);
  p.add("offer last path", events.offer, "declined", [], {
    reason: "CREATION_CONTINUITY_UNCONFIRMED",
  });
  p.add("consent cannot bypass offer", events.consent, "declined", [], {
    reason: "ATTEMPT_NOT_FOUND",
  });
  checkHistory(last, p.steps, "last path");
});

it("rejects foreign events and a stale state version before opening creation", () => {
  const p = plan();
  const events = replacementEvents(safe);
  const op = events.offer.op;
  p.add("foreign RP", events.offer, "declined", [], {
    foreign: "rp",
    reason: "EVENT_OWNER_MISMATCH",
  });
  p.add("foreign account", events.offer, "declined", [], {
    foreign: "account",
    reason: "EVENT_OWNER_MISMATCH",
  });
  p.add("offer", events.offer, "applied", [], {
    reason: "CREATION_OFFERED",
    change: stage(op, "offered"),
  });
  p.add("stale consent", events.consent, "declined", [], {
    staleVersion: true,
    reason: "STALE_STATE_VERSION",
  });
  p.add(
    "consent",
    events.consent,
    "applied",
    [
      {
        kind: "open-create",
        op,
        subject: candidate,
        challenge: events.consent.challenge,
      },
    ],
    { reason: "CREATION_ISSUED", change: stage(op, "create-issued") },
  );
  checkHistory(safe, p.steps, "scope and version");
});

it("the ownership oracle rejects a false acceptance for a foreign account", ({
  task,
}) => {
  const p = plan();
  p.add("foreign account", replacementEvents(safe).offer, "declined", [], {
    foreign: "account",
    reason: "EVENT_OWNER_MISMATCH",
  });
  run(safe, p.steps);
  expect(() =>
    run(safe, p.steps, (result) => ({ ...result, result: "applied" })),
  ).toThrow(expect.objectContaining({ check: "outcome" }));
  task.meta.latchmapRelease = { kind: "fault", fault: "ownership" };
});

it("preserves a possible device copy after cancellation and never commits it", () => {
  const p = plan();
  const events = replacementEvents(safe);
  const op = events.offer.op;
  p.add("offer", events.offer, "applied", [], {
    reason: "CREATION_OFFERED",
    change: stage(op, "offered"),
  });
  p.add(
    "consent",
    events.consent,
    "applied",
    [
      {
        kind: "open-create",
        op,
        subject: candidate,
        challenge: events.consent.challenge,
      },
    ],
    { reason: "CREATION_ISSUED", change: stage(op, "create-issued") },
  );
  p.add("cancel before device callback", events.cancel, "applied", [], {
    reason: "ATTEMPT_CLOSED",
    change: close(op, "cancelled", "possible"),
  });
  p.add("late bound device creation", events.created, "applied", [], {
    change: close(op, "cancelled", "recorded"),
    reason: "LATE_DEVICE_CREATION",
  });
  p.add("second device callback", events.created, "declined", [], {
    reason: "DEVICE_CREATION_ALREADY_RECORDED",
  });
  p.add(
    "late verified response",
    events.registration(p.time()),
    "declined",
    [],
    {
      reason: "DEVICE_CREATION_REQUIRED",
    },
  );
  p.add(
    "late storage confirmation",
    events.registrationStorage(),
    "declined",
    [],
    {
      reason: "REGISTRATION_STORAGE_NOT_PENDING",
    },
  );
  checkHistory(safe, p.steps, "late device callback");
});

function emergencyContext(effectiveMs: number, refusedAlgorithm = -7) {
  const incident: PolicyIncident = {
    id: "algorithm-refusal",
    effective: replacementAt(effectiveMs),
    suspectedSince: replacementAt(0),
    selector: { kind: "algorithm", alg: refusedAlgorithm },
    priorDigest: null,
    rationale: "Synthetic emergency.",
  };
  const prior = safe.context.policy.document;
  const document = {
    ...prior,
    incidents: [incident],
    revisions: [
      ...prior.revisions,
      {
        ...revision,
        id: "incident-freeze",
        effective: incident.effective,
        mode: "freeze",
        register: [],
        authenticate: [-7, -257].filter((alg) => alg !== refusedAlgorithm),
        distrust: [refusedAlgorithm],
      } as const,
    ],
  };
  const head = policyDigests.incident(document.rp, incident);
  const anchor = {
    rp: document.rp,
    head,
    policyDigest: policyDigests.policy(document),
  };
  return {
    head,
    context: {
      ...safe.context,
      policy: compilePolicy(document, policyDigests, anchor),
      currentAnchor: anchor,
    },
  };
}

function review(
  p: Plan,
  path: CredentialRecoveryPath,
  eligibility: Eligibility,
  reason: string,
  context: ReplacementContext,
) {
  p.add(
    `review ${path.subject}: ${eligibility}`,
    { kind: "review-recovery", method: "credential", path },
    eligibility === "unknown" ? "unknown" : "applied",
    [{ kind: "recovery-reviewed", subject: path.subject, eligibility }],
    { reason, context },
  );
}

function readyForProof(p: Plan, fixture: ReplacementFixture, op: string) {
  const { context } = fixture;
  const events = creation(p, fixture, op);
  const registration = checkRegistration(p, events);
  const registrationAt = authorizeRegistration(p, events, context);
  persistRegistration(
    p,
    events,
    registration,
    registrationAt,
    events.registrationStorage("confirmed", "unowned", registrationAt),
    context,
  );
  return events;
}

it("requires fresh independent proof authority after an emergency cutoff", () => {
  const { head, context } = emergencyContext(24, -8);
  // Before the cutoff, independence is not required for ordinary proof authority.
  const dependent = {
    ...safe.source,
    assurance: { ...safe.source.assurance, independent: false },
  };
  const fixture = {
    ...safe,
    source: dependent,
    context,
    state: { ...safe.state, credentials: [dependent, safe.fallback] },
  };
  const p = plan(10, 2);
  const events = readyForProof(p, fixture, "emergency-proof");
  issueProof(p, events, events.issueProof("", dependent.subject), context);
  p.add(
    "assertion cannot change bound authority",
    events.verifyProof(p.time()),
    "declined",
    [],
    { reason: "PROOF_AUTHORIZER_NOT_INDEPENDENT" },
  );
  p.add(
    "emergency challenge cannot use dependent authority",
    events.issueProof("-dependent", dependent.subject),
    "declined",
    [],
    { reason: "PROOF_AUTHORIZER_NOT_INDEPENDENT" },
  );
  review(p, dependent, "no", "ASSURANCE_NOT_MET", context);
  review(p, safe.fallback, "yes", "EXECUTION_PERMITTED", context);

  const suffix = "-independent";
  issueProof(p, events, events.issueProof(suffix, fallback), context);
  p.add(
    "another enrolled key cannot satisfy the challenge",
    {
      ...events.verifyProof(p.time(), suffix),
      keyIdentity: "other-enrollment",
    },
    "declined",
    [],
    { reason: "PROOF_SCOPE_MISMATCH" },
  );
  const proof = events.verifyProof(p.time(), suffix);
  p.add(
    "proof options are not witness assurance",
    { ...proof, assurance: { ...proof.assurance, uv: false } },
    "declined",
    [],
    { reason: "PROOF_UV_REQUIRED" },
  );
  const proofAt = checkProof(p, events, suffix, context);
  p.add(
    "proof receipt cannot skip authorization",
    events.proofStorage("confirmed", suffix, p.time()),
    "declined",
    [],
    { reason: "PROOF_TRANSACTION_MISMATCH" },
  );
  const proofGrantAt = authorizeProof(
    p,
    events,
    suffix,
    context,
    "incident-freeze",
    head,
  );
  p.add(
    "device is lost while the proof receipt is in flight",
    {
      kind: "record-loss",
      op: events.offer.op,
      subject: candidate,
      usable: "no",
    },
    "applied",
    [{ kind: "loss-recorded", subject: candidate, op: events.offer.op }],
    {
      reason: "LOSS_RECORDED",
      change: (facts, ms) => {
        assert.ok(facts.target);
        facts.target.usable = "no";
        facts.target.lossAt = replacementAt(ms);
        facts.deviceLoss[events.offer.op] = {
          at: replacementAt(ms),
          usable: "no",
        };
      },
    },
  );
  activate(p, events, proofAt, proofGrantAt, suffix, context);
  checkHistory(fixture, p.steps, "emergency proof");
});

for (const resolves of ["confirmed", "failed"] as const) {
  it(`keeps recovery separate from ${resolves} retirement across an emergency cutoff`, () => {
    const { context } = emergencyContext(26);
    const fixture = { ...safe, context };
    const p = plan();
    const events = readyForProof(p, fixture, "emergency-retirement");
    issueProof(p, events, events.issueProof(), context);
    const proofAt = checkProof(p, events, "", context);
    const proofGrantAt = authorizeProof(p, events, "", context);
    activate(p, events, proofAt, proofGrantAt, "", context);

    review(p, safe.source, "yes", "EXECUTION_PERMITTED", context);
    const retirementAt = authorizeRetirement(p, events, context);
    review(
      p,
      safe.source,
      "unknown",
      "RECOVERY_CREDENTIAL_UNRESOLVED",
      context,
    );
    const op = events.offer.op;
    const pending = events.retirementStorage("unknown");
    p.add(
      "retirement outcome is unknown",
      pending,
      "unknown",
      [
        {
          kind: "reconcile-retirement",
          op,
          subject: source,
          transaction: pending.transaction,
        },
      ],
      {
        reason: "RETIREMENT_STORAGE_UNKNOWN",
        change: stage(op, "retirement-unresolved"),
      },
    );
    review(
      p,
      safe.source,
      "unknown",
      "RECOVERY_CREDENTIAL_UNRESOLVED",
      context,
    );
    p.add(
      "new event cannot repeat retirement reconciliation",
      pending,
      "unknown",
      [],
      {
        reason: "RETIREMENT_STORAGE_UNKNOWN",
      },
    );
    review(p, safe.source, "no", "DISTRUSTED_KEY", context);
    review(p, safe.fallback, "yes", "EXECUTION_PERMITTED", context);
    if (resolves === "failed") {
      p.add(
        "source device is lost while retirement is unresolved",
        events.loss,
        "applied",
        [{ kind: "loss-recorded", subject: source }],
        {
          reason: "LOSS_RECORDED",
          change: (facts, ms) => {
            facts.usable = "no";
            facts.lossAt = replacementAt(ms);
          },
        },
      );
      review(p, safe.source, "no", "RECOVERY_CREDENTIAL_UNAVAILABLE", context);
    }
    p.add(
      "retirement receipt cannot name another instant",
      events.retirementStorage("confirmed", "", p.time()),
      "declined",
      [],
      { reason: "RETIREMENT_TRANSACTION_MISMATCH" },
    );
    if (resolves === "confirmed") retire(p, events, retirementAt, context);
    else
      p.add(
        "retirement rolls back after the cutoff",
        events.retirementStorage("failed"),
        "applied",
        [],
        {
          reason: "RETIREMENT_STORAGE_FAILED",
          change: stage(op, "proved"),
        },
      );
    review(
      p,
      safe.source,
      "no",
      resolves === "failed"
        ? "RECOVERY_CREDENTIAL_UNAVAILABLE"
        : "DISTRUSTED_KEY",
      context,
    );
    checkHistory(fixture, p.steps, `emergency retirement: ${resolves}`);
  });
}

it("cannot authorize a checked registration at the policy cutoff", () => {
  const fixture = makeReplacementFixture({
    policyRevision: { ...revision, effective: replacementAt(14) },
  });
  const p = plan();
  const events = creation(p, fixture, "stale-registration");
  checkRegistration(p, events);
  const at = p.time();
  p.add(
    "new policy cannot authorize the old ceremony",
    events.authorizationRegistration,
    "declined",
    [],
    {
      reason: "STALE_BINDING",
    },
  );
  p.add(
    "delayed receipt cannot substitute for the missing grant",
    events.registrationStorage("confirmed", "unowned", at),
    "declined",
    [],
    { reason: "REGISTRATION_STORAGE_NOT_PENDING" },
  );
  checkHistory(fixture, p.steps, "registration cutoff");
});
