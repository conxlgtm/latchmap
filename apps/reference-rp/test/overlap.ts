import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "pg";
import type { StorageAccess } from "../src/transaction.ts";

async function pid(client: Client): Promise<number> {
  const { rows } = await client.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  assert(rows[0]);
  return rows[0].pid;
}

export async function overlapBeforeCommit<Result>(
  access: StorageAccess,
  run: (connection: StorageAccess) => Promise<Result>,
  duringBlock: () => Promise<void>,
): Promise<[Result, Result]> {
  const ready = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const second = Promise.withResolvers<number>();
  const firstResult = run((action) =>
    access(async (client, control) => {
      const locker = await pid(client);
      return action(client, async (statement) => {
        if (statement === "COMMIT") {
          ready.resolve(locker);
          await release.promise;
        }
        return control(statement);
      });
    }),
  );
  const locker = await Promise.race([
    ready.promise,
    firstResult.then(() =>
      assert.fail("First transaction did not reach commit"),
    ),
  ]);
  const secondResult = Promise.resolve().then(() =>
    run((action) =>
      access(async (client, control) => {
        second.resolve(await pid(client));
        return action(client, control);
      }),
    ),
  );
  try {
    const waiter = await Promise.race([
      second.promise,
      secondResult.then(() =>
        assert.fail("Second storage connection did not open"),
      ),
    ]);
    await access(async (client) => {
      const end = performance.now() + 1800;
      do {
        const { rows } = await client.query<{ waiting: boolean }>(
          "SELECT $1 = ANY(pg_blocking_pids($2)) AS waiting",
          [locker, waiter],
        );
        if (rows[0]?.waiting === true) return;
        await delay(10);
      } while (performance.now() < end);
      assert.fail(
        "The second transaction did not wait for the first transaction's lock",
      );
    });
    await duringBlock();
  } finally {
    release.resolve();
    await Promise.allSettled([firstResult, secondResult]);
  }
  return Promise.all([firstResult, secondResult]);
}
