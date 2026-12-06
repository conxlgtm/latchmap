import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { authoritySessions } from "../src/authority-sessions.ts";
import { isToken, newToken } from "../src/authority-token.ts";
import { issueBootstrapGrant } from "../src/bootstrap-grant.ts";
import {
  activateRoutineLab,
  createLab,
  labStorage,
  openLabDatabase,
  resetLab,
} from "../src/database.ts";
import { LabFault, requireLabEnvironment, rpId } from "../src/lab-boundary.ts";
import { labAuthority } from "../src/lab-authority.ts";
import { applyLabMigrations, labMigrations } from "../src/migrations.ts";
import { startLabHttp } from "../src/server.ts";
import type { StorageAccess } from "../src/transaction.ts";
import {
  checkBootstrapClockRollback,
  checkCredentialBindingAndLimits,
  checkExpiryAfterChallengeLock,
  checkExpiringGrants,
  checkRegistrationChallenge,
  enrollment,
} from "./authority-transactions.ts";
import { localController } from "./local-controller.ts";

const base = Date.parse("2027-04-01T00:00:00.000Z");
let moment = base;
const clock = {
  now: () => new Date(moment),
  set: (seconds: number) => {
    moment = base + seconds * 1000;
  },
};

function checkOperatorFile(directory: string) {
  const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const result = spawnSync(process.execPath, [entry, "bootstrap", directory], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PG17_BINDIR: process.env.PG17_BINDIR },
    timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const path = result.stdout.trim();
  assert(
    dirname(path) === directory,
    "The code path is outside the disposable run",
  );
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert(
    isToken(readFileSync(path, "utf8").trim()),
    "The operator file did not contain one opaque code",
  );
}

async function redeemResponse(response: Response, expectedAge = 300) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const [set, csrfSet] = response.headers.getSetCookie();
  const fields = set?.split("; ");
  const cookie = fields?.[0];
  const prefix = "__Host-latchmap_session=";
  assert(cookie?.startsWith(prefix), "Missing the host-only session cookie");
  assert(cookie !== undefined);
  const token = cookie.slice(prefix.length);
  assert(isToken(token), "Invalid opaque session cookie");
  assert.deepEqual(fields?.slice(1), [
    "Path=/",
    "Secure",
    "SameSite=Strict",
    `Max-Age=${expectedAge}`,
    "HttpOnly",
  ]);
  const parsed: unknown = await response.json();
  assert(
    typeof parsed === "object" &&
      parsed !== null &&
      "csrf" in parsed &&
      "maxAge" in parsed,
  );
  assert(isToken(parsed.csrf));
  assert.equal(parsed.maxAge, expectedAge);
  assert.equal(
    csrfSet,
    `__Host-latchmap_csrf=${parsed.csrf}; Path=/; Secure; SameSite=Strict; Max-Age=${expectedAge}`,
  );
  assert.deepEqual(Object.keys(parsed).sort(), ["csrf", "maxAge"]);
  return { cookie, token, csrf: parsed.csrf };
}

async function checkUnscannedPolicy(
  directory: string,
  access: StorageAccess,
  origin: string,
) {
  const sessions = authoritySessions(access, origin, clock.now);
  const active = await sessions.redeem(
    await issueBootstrapGrant(access, clock.now),
  );
  assert(active.kind === "granted");
  const waiting = await issueBootstrapGrant(access, clock.now);
  const owner = await localController(directory);
  const digest = Buffer.alloc(32, 0xa9);
  try {
    await owner.query("BEGIN");
    await owner.query(
      `INSERT INTO latchmap_rp.policy_history
      (rp_id,epoch,revision,digest,effective_at,kind,document)
      VALUES ($1,2,'unknown-head',$2,$3,'ordinary','{}'::jsonb)`,
      [rpId, digest, clock.now()],
    );
    await owner.query(
      `UPDATE latchmap_rp.policy_state
      SET epoch = 2, head_revision = 'unknown-head', head_digest = $2, restore_state = 'verified'
      WHERE rp_id = $1`,
      [rpId, digest],
    );
    await owner.query("COMMIT");
  } finally {
    await owner.end();
  }
  assert.equal((await sessions.status(active.token)).kind, "unavailable");
  assert.equal((await sessions.redeem(waiting)).kind, "unavailable");
  await assert.rejects(issueBootstrapGrant(access, clock.now), {
    code: "LAB_BOOTSTRAP_UNAVAILABLE",
  });
}

