import assert from "node:assert/strict";
import type { PolicyRevision } from "@latchmap/core/policy-types";
import type {
  CreationEvent,
  CompletionEvent,
  Effect,
  ReplacementContext,
  ReplacementEvent,
  ReplacementState,
  TransitionResult,
} from "@latchmap/core/replacement-types";
import { expect, it } from "vitest";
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

const seed = 0x912c8d1f;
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
const { source, fallback, candidate } = replacementSubjects;

type Result = TransitionResult["result"];
type Payload = CreationEvent | CompletionEvent;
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
  };
  source: "active" | "retired";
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
  readonly change?: (facts: Facts, ms: number) => void;
  readonly context?: ReplacementContext;
  readonly replay?: number;
  readonly foreign?: "rp" | "account";
  readonly staleVersion?: true;
};
type StepOptions = Pick<
  Step,
  "change" | "context" | "replay" | "foreign" | "staleVersion"
>;
type Plan = {
  readonly steps: readonly Step[];
  readonly time: () => number;
  readonly add: (
    label: string,
    payload: Payload,
    expected: Result,
    effects?: readonly Effect[],
    options?: StepOptions,
  ) => number;
};

function plan(start = 10, stride = 1): Plan {
  const steps: Step[] = [];
  const time = () => start + steps.length * stride;
  function add(
    label: string,
    payload: Payload,
    expected: Result,
    effects: readonly Effect[] = [],
    options: StepOptions = {},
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
  add("offer", events.offer, "applied", [], { change: stage(op, "offered") });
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
    { change: stage(op, "create-issued") },
  );
  add("device created", events.created, "applied", [], {
    change: stage(op, "device-created"),
  });
  return events;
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
  const staleRegistration = has(5);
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
        change: close(prior, "cancelled", "recorded"),
      });
    } else {
      add("offer before deferral", before.offer, "applied", [], {
        change: stage(prior, "offered"),
      });
      add("defer before consent", before.defer, "applied", [], {
        change: close(prior, "deferred", "none"),
      });
    }
    add(
      "late registration after close",
      before.registration(time()),
      "declined",
    );
  }
  if (otherOwner || (!abort && cancel)) {
    const lost = "failed-write";
    const rejected = {
      ...safe,
      candidate: { ...safe.candidate, subject: "unavailable-target" },
    };
    const before = creation(p, rejected, lost);
    const verified = before.registration(time());
    add(
      "verify abandoned registration",
      verified,
      "applied",
      [
        {
          kind: "request-registration-storage",
          op: lost,
          subject: rejected.candidate.subject,
          transaction: verified.transaction,
        },
      ],
      { change: stage(lost, "registration-verified") },
    );
    const result = otherOwner
      ? before.registrationStorage("confirmed", "other-owner")
      : before.registrationStorage("failed");
    add(
      otherOwner
        ? "other owner supplies confirmation"
        : "registration write failed",
      result,
      "applied",
      [],
      { change: close(lost, "failed", "recorded") },
    );
  }

  const op = "replacement";
  const events = creation(p, safe, op);
  const registrationAt = time();
  const verified = events.registration(registrationAt);
  add(
    "verify registration",
    verified,
    "applied",
    [
      {
        kind: "request-registration-storage",
        op,
        subject: candidate,
        transaction: verified.transaction,
      },
    ],
    { change: stage(op, "registration-verified") },
  );
  if (loss) {
    add(
      "local loss before commit",
      events.loss,
      "applied",
      [{ kind: "loss-recorded", subject: source }],
      {
        change: (facts, ms) => {
          facts.usable = "no";
          facts.lossAt = replacementAt(ms);
        },
      },
    );
  }
  if (unknownRegistration) {
    add(
      "registration write unknown",
      events.registrationStorage("unknown"),
      "unknown",
      [{ kind: "reconcile-registration", op, subject: candidate }],
      { change: stage(op, "registration-unresolved") },
    );
    if (replay) {
      add(
        "unowned does not settle an unknown write",
        events.registrationStorage(),
        "unknown",
        [{ kind: "reconcile-registration", op, subject: candidate }],
      );
    }
  }
  const stored = events.registrationStorage(
    "confirmed",
    unknownRegistration ? "same-operation" : "unowned",
  );
  if (staleRegistration) {
    add(
      "stale registration confirmation",
      stored,
      "unknown",
      [{ kind: "reconcile-registration", op, subject: candidate }],
      { context: current, change: stage(op, "registration-unresolved") },
    );
    return p.steps;
  }
  const storedAt = add(
    "registration commit",
    stored,
    "applied",
    [{ kind: "stored-pending", op, subject: candidate }],
    {
      change: (facts, ms) => {
        facts.target = {
          lifecycle: "pendingProof",
          persistedAt: replacementAt(ms),
          assuranceAt: replacementAt(registrationAt),
        };
        facts.stages[op] = "pending-proof";
      },
    },
  );
  if (replay) {
    add("duplicate registration commit", stored, "duplicate", [], {
      replay: storedAt,
    });
    add("second registration commit under a new event ID", stored, "declined");
  }
  if (retirementRace) add("retire before proof", events.retire(), "declined");

  let suffix = "";
  let proofAt = 0;
  function requestProof() {
    const issue = events.issueProof(suffix);
    add(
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
      { change: stage(op, "proof-issued") },
    );
    proofAt = time();
    const proof = events.verifyProof(proofAt, suffix);
    add(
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
      { change: stage(op, "proof-verified") },
    );
  }
  requestProof();
  if (retirementRace) {
    add("retire while proof write is pending", events.retire(), "declined");
  }
  if (proofRetry) {
    add("proof write failed", events.proofStorage("failed"), "applied", [], {
      change: stage(op, "pending-proof"),
    });
    suffix = "-retry";
    add("failed proof challenge stays spent", events.issueProof(), "declined");
    requestProof();
  }
  if (unknownProof) {
    add(
      "proof write unknown",
      events.proofStorage("unknown", suffix),
      "unknown",
      [{ kind: "reconcile-proof", op, subject: candidate }],
      { change: stage(op, "proof-unresolved") },
    );
  }
  const completed = events.proofStorage("confirmed", suffix);
  if (proofRetry && unknownProof && !retirementRace) {
    add("stale proof storage confirmation", completed, "declined", [], {
      context: current,
    });
    return p.steps;
  }
  const activated = add(
    "proof committed",
    completed,
    "applied",
    [{ kind: "activated", op, subject: candidate }],
    {
      change: (facts) => {
        assert.ok(facts.target);
        facts.target = {
          ...facts.target,
          lifecycle: "active",
          assuranceAt: replacementAt(proofAt),
        };
        facts.stages[op] = "proved";
      },
    },
  );
  if (replay) {
    add("duplicate activation", completed, "duplicate", [], {
      replay: activated,
    });
    add("second proof commit under a new event ID", completed, "declined");
  }
  if (retirementRace) {
    const retired = events.retire();
    const retiredAt = add(
      "retire after proof",
      retired,
      "applied",
      [{ kind: "retired", op, subject: source }],
      {
        change: (facts) => {
          facts.source = "retired";
          close(op, "retired", "recorded")(facts);
        },
      },
    );
    add("duplicate retirement", retired, "duplicate", [], {
      replay: retiredAt,
    });
  } else {
    add(
      "retirement at current policy cutoff",
      events.retire(),
      "declined",
      [],
      {
        context: current,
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

function run(fixture: ReplacementFixture, steps: readonly Step[]): void {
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
      const actual = transitionReplacement(
        state,
        event,
        step.context ?? fixture.context,
      );
      check = "outcome";
      expect(actual.result).toBe(step.expected);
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
      if (expectedSubjects.includes(fallback)) {
        check = "fallback retained";
        assert.deepEqual(
          state.credentials.find((row) => row.subject === fallback),
          fixture.fallback,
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
        assert.equal(
          row.usable,
          facts.target.lifecycle === "active" ? "yes" : "unknown",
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
      replay: step.replay,
      foreign: step.foreign,
      staleVersion: step.staleVersion,
      currentPolicy: step.context === current || undefined,
    }));
    throw new Error(
      `${name}; seed=0x${seed.toString(16)}; minimized=${JSON.stringify(sequence)}; ${error.message}`,
      { cause: error },
    );
  }
}

for (let start = 0; start < cases; start += 1024) {
  const end = Math.min(start + 1024, cases);
  it(`preserves replacement invariants in histories ${start} through ${end - 1} of ${cases}`, () => {
    for (let index = start; index < end; index++)
      checkHistory(safe, history(index), `case=${index}`);
  });
}

it("does not open creation on a last path without coexistence evidence", () => {
  const p = plan();
  const events = replacementEvents(last);
  p.add("offer last path", events.offer, "declined");
  p.add("consent cannot bypass offer", events.consent, "declined");
  checkHistory(last, p.steps, "last path");
});

it("rejects foreign events and a stale state version before opening creation", () => {
  const p = plan();
  const events = replacementEvents(safe);
  const op = events.offer.op;
  p.add("foreign RP", events.offer, "declined", [], { foreign: "rp" });
  p.add("foreign account", events.offer, "declined", [], {
    foreign: "account",
  });
  p.add("offer", events.offer, "applied", [], { change: stage(op, "offered") });
  p.add("stale consent", events.consent, "declined", [], {
    staleVersion: true,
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
    { change: stage(op, "create-issued") },
  );
  checkHistory(safe, p.steps, "scope and version");
});

it("preserves a possible device copy after cancellation and never commits it", () => {
  const p = plan();
  const events = replacementEvents(safe);
  const op = events.offer.op;
  p.add("offer", events.offer, "applied", [], { change: stage(op, "offered") });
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
    { change: stage(op, "create-issued") },
  );
  p.add("cancel before device callback", events.cancel, "applied", [], {
    change: close(op, "cancelled", "possible"),
  });
  p.add("late bound device creation", events.created, "unknown", [
    { kind: "reconcile-registration", op, subject: candidate },
  ]);
  p.add("late verified response", events.registration(p.time()), "declined");
  p.add("late storage confirmation", events.registrationStorage(), "declined");
  checkHistory(safe, p.steps, "late device callback");
});
