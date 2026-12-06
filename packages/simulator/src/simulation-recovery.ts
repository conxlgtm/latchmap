import {
  accountAccess,
  modeledContext,
  type AccountAccess,
} from "@latchmap/auditor/account-view";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { winsDecision, type DrawAccount } from "./draw.ts";
import type { EventOrder } from "./event-order.ts";
import type { SimulationStage } from "./public-result.ts";
import type { createRecoveryWorkload } from "./recovery-workload.ts";
import type { ModelAccount } from "./simulation-facts.ts";
import type { Profile, SimulationInput } from "./simulation-plan.ts";

type Recovery = Extract<Profile["recovery"], { mode: "enabled" }>;
type Retry = SimulationInput["scenario"]["retry"]["recovery"];
export type RecoveryTurn = EventOrder &
  (
    | { kind: "recovery-contact"; attempt: number }
    | { kind: "recovery-complete"; attempt: number; method: string }
  );

export function accountRecovery(input: {
  readonly config: Recovery;
  readonly retry: Retry;
  readonly workload: ReturnType<typeof createRecoveryWorkload>;
  readonly endMs: number;
  readonly policy: CompiledPolicy;
  readonly model: ModelAccount;
  readonly draw: DrawAccount;
  readonly scope: (
    atMs: number,
    phase: "opportunity",
    subject: string | null,
  ) => EventOrder;
  readonly enqueue: (next: RecoveryTurn, cause: EventOrder) => void;
  readonly blocked: (stage: SimulationStage, event: EventOrder) => boolean;
  readonly note: (
    at: number,
    phase: EventOrder["phase"],
    event: string,
    reason: string,
  ) => void;
}) {
  const {
    config,
    retry,
    workload,
    model,
    policy,
    draw,
    scope,
    enqueue,
    blocked,
    note,
  } = input;
  workload.addAccount();
  let needed = false;
  let arrived = false;
  let completed = false;
  let directRestored = false;
  let direct: AccountAccess["direct"] = "unknown";

  function contact(cause: EventOrder, delaySeconds: number, attempt: number) {
    enqueue(
      {
        ...scope(cause.atMs + delaySeconds * 1_000, "opportunity", null),
        kind: "recovery-contact",
        attempt,
      },
      cause,
    );
  }

  function observe(value: AccountAccess["direct"], event: EventOrder) {
    direct = value;
    if (!needed && direct === "no") {
      needed = true;
      workload.record(event.atMs, "firstNeeds");
      note(
        event.atMs,
        event.phase,
        "recovery-need",
        "CONFIRMED_NO_DIRECT_ACCESS",
      );
      if (config.contactBps !== 0)
        contact(event, config.contactDelaySeconds, 0);
    } else if (needed && !completed && direct === "yes" && !directRestored) {
      directRestored = true;
      workload.record(event.atMs, "directRestored");
      note(event.atMs, event.phase, "recovery-need", "DIRECT_ACCESS_RESUMED");
    }
  }

  function again(event: RecoveryTurn) {
    if (retry.mode === "bounded" && event.attempt + 1 < retry.maxAttempts)
      contact(event, retry.cooldownSeconds, event.attempt + 1);
  }

  function eventNote(event: RecoveryTurn, reason: string) {
    note(event.atMs, event.phase, event.kind, reason);
  }

  function handle(event: RecoveryTurn) {
    const { atMs, attempt } = event;
    const context = modeledContext(policy, new Date(atMs).toISOString());
    let method: string | undefined;
    const access = accountAccess(
      model.bundle,
      model.evidence,
      context,
      (path) => {
        if (path.kind !== "recovery" || path.status !== "yes") return;
        if (event.kind === "recovery-complete" && path.subject !== event.method)
          return;
        if (method !== undefined && path.subject >= method) return;
        if (
          winsDecision(
            draw,
            { kind: "recovery-eligible", method: path.subject },
            config.eligibleBps,
          )
        )
          method = path.subject;
      },
    );
    observe(access.direct, event);
    if (access.direct === "yes") {
      eventNote(event, "DIRECT_ACCESS_RESUMED");
      return;
    }
    if (access.direct === "unknown") {
      if (event.kind === "recovery-complete")
        workload.record(atMs, "failedAttempts");
      eventNote(event, "RECOVERY_NEED_UNRESOLVED");
      return;
    }
    if (event.kind === "recovery-contact") {
      if (
        !winsDecision(
          draw,
          {
            kind: "recovery-contact",
            method: null,
            opportunityIndex: 0,
            attemptIndex: attempt,
          },
          config.contactBps,
        )
      ) {
        eventNote(event, "NO_HELP_CONTACT");
        return;
      }
      workload.record(atMs, arrived ? "repeatContacts" : "firstContacts");
      arrived = true;
      if (blocked("recovery-contact", event)) {
        again(event);
        return;
      }
      if (method === undefined) {
        eventNote(
          event,
          access.recovery === "unknown"
            ? "RECOVERY_PATH_UNRESOLVED"
            : "NO_ELIGIBLE_MODELED_RECOVERY",
        );
        return;
      }
      workload.record(atMs, "attempts");
      eventNote(event, "RECOVERY_PENDING");
      enqueue(
        {
          ...scope(
            atMs + config.completionDelaySeconds * 1_000,
            "opportunity",
            method,
          ),
          kind: "recovery-complete",
          method,
          attempt,
        },
        event,
      );
      return;
    }
    if (method === undefined) {
      workload.record(atMs, "failedAttempts");
      eventNote(event, "RECOVERY_PATH_NO_LONGER_QUALIFIES");
      return;
    }
    if (blocked("recovery-complete", event)) {
      workload.record(atMs, "failedAttempts");
      again(event);
      return;
    }
    if (
      !winsDecision(
        draw,
        {
          kind: "recovery-complete",
          method,
          opportunityIndex: 0,
          attemptIndex: attempt,
        },
        config.completeBps,
      )
    ) {
      workload.record(atMs, "failedAttempts");
      eventNote(event, "MODELED_RECOVERY_FAILED");
      again(event);
      return;
    }
    completed = true;
    workload.record(atMs, "completed");
    eventNote(event, "MODELED_INDEPENDENT_RECOVERY_COMPLETED");
  }

  return {
    observe,
    handle,
    finish() {
      if (needed && !completed && direct !== "yes")
        workload.record(input.endMs - 1, "unresolvedAtHorizon");
    },
  };
}