async function checkDivergentOrdinaryPrefix() {
  const original = await createLab();
  try {
    await activateRoutineLab(original, clock.now);
    const sealed = await openLabDatabase(original);
    await sealed.close();
    const owner = await localController(original);
    const history = await owner
      .query<{
        epoch: number;
        revision: string;
        digest: Buffer;
        prior_digest: Buffer | null;
        effective_at: Date;
        kind: "ordinary";
        document: unknown;
      }>(
        `SELECT epoch, revision, digest, prior_digest, effective_at, kind, document
       FROM latchmap_rp.policy_history WHERE rp_id = $1 ORDER BY epoch`,
        [rpId],
      )
      .finally(() => owner.end());
    const [baseline, routine] = history.rows;
    assert(baseline?.epoch === 1 && routine?.epoch === 2);

    // Construct the bad history in a new run. Leave the append-only rows in the original untouched.
    const divergent = await createLab(async (fixture) => {
      await applyLabMigrations(fixture, await labMigrations());
      await fixture.query("BEGIN");
      await fixture.query(
        `INSERT INTO latchmap_rp.policy_state (rp_id, epoch, head_revision, head_digest, restore_state)
         VALUES ($1,$2,$3,$4,'verified')`,
        [rpId, routine.epoch, routine.revision, routine.digest],
      );
      for (const row of [baseline, routine]) {
        await fixture.query(
          `INSERT INTO latchmap_rp.policy_history
            (rp_id, epoch, revision, digest, prior_digest, effective_at, kind, document)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
          [
            rpId,
            row.epoch,
            row.revision,
            row.digest,
            row.prior_digest,
            row.effective_at,
            row.kind,
            row === baseline ? {} : row.document,
          ],
        );
      }
      await fixture.query("COMMIT");
    });
    try {
      await assert.rejects(openLabDatabase(divergent), {
        code: "LAB_DISTRUST_HISTORY_MISMATCH",
      });
      await assert.rejects(
        issueBootstrapGrant(await labStorage(divergent), clock.now),
        { code: "LAB_BOOTSTRAP_UNAVAILABLE" },
      );
    } finally {
      await resetLab(divergent);
    }
  } finally {
    await resetLab(original);
  }
}

requireLabEnvironment(process.env);
const directory = await createLab();
try {
  const access = await labStorage(directory);
  const db = await openLabDatabase(directory);
  try {
    const options = {
      port: 0,
      verifyDatabase: () => db.verify(),
      authority: (origin: string) => labAuthority(access, origin, clock.now),
    };
    const server = await startLabHttp(options);
    try {
      const { origin } = server;
      const request = (path: string, init?: RequestInit) =>
        fetch(`${origin}${path}`, { ...init, redirect: "error" });
      const post = (
        path: string,
        body: string,
        header: Record<string, string> = {},
      ) =>
        request(path, {
          method: "POST",
          body,
          headers: { origin, "content-type": "application/json", ...header },
        });
      const code = await issueBootstrapGrant(access, clock.now);
      const payload = JSON.stringify({ code });
      const baseline = await access(
        async (client) =>
          (
            await client.query<{ issued: number; used: number }>(`
        SELECT count(*)::integer AS issued, count(consumed_at)::integer AS used FROM latchmap_rp.bootstrap_grants`)
          ).rows,
      );
      assert.deepEqual(baseline, [{ issued: 1, used: 0 }]);
      const refused = await Promise.all([
        request("/session"),
        request("/bootstrap/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payload,
        }),
        post("/bootstrap/redeem", payload, { origin: "http://localhost:1" }),
        post("/bootstrap/redeem", payload, { "content-type": "text/plain" }),
        post("/bootstrap/redeem", " ".repeat(4097)),
        post("/bootstrap/redeem", `{"code":"${code}","code":"${code}"}`),
        post(
          "/bootstrap/redeem",
          JSON.stringify({ code, account: "not-an-input" }),
        ),
      ]);
      assert.deepEqual(
        refused.map((response) => response.status),
        [403, 403, 403, 415, 413, 400, 400],
      );
      for (const response of refused) {
        assert.equal(response.headers.get("set-cookie"), null);
        await response.body?.cancel();
      }
      const secondPayload = JSON.stringify({
        code: await issueBootstrapGrant(access, clock.now),
      });
      const pair = await Promise.all([
        post("/bootstrap/redeem", payload),
        post("/bootstrap/redeem", secondPayload),
      ]);
      assert.deepEqual(
        pair.map((response) => response.status).sort(),
        [200, 403],
      );
      const winner = pair.findIndex((response) => response.status === 200);
      const granted = pair[winner];
      assert(granted);
      const first = await redeemResponse(granted);
      const consumedPayload = winner === 0 ? payload : secondPayload;
      const awaitingPayload = winner === 0 ? secondPayload : payload;
      for (const response of pair)
        if (response.status === 403) await response.body?.cancel();
      await access(async (client) => {
        const { rows } = await client.query<{
          accounts: number;
          operations: number;
          sessions: number;
          credentials: number;
        }>(`
          SELECT (SELECT count(*)::integer FROM latchmap_rp.accounts) AS accounts,
                 (SELECT count(*)::integer FROM latchmap_rp.operations) AS operations,
                 (SELECT count(*)::integer FROM latchmap_rp.sessions) AS sessions,
                 (SELECT count(*)::integer FROM latchmap_rp.credentials) AS credentials`);
        assert.deepEqual(rows, [
          { accounts: 2, operations: 1, sessions: 1, credentials: 0 },
        ]);
      });
      const sessionRoute = () =>
        request("/session", { headers: { cookie: first.cookie } });
      const badLogout = await post("/logout", "{}", {
        cookie: first.cookie,
        "x-latchmap-csrf": newToken(),
      });
      assert.equal(badLogout.status, 403);
      assert.equal(badLogout.headers.get("set-cookie"), null);
      await badLogout.body?.cancel();
      const active = await sessionRoute();
      assert.equal(active.status, 200);
      const status: unknown = await active.json();
      assert.deepEqual(status, { authority: "bootstrap" });
      const replacement = await post("/bootstrap/redeem", awaitingPayload, {
        cookie: first.cookie,
      });
      assert.equal(replacement.status, 403);
      await replacement.body?.cancel();
      const otherPort = await startLabHttp(options);
      try {
        assert.notEqual(otherPort.origin, origin);
        for (const response of [
          await fetch(`${otherPort.origin}/session`, {
            headers: { cookie: first.cookie },
          }),
          await fetch(`${otherPort.origin}/logout`, {
            method: "POST",
            headers: {
              origin: otherPort.origin,
              cookie: first.cookie,
              "x-latchmap-csrf": first.csrf,
              "content-type": "application/json",
            },
            body: "{}",
          }),
        ]) {
          assert.equal(
            response.status,
            403,
            "A host-only cookie crossed the configured origin",
          );
          await response.body?.cancel();
        }
      } finally {
        await otherPort.close();
      }
      await checkRegistrationChallenge(
        access,
        origin,
        clock,
        await enrollment(access, first.token, first.csrf),
      );
      const logout = await post("/logout", "{}", {
        cookie: first.cookie,
        "x-latchmap-csrf": first.csrf,
      });
      assert.equal(logout.status, 204);
      assert.deepEqual(logout.headers.getSetCookie(), [
        "__Host-latchmap_session=; Path=/; Secure; SameSite=Strict; Max-Age=0; HttpOnly",
        "__Host-latchmap_csrf=; Path=/; Secure; SameSite=Strict; Max-Age=0",
      ]);
      const invalidated = await sessionRoute();
      assert.equal(invalidated.status, 403);
      await invalidated.body?.cancel();
      const reused = await post("/bootstrap/redeem", consumedPayload);
      assert.equal(reused.status, 403);
      await reused.body?.cancel();
      const replayRace = await Promise.all([
        post("/bootstrap/redeem", awaitingPayload),
        post("/bootstrap/redeem", awaitingPayload),
      ]);
      assert.deepEqual(
        replayRace.map((response) => response.status).sort(),
        [200, 403],
      );
      const secondGranted = replayRace.find(
        (response) => response.status === 200,
      );
      assert(secondGranted);
      const second = await redeemResponse(secondGranted, 120);
      const ended = await post("/logout", "{}", {
        cookie: second.cookie,
        "x-latchmap-csrf": second.csrf,
      });
      assert.equal(ended.status, 204);
      for (const response of replayRace)
        if (response.status === 403) await response.body?.cancel();
      await checkExpiryAfterChallengeLock(access, origin, clock);
      await checkCredentialBindingAndLimits(access, origin, clock);
      await checkBootstrapClockRollback(access, origin, clock);
      await checkExpiringGrants(access, origin, clock);
      checkOperatorFile(directory);
      await checkUnscannedPolicy(directory, access, origin);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
  await checkDivergentOrdinaryPrefix();
  console.log(
    JSON.stringify({
      probe: "local-lab-authority",
      bootstrap:
        "one scoped session, no credential, distinct and same-code races, unchecked policy unavailable",
      history: "valid ordinary head refused with a divergent baseline",
      transport:
        "exact origin including port, body, required CSRF, scoped protected cookie, server logout",
      challenge:
        "scope and options checked; one concurrent claim and one consumption",
      expiry:
        "nonce, post-lock and commit time, first enrollment, idle, and absolute checks",
      limits: "session and account caps, reset at equality",
    }),
  );
} catch (error) {
  if (error instanceof LabFault) console.error(error.code);
  else if (error instanceof assert.AssertionError) console.error(error.message);
  else console.error("Unexpected lab authority failure");
  process.exitCode = 1;
} finally {
  await resetLab(directory);
}
