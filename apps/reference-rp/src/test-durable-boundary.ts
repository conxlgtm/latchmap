import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "pg";
import { decideAuthority } from "./authority-scope.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import type { RoutineKey } from "./routine-evidence.ts";
import type { StorageAccess } from "./transaction.ts";

type Target =
  | { readonly kind: "options"; readonly request: string }
  | {
      readonly kind:
        | "registration_claim"
        | "registration_save"
        | "proof_claim"
        | "proof_save";
      readonly operation: string;
    };
type Position = "before_commit" | "after_commit";
type Action = "commit" | "rollback" | "lose_ack";
type Release = Action | "backend_stopped";

const capturedState = {
  options: "open",
  registration_claim: "open",
  registration_save: "pending_proof",
  proof_claim: "pending_proof",
  proof_save: "proved",
} satisfies Record<Target["kind"], string>;

async function atBoundary(client: Client, target: Target): Promise<boolean> {
  const key = target.kind === "options" ? "idempotency_key" : "operation_id";
  const reference =
    target.kind === "options" ? target.request : target.operation;
  const claim =
    target.kind === "registration_claim"
      ? "registration"
      : target.kind === "proof_claim"
        ? "proof"
        : null;
  const { rows } = await client.query<{ matched: boolean }>(
    `SELECT EXISTS (
       SELECT FROM latchmap_rp.operations AS operation
       WHERE operation.rp_id = $1 AND operation.purpose = 'migration' AND operation.state = $2
         AND operation.${key} = $3
         AND ($4::text IS NULL OR EXISTS (
           SELECT FROM latchmap_rp.challenges AS challenge
           WHERE (challenge.rp_id, challenge.account_id, challenge.operation_id) =
                 (operation.rp_id, operation.account_id, operation.operation_id)
             AND challenge.purpose = $4 AND challenge.state = 'claimed'
         ))
     ) AS matched`,
    [rpId, capturedState[target.kind], reference, claim],
  );
  return rows[0]?.matched === true;
}

