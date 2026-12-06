import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  authorityChallenges,
  consumeVerifiedClaim,
  type CeremonyBinding,
  type ClaimInput,
} from "../src/authority-challenges.ts";
import { decideAuthority } from "../src/authority-scope.ts";
import { authoritySessions } from "../src/authority-sessions.ts";
import { newToken, tokenDigest } from "../src/authority-token.ts";
import { issueBootstrapGrant } from "../src/bootstrap-grant.ts";
import { rpId } from "../src/lab-boundary.ts";
import type { StorageAccess } from "../src/transaction.ts";
import { overlapBeforeCommit } from "./overlap.ts";

export interface TestClock {
  readonly now: () => Date;
  readonly set: (seconds: number) => void;
}

export async function enrollment(
  access: StorageAccess,
  token: string,
  csrf: string,
): Promise<CeremonyBinding> {
  const operation = await access(async (client) => {
    const { rows } = await client.query<{ authority_operation: string }>(
      `
      SELECT authority_operation FROM latchmap_rp.sessions WHERE rp_id = $1 AND token_digest = $2`,
      [rpId, tokenDigest(token)],
    );
    return rows[0]?.authority_operation;
  });
  assert.equal(
    typeof operation,
    "string",
    "The bootstrap session lacks an enrollment operation",
  );
  assert(operation);
  return { token, csrf, operation };
}

async function freshEnrollment(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  const code = await issueBootstrapGrant(access, clock.now);
  const session = await authoritySessions(access, origin, clock.now).redeem(
    code,
  );
  assert.equal(session.kind, "granted");
  assert(session.kind === "granted");
  return enrollment(access, session.token, session.csrf);
}

async function states(access: StorageAccess, operation: string) {
  return access(async (client) =>
    (
      await client.query<{ state: string }>(
        `
    SELECT state FROM latchmap_rp.challenges WHERE rp_id = $1 AND operation_id = $2 ORDER BY issued_at`,
        [rpId, operation],
      )
    ).rows.map((row) => row.state),
  );
}

export async function checkRegistrationChallenge(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
  binding: CeremonyBinding,
) {
  const challenges = authorityChallenges(access, origin, clock.now);
  const options = { purpose: "registration", algorithms: [-7] } as const;
  const {
    bindings: [other],
  } = await credentialSessions(access, origin, clock);
  assert(other);
  assert.equal(
    (await challenges.issue({ ...binding, csrf: other.csrf }, options)).kind,
    "denied",
  );
  assert.equal(
    (
      await challenges.issue(
        { ...other, operation: binding.operation },
        options,
      )
    ).kind,
    "denied",
  );
  assert.deepEqual(await states(access, binding.operation), []);
  const issued = await challenges.issue(binding, options);
  assert.equal(issued.kind, "issued");
  assert(issued.kind === "issued");
  assert.equal(issued.expiresAt.getTime() - clock.now().getTime(), 120_000);
  const claim = {
    ...binding,
    nonce: issued.nonce,
    purpose: "registration",
  } as const;
  assert.equal(
    (
      await challenges.claim({
        ...claim,
        purpose: "login",
        credential: randomUUID(),
      })
    ).kind,
    "denied",
  );
  assert.equal(
    (
      await authorityChallenges(access, "http://localhost:1", clock.now).claim(
        claim,
      )
    ).kind,
    "denied",
  );
  assert.deepEqual(await states(access, binding.operation), ["issued"]);
  const claims = await overlapBeforeCommit(
    access,
    (connection) =>
      authorityChallenges(connection, origin, clock.now).claim(claim),
    async () => {
      assert.deepEqual(await states(access, binding.operation), ["issued"]);
    },
  );
  assert.deepEqual(claims.map((result) => result.kind).sort(), [
    "claimed",
    "denied",
  ]);
  const checked = claims.find((result) => result.kind === "claimed");
  assert(checked);
  assert.deepEqual(checked.allowedAlgorithms, [-7]);
  assert.equal((await challenges.claim(claim)).kind, "denied");
  const consume = (
    algorithm: number,
    epoch = checked.policyEpoch,
    connection = access,
  ) =>
    decideAuthority(
      connection,
      async (client) =>
        (await consumeVerifiedClaim(
          client,
          { ...claim, algorithm },
          { ...checked, policyEpoch: epoch },
          origin,
          clock.now,
        )) !== undefined,
    );
  assert.equal(await consume(-257), false);
  assert.equal(await consume(-7, checked.policyEpoch + 1), false);
  assert.deepEqual(await states(access, binding.operation), ["claimed"]);
  const completed = await overlapBeforeCommit(
    access,
    (connection) => consume(-7, checked.policyEpoch, connection),
    async () => {
      assert.deepEqual(await states(access, binding.operation), ["claimed"]);
    },
  );
  assert.equal(completed.filter((result) => result === true).length, 1);
  assert.equal(completed.filter((result) => result === false).length, 1);
  assert.deepEqual(await states(access, binding.operation), ["consumed"]);

  clock.set(60);
  const expiry = await challenges.issue(binding, options);
  assert(expiry.kind === "issued");
  const boundary = {
    ...binding,
    nonce: expiry.nonce,
    purpose: "registration",
  } as const;
  let first = true;
  type LockTrial =
    Awaited<ReturnType<typeof challenges.claim>> | { readonly kind: "held" };
  const results = await overlapBeforeCommit<LockTrial>(
    access,
    (connection) => {
      if (first) {
        first = false;
        return decideAuthority(connection, async (client) => {
          const count = await client.query(
            "SELECT operation_id FROM latchmap_rp.operations WHERE rp_id = $1 AND operation_id = $2 FOR UPDATE",
            [rpId, binding.operation],
          );
          assert.equal(count.rows.length, 1);
          return { kind: "held" } as const;
        });
      }
      return authorityChallenges(connection, origin, clock.now).claim(boundary);
    },
    async () => {
      assert.deepEqual(await states(access, binding.operation), [
        "consumed",
        "issued",
      ]);
      clock.set(180);
    },
  );
  assert.equal(results[0].kind, "held");
  assert.equal(
    results[1].kind,
    "denied",
    "A later lock wait carried the claim past expiry",
  );
  assert.equal((await challenges.issue(binding, options)).kind, "issued");
  assert.deepEqual(await states(access, binding.operation), [
    "consumed",
    "expired",
    "issued",
  ]);
}

