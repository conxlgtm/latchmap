import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "pg";
import {
  reconcileMigration,
  reserveMigration,
  type MigrationRequest,
} from "../src/migration-store.ts";
import {
  inTransaction,
  postgresControl,
  type StorageAccess,
} from "../src/transaction.ts";

export const rp = "localhost";
export const at = new Date("2027-02-03T12:00:00Z");
export const uuid = (n: number) =>
  `ab000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const instant = (seconds: number) => new Date(at.getTime() + seconds * 1000);
const now = () => at;

function request(index: number): MigrationRequest {
  return {
    rp,
    account: uuid(index),
    source: uuid(20 + index),
    authoritySession: uuid(40 + index),
    idempotencyKey: uuid(60 + index),
    policyEpoch: 1,
    requestDigest: Buffer.alloc(32, index),
    expiresAt: instant(60),
  };
}

function upperAuthority(input: MigrationRequest): MigrationRequest {
  return {
    ...input,
    source: input.source.toUpperCase(),
    authoritySession: input.authoritySession.toUpperCase(),
  };
}

async function seedOperationAccount(
  owner: Client,
  input: MigrationRequest,
  index: number,
) {
  await owner.query(
    `INSERT INTO latchmap_rp.accounts
    (rp_id, account_id, user_handle, assurance, lifecycle, created_at)
    VALUES ($1, $2, $3, 'uv', 'active', $4)`,
    [rp, input.account, Buffer.alloc(32, index), at],
  );
  await owner.query(
    `INSERT INTO latchmap_rp.credentials
    (rp_id, account_id, credential_ref, credential_id, public_key, cose_algorithm,
     key_parameters, signature_counter, backup_eligible, backup_state, lifecycle, created_at, proved_at)
    VALUES ($1,$2,$3,$4,$5,-7,'{}',0,false,false,'active',$6,$6)`,
    [
      rp,
      input.account,
      input.source,
      Buffer.from([0, 255, index]),
      Buffer.from([255, 0, 128]),
      at,
    ],
  );
  await owner.query(
    `INSERT INTO latchmap_rp.sessions
    (rp_id, account_id, session_id, token_digest, csrf_digest, authenticating_credential,
     assurance, policy_epoch, authenticated_at, last_seen_at, idle_expires_at, expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,'uv',1,$7,$7,$8,$9)`,
    [
      rp,
      input.account,
      input.authoritySession,
      Buffer.alloc(32, 100 + index),
      Buffer.alloc(32, 200 + index),
      input.source,
      at,
      instant(900),
      instant(3600),
    ],
  );
}

async function effect(owner: Client, account: string) {
  const { rows } = await owner.query<{ state: string; events: number }>(
    `
    SELECT state, (SELECT count(*)::integer FROM latchmap_rp.events e
      WHERE (e.rp_id,e.account_id,e.operation_id) = (o.rp_id,o.account_id,o.operation_id)) AS events
    FROM latchmap_rp.operations o WHERE rp_id = $1 AND account_id = $2 ORDER BY state`,
    [rp, account],
  );
  return rows;
}

async function pid(client: Client) {
  const { rows } = await client.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  assert(rows[0]);
  return rows[0].pid;
}

async function waitForBlock(owner: Client, locker: number, waiter: number) {
  const end = performance.now() + 1800;
  do {
    const { rows } = await owner.query<{ waiting: boolean }>(
      "SELECT $1 = ANY(pg_blocking_pids($2)) AS waiting",
      [locker, waiter],
    );
    if (rows[0]?.waiting === true) return;
    await delay(10);
  } while (performance.now() < end);
  assert.fail("A second reservation did not wait for the first account lock");
}

async function checkConcurrentReservation(
  owner: Client,
  access: StorageAccess,
  input: MigrationRequest,
) {
  const ready = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const second = Promise.withResolvers<number>();
  const holdCommit: StorageAccess = (action) =>
    access(async (client, control) => {
      const locker = await pid(client);
      return action(client, async (statement) => {
        if (statement === "COMMIT") {
          ready.resolve(locker);
          await release.promise;
        }
        return control(statement);
      });
    });
  const captureSecond: StorageAccess = (action) =>
    access(async (client, control) => {
      second.resolve(await pid(client));
      return action(client, control);
    });
  const firstResult = reserveMigration(holdCommit, input, now);
  const locker = await Promise.race([
    ready.promise,
    firstResult.then(() => assert.fail("First write did not reach commit")),
  ]);
  const secondResult = reserveMigration(captureSecond, input, now);
  try {
    const waiter = await Promise.race([
      second.promise,
      secondResult.then(() =>
        assert.fail("Second storage connection never opened"),
      ),
    ]);
    await waitForBlock(owner, locker, waiter);
    assert.deepEqual(
      await effect(owner, input.account),
      [],
      "Uncommitted effects became visible",
    );
  } finally {
    release.resolve();
    await Promise.allSettled([firstResult, secondResult]);
  }
  const first = await firstResult;
  assert(first.kind === "created");
  assert.deepEqual(await secondResult, {
    kind: "found",
    operation: first.operation,
    state: "open",
  });
  assert.deepEqual(await effect(owner, input.account), [
    { state: "open", events: 1 },
  ]);
  return first.operation;
}

async function checkAcknowledgment(
  owner: Client,
  access: StorageAccess,
  input: MigrationRequest,
  sent: boolean,
) {
  const interrupted: StorageAccess = (action) =>
    access((client, control) =>
      action(client, async (statement) => {
        if (statement !== "COMMIT") return control(statement);
        if (sent) assert.equal((await control(statement)).command, "COMMIT");
        throw new Error("Synthetic missing commit acknowledgment");
      }),
    );
  assert.deepEqual(await effect(owner, input.account), []);
  assert.deepEqual(await reserveMigration(interrupted, input, now), {
    kind: "commit-unknown",
  });
  const reconciled = await reconcileMigration(access, input, now);
  if (!sent) {
    assert.deepEqual(reconciled, { kind: "absent" });
    assert.deepEqual(await effect(owner, input.account), []);
    return;
  }
  assert(reconciled.kind === "found");
  assert.equal(reconciled.state, "open");
  assert.deepEqual(await reserveMigration(access, input, now), reconciled);
  assert.deepEqual(await effect(owner, input.account), [
    { state: "open", events: 1 },
  ]);
}

async function checkRealSerializationRetry(
  owner: Client,
  access: StorageAccess,
  input: MigrationRequest,
) {
  let connections = 0;
  const driftAfterSnapshot: StorageAccess = (action) =>
    access((client, control) => {
      const attempt = ++connections;
      return action(client, async (statement) => {
        const result = await control(statement);
        if (attempt === 1 && statement === "BEGIN") {
          await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          await client.query(
            "SELECT version FROM latchmap_rp.accounts WHERE rp_id = $1 AND account_id = $2",
            [rp, input.account],
          );
          await owner.query(
            "UPDATE latchmap_rp.accounts SET version = version + 1 WHERE rp_id = $1 AND account_id = $2",
            [rp, input.account],
          );
        }
        return result;
      });
    });
  assert.equal(
    (await reserveMigration(driftAfterSnapshot, input, now)).kind,
    "created",
  );
  assert.equal(
    connections,
    2,
    "A proven serialization rollback did not take exactly one fresh attempt",
  );
  assert.deepEqual(await effect(owner, input.account), [
    { state: "open", events: 1 },
  ]);
}

export async function checkOperationStorage(
  owner: Client,
  access: StorageAccess,
) {
  for (const index of [2, 3, 4, 5])
    await seedOperationAccount(owner, request(index), index);
  const initial = upperAuthority(request(2));
  const prior = await checkConcurrentReservation(owner, access, initial);
  assert.deepEqual(await reconcileMigration(access, request(2), now), {
    kind: "found",
    operation: prior,
    state: "open",
  });
  const otherKey = {
    ...initial,
    idempotencyKey: uuid(99),
    expiresAt: instant(120),
  };
  assert.deepEqual(
    await reserveMigration(
      access,
      { ...initial, requestDigest: Buffer.alloc(32, 66) },
      now,
    ),
    { kind: "conflict" },
  );
  assert.deepEqual(
    await reserveMigration(access, { ...initial, expiresAt: instant(90) }, () =>
      instant(60),
    ),
    { kind: "conflict" },
  );
  assert.deepEqual(
    await reserveMigration(
      access,
      { ...otherKey, expiresAt: instant(60) },
      () => instant(60),
    ),
    { kind: "expired-request" },
  );
  assert.deepEqual(await effect(owner, initial.account), [
    { state: "open", events: 1 },
  ]);
  assert.deepEqual(
    await reserveMigration(access, otherKey, () => instant(59)),
    { kind: "operation-in-progress" },
  );
  assert.equal(
    (await reserveMigration(access, otherKey, () => instant(60))).kind,
    "created",
  );
  assert.deepEqual(
    await reconcileMigration(access, initial, () => instant(60)),
    { kind: "found", operation: prior, state: "expired" },
  );
  assert.deepEqual(await effect(owner, initial.account), [
    { state: "expired", events: 2 },
    { state: "open", events: 1 },
  ]);
  for (const input of [
    { ...initial, policyEpoch: 2 },
    { ...initial, account: request(3).account },
  ]) {
    assert.deepEqual(await reserveMigration(access, input, now), {
      kind: "not-authorized",
    });
    assert.deepEqual(await reconcileMigration(access, input, now), {
      kind: "not-authorized",
    });
  }
  assert.deepEqual(
    await reconcileMigration(access, initial, () => instant(300)),
    { kind: "not-authorized" },
  );
  await checkAcknowledgment(owner, access, upperAuthority(request(3)), true);
  await checkAcknowledgment(owner, access, request(4), false);
  await checkRealSerializationRetry(owner, access, request(5));

  const head = "SELECT epoch FROM latchmap_rp.policy_state WHERE rp_id = $1";
  const before = await owner.query<{ epoch: number }>(head, [rp]);
  assert.deepEqual(before.rows, [{ epoch: 1 }]);
  const rejected = await inTransaction(postgresControl(owner), () =>
    owner.query(
      "UPDATE latchmap_rp.policy_state SET epoch = 2 WHERE rp_id = $1",
      [rp],
    ),
  );
  assert.equal(
    rejected.kind,
    "rolled-back",
    "An explicit failed deferred commit must not be called unknown",
  );
  assert.deepEqual((await owner.query<{ epoch: number }>(head, [rp])).rows, [
    { epoch: 1 },
  ]);
}