export function testDurableBoundary(storage: StorageAccess) {
  type Hold = {
    target: Target;
    position: Position;
    entered: PromiseWithResolvers<number | undefined>;
    release: PromiseWithResolvers<Release>;
    taken: boolean;
    cancel(): void;
  };
  let armed: Hold | undefined;

  const access: StorageAccess = (task) => {
    if (armed === undefined) return storage(task);
    return storage((client, control) => {
      const hold = armed;
      let wasAtBoundary = false;
      return task(client, async (statement) => {
        if (statement === "BEGIN") {
          const result = await control(statement);
          if (hold !== undefined && armed === hold)
            wasAtBoundary = await atBoundary(client, hold.target);
          return result;
        }
        if (
          statement !== "COMMIT" ||
          hold === undefined ||
          armed !== hold ||
          hold.taken ||
          wasAtBoundary ||
          !(await atBoundary(client, hold.target)) ||
          armed !== hold ||
          hold.taken
        )
          return control(statement);
        hold.taken = true;
        const {
          rows: [backend],
        } = await client.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        if (backend === undefined)
          throw new LabFault("LAB_TEST_BACKEND_UNAVAILABLE", 3);
        if (hold.position === "after_commit") {
          const result = await control("COMMIT");
          if (result.command !== "COMMIT") return result;
          hold.entered.resolve(backend.pid);
          if ((await hold.release.promise) === "lose_ack")
            throw new LabFault("LAB_TEST_COMMIT_REPLY_LOST", 3);
          return result;
        }
        hold.entered.resolve(backend.pid);
        switch (await hold.release.promise) {
          case "commit":
            return control("COMMIT");
          case "rollback":
            return control("ROLLBACK");
          case "backend_stopped":
            throw new LabFault("LAB_TEST_BACKEND_STOPPED", 3);
          case "lose_ack":
            throw new LabFault("LAB_TEST_BOUNDARY_ACTION_INVALID", 3);
        }
      });
    });
  };

  function pauseMigration(
    target: Target,
    position: Position = "before_commit",
  ) {
    if (armed !== undefined)
      throw new LabFault("LAB_TEST_BOUNDARY_ALREADY_ARMED", 3);
    const entered = Promise.withResolvers<number | undefined>();
    const release = Promise.withResolvers<Release>();
    const hold: Hold = {
      target,
      position,
      entered,
      release,
      taken: false,
      cancel,
    };
    const timer = setTimeout(cancel, 8_000).unref();
    armed = hold;

    function resume(action: Action = "commit"): void {
      if (armed !== hold) return;
      if (
        (position === "before_commit" && action === "lose_ack") ||
        (position === "after_commit" &&
          action !== "commit" &&
          action !== "lose_ack")
      )
        throw new LabFault("LAB_TEST_BOUNDARY_ACTION_INVALID", 3);
      releaseHeld(action);
    }
    function releaseHeld(action: Release): void {
      armed = undefined;
      clearTimeout(timer);
      entered.resolve(undefined);
      release.resolve(action);
    }
    function cancel() {
      resume(position === "before_commit" ? "rollback" : "lose_ack");
    }
    async function backendPid(): Promise<number> {
      const pid = await entered.promise;
      if (pid === undefined)
        throw new LabFault("LAB_TEST_BOUNDARY_NOT_REACHED", 3);
      return pid;
    }
    const reached = backendPid().then(() => undefined);
    // A failed request can leave an armed pause that its caller never observes.
    void reached.catch(() => undefined);
    return {
      reached,
      resume,
      async terminateBackend(): Promise<boolean> {
        const pid = await backendPid();
        if (position !== "before_commit" || armed !== hold)
          throw new LabFault("LAB_TEST_BOUNDARY_NOT_HELD", 3);
        const stopped = await storage(async (observer) => {
          if (armed !== hold)
            throw new LabFault("LAB_TEST_BOUNDARY_NOT_HELD", 3);
          // The PID comes from the held connection in this owned database.
          const { rows } = await observer.query<{ stopped: boolean }>(
            "SELECT pg_terminate_backend($1, 1000) AS stopped",
            [pid],
          );
          return rows[0]?.stopped === true;
        });
        if (armed !== hold) throw new LabFault("LAB_TEST_BOUNDARY_NOT_HELD", 3);
        releaseHeld(stopped ? "backend_stopped" : "rollback");
        return stopped;
      },
      async waitForBlocked() {
        const pid = await backendPid();
        if (position !== "before_commit" || armed !== hold)
          throw new LabFault("LAB_TEST_BOUNDARY_NOT_HELD", 3);
        await storage(async (observer) => {
          const deadline = performance.now() + 1_800;
          do {
            const { rows } = await observer.query<{ waiting: boolean }>(
              `SELECT EXISTS (SELECT FROM pg_stat_activity
                WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))) AS waiting`,
              [pid],
            );
            if (rows[0]?.waiting === true) return;
            await delay(10);
          } while (performance.now() < deadline);
          throw new LabFault("LAB_TEST_CONTENTION_NOT_OBSERVED", 3);
        });
      },
    };
  }

  return { access, pauseMigration, cancel: () => armed?.cancel() };
}

export interface MigrationSnapshot {
  readonly state: string;
  readonly events: readonly string[];
  readonly credentials: readonly {
    algorithm: number;
    lifecycle: RoutineKey["lifecycle"];
    proved: boolean;
  }[];
  readonly challenges: readonly { purpose: string; state: string }[];
}

export async function migrationSnapshot(
  storage: StorageAccess,
  operation: string,
): Promise<MigrationSnapshot> {
  const snapshot = await decideAuthority(storage, async (client) => {
    const { rows } = await client.query<MigrationSnapshot>(
      `SELECT operation.state,
         ARRAY(SELECT event.reason FROM latchmap_rp.events AS event
               WHERE (event.rp_id, event.account_id, event.operation_id) =
                     (operation.rp_id, operation.account_id, operation.operation_id)
               ORDER BY event.event_id) AS events,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'algorithm', key.cose_algorithm, 'lifecycle', key.lifecycle, 'proved', key.proved_at IS NOT NULL)
              ORDER BY key.created_at, key.credential_ref)
            FROM latchmap_rp.credentials AS key
            WHERE (key.rp_id, key.account_id) = (operation.rp_id, operation.account_id)), '[]') AS credentials,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('purpose', item.purpose, 'state', item.state)
              ORDER BY item.issued_at, item.challenge_id)
            FROM latchmap_rp.challenges AS item
            WHERE (item.rp_id, item.account_id, item.operation_id) =
                  (operation.rp_id, operation.account_id, operation.operation_id)), '[]') AS challenges
       FROM latchmap_rp.operations AS operation
       WHERE operation.rp_id = $1 AND operation.operation_id = $2 AND operation.purpose = 'migration'`,
      [rpId, operation],
    );
    return rows.length === 1 ? rows[0] : undefined;
  });
  if (snapshot === undefined || "kind" in snapshot)
    throw new LabFault("LAB_TEST_MIGRATION_SNAPSHOT_UNAVAILABLE", 3);
  return snapshot;
}