export async function checkExpiryAfterChallengeLock(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  clock.set(0);
  const binding = await freshEnrollment(access, origin, clock);
  const challenges = authorityChallenges(access, origin, clock.now);
  const issued = await challenges.issue(binding, {
    purpose: "registration",
    algorithms: [-7],
  });
  assert(issued.kind === "issued");
  const input = {
    ...binding,
    purpose: "registration",
    nonce: issued.nonce,
  } as const;
  const checked = await challenges.claim(input);
  assert(checked.kind === "claimed");
  let first = true;
  const results = await overlapBeforeCommit(
    access,
    (connection) => {
      if (first) {
        first = false;
        return decideAuthority(connection, async (client) => {
          const locked = await client.query(
            "SELECT challenge_id FROM latchmap_rp.challenges WHERE rp_id = $1 AND challenge_id = $2 FOR UPDATE",
            [rpId, checked.id],
          );
          assert.equal(locked.rows.length, 1);
          return true;
        });
      }
      return decideAuthority(
        connection,
        async (client) =>
          (await consumeVerifiedClaim(
            client,
            { ...input, algorithm: -7 },
            checked,
            origin,
            clock.now,
          )) !== undefined,
      );
    },
    async () => {
      assert.deepEqual(await states(access, binding.operation), ["claimed"]);
      clock.set(120);
    },
  );
  assert.equal(
    results[1],
    false,
    "A claim expired while the final transition waited on its row",
  );
  assert.deepEqual(await states(access, binding.operation), ["claimed"]);
  assert.equal(
    (
      await authoritySessions(access, origin, clock.now).logout(
        binding.token,
        binding.csrf,
      )
    ).kind,
    "done",
  );
}

async function credentialSessions(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  const account = randomUUID();
  const credentialA = randomUUID();
  const credentialB = randomUUID();
  const at = clock.now();
  const until = (seconds: number) => new Date(at.getTime() + seconds * 1000);
  const result = await decideAuthority(access, async (client) => {
    await client.query(
      `INSERT INTO latchmap_rp.accounts
      (rp_id,account_id,user_handle,assurance,lifecycle,created_at)
      VALUES ($1,$2,$3,'uv','active',$4)`,
      [rpId, account, tokenDigest(newToken()), at],
    );
    for (const reference of [credentialA, credentialB]) {
      await client.query(
        `INSERT INTO latchmap_rp.credentials
        (rp_id,account_id,credential_ref,credential_id,public_key,cose_algorithm,key_parameters,signature_counter,
         backup_eligible,backup_state,lifecycle,created_at,proved_at)
        VALUES ($1,$2,$3,$4,$5,-7,'{}',0,false,false,'active',$6,$6)`,
        [
          rpId,
          account,
          reference,
          tokenDigest(newToken()),
          Buffer.from([255, 0, 128]),
          at,
        ],
      );
    }
    const bindings: CeremonyBinding[] = [];
    for (const index of [0, 1, 2]) {
      const token = newToken();
      const csrf = newToken();
      const session = randomUUID();
      const operation = randomUUID();
      await client.query(
        `INSERT INTO latchmap_rp.sessions
        (rp_id,account_id,session_id,token_digest,csrf_digest,authenticating_credential,
         assurance,policy_epoch,authenticated_at,last_seen_at,idle_expires_at,expires_at,origin)
        VALUES ($1,$2,$3,$4,$5,$6,'uv',1,$7,$8,$9,$10,$11)`,
        [
          rpId,
          account,
          session,
          tokenDigest(token),
          tokenDigest(csrf),
          credentialA,
          at,
          index === 2 ? until(3540) : at,
          index === 2 ? until(3600) : until(900),
          until(3600),
          origin,
        ],
      );
      await client.query(
        `INSERT INTO latchmap_rp.operations
        (rp_id,account_id,operation_id,purpose,authority_session,request_digest,idempotency_key,
         policy_epoch,created_at,updated_at,expires_at,origin)
        VALUES ($1,$2,$3,'login',$4,$5,gen_random_uuid(),1,$6,$6,$7,$8)`,
        [
          rpId,
          account,
          operation,
          session,
          tokenDigest(newToken()),
          at,
          until(3600),
          origin,
        ],
      );
      bindings.push({ token, csrf, operation });
    }
    return { kind: "seeded", bindings } as const;
  });
  assert(result.kind === "seeded");
  return { bindings: result.bindings, credentialA, credentialB };
}

export async function checkCredentialBindingAndLimits(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  clock.set(0);
  const { bindings, credentialA, credentialB } = await credentialSessions(
    access,
    origin,
    clock,
  );
  const [first, second, long] = bindings;
  assert(first && second && long);
  const challenge = authorityChallenges(access, origin, clock.now);
  const options = {
    purpose: "login",
    credentials: [credentialA, credentialB],
  } as const;
  const issued = await challenge.issue(first, options);
  assert(issued.kind === "issued");
  const input: ClaimInput = {
    ...first,
    nonce: issued.nonce,
    purpose: "login",
    credential: credentialA,
  };
  const checked = await challenge.claim(input);
  assert(checked.kind === "claimed");
  const finish = (credential: string) =>
    decideAuthority(
      access,
      async (client) =>
        (await consumeVerifiedClaim(
          client,
          { ...input, purpose: "login", credential },
          checked,
          origin,
          clock.now,
        )) !== undefined,
    );
  assert.equal(
    await finish(credentialB),
    false,
    "An allowed credential replaced the claimed credential",
  );
  assert.equal(await finish(credentialA), true);
  assert.deepEqual(await states(access, first.operation), ["consumed"]);

  const issueKind = async (binding: CeremonyBinding) =>
    (await challenge.issue(binding, options)).kind;
  assert.equal(await issueKind(first), "issued");
  for (let i = 0; i < 3; i++)
    assert.equal(await issueKind(first), "already-issued");
  assert.equal(await issueKind(first), "limited");
  assert.equal(await issueKind(second), "issued");
  for (let i = 0; i < 4; i++)
    assert.equal(await issueKind(second), "already-issued");
  assert.equal(
    await issueKind(second),
    "limited",
    "The account budget should cover both sessions",
  );
  clock.set(60);
  assert.equal(
    await issueKind(second),
    "already-issued",
    "A rate window did not reset at equality",
  );

  clock.set(120);
  const rejected = [
    () => challenge.claim({ ...input, nonce: "not-a-nonce" }),
    () => challenge.claim({ ...input, operation: "not-an-operation" }),
    () => challenge.issue({ ...first, operation: "not-an-operation" }, options),
    () => challenge.claim({ ...input, credential: "not-a-credential" }),
    () =>
      challenge.issue(first, { ...options, credentials: ["not-a-credential"] }),
    () => challenge.issue({ ...first, operation: randomUUID() }, options),
  ];
  for (const attempt of rejected)
    assert.equal((await attempt()).kind, "denied");
  assert.equal((await challenge.claim(input)).kind, "limited");

  const sessions = authoritySessions(access, origin, clock.now);
  clock.set(899);
  assert.equal((await sessions.status(second.token)).kind, "active");
  clock.set(900);
  assert.equal((await sessions.status(second.token)).kind, "denied");
  clock.set(3599);
  assert.equal((await sessions.status(long.token)).kind, "active");
  clock.set(3600);
  assert.equal((await sessions.status(long.token)).kind, "denied");
}

export async function checkBootstrapClockRollback(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  clock.set(0);
  const older = await issueBootstrapGrant(access, clock.now);
  const sessions = authoritySessions(access, origin, clock.now);
  clock.set(30);
  const first = await freshEnrollment(access, origin, clock);
  clock.set(15);
  assert.equal((await sessions.status(first.token)).kind, "denied");
  assert.equal(
    (await sessions.redeem(older)).kind,
    "denied",
    "The current slot must remain occupied across a clock rollback",
  );
  clock.set(30);
  assert.equal((await sessions.status(first.token)).kind, "active");

  clock.set(60);
  const successor = await issueBootstrapGrant(access, clock.now);
  clock.set(330);
  const second = await sessions.redeem(successor);
  assert(second.kind === "granted");
  clock.set(60);
  assert.equal(
    (await sessions.status(first.token)).kind,
    "denied",
    "The previous slot cannot regain authority",
  );
  assert.equal((await sessions.status(second.token)).kind, "denied");
  clock.set(330);
  assert.equal((await sessions.status(second.token)).kind, "active");
  assert.equal((await sessions.logout(second.token, second.csrf)).kind, "done");
}

export async function checkExpiringGrants(
  access: StorageAccess,
  origin: string,
  clock: TestClock,
) {
  clock.set(0);
  const code = await issueBootstrapGrant(access, clock.now);
  const sessions = authoritySessions(access, origin, clock.now);
  const existing = await issueBootstrapGrant(access, clock.now);
  await access(async (client) => {
    const inserted = await client.query(
      `INSERT INTO latchmap_rp.credentials
      (rp_id,account_id,credential_ref,credential_id,public_key,cose_algorithm,key_parameters,signature_counter,
       backup_eligible,backup_state,lifecycle,created_at)
      SELECT rp_id,account_id,gen_random_uuid(),$1,$2,-7,'{}',0,false,false,'pending',$3
      FROM latchmap_rp.bootstrap_grants WHERE rp_id = $4 AND grant_digest = $5`,
      [
        tokenDigest(newToken()),
        Buffer.from([0, 255]),
        clock.now(),
        rpId,
        tokenDigest(existing),
      ],
    );
    assert.equal(inserted.rowCount, 1);
  });
  assert.equal(
    (await sessions.redeem(existing)).kind,
    "denied",
    "An existing credential cannot gain bootstrap authority",
  );
  const fresh = await freshEnrollment(access, origin, clock);
  clock.set(299);
  assert.equal((await sessions.status(fresh.token)).kind, "active");
  clock.set(300);
  assert.equal((await sessions.status(fresh.token)).kind, "denied");
  assert.equal((await sessions.redeem(code)).kind, "denied");

  const late = await issueBootstrapGrant(access, clock.now);
  const elapsedAtCommit: StorageAccess = (action) =>
    access((client, control) =>
      action(client, async (statement) => {
        const committed = await control(statement);
        if (statement === "COMMIT") clock.set(600);
        return committed;
      }),
    );
  const afterBoundary = await authoritySessions(
    elapsedAtCommit,
    origin,
    clock.now,
  ).redeem(late);
  assert.equal(
    afterBoundary.kind,
    "denied",
    "A session expired in flight must not be delivered",
  );
}
