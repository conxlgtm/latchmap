import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { authoritySessions } from "../src/authority-sessions.ts";
import { isToken, newToken } from "../src/authority-token.ts";
import { issueBootstrapGrant } from "../src/bootstrap-grant.ts";
import {
  createLab,
  labStorage,
  openLabDatabase,
  resetLab,
} from "../src/database.ts";
import { LabFault, requireLabEnvironment } from "../src/lab-boundary.ts";
import { labPage } from "../src/lab-page.ts";
import { startLabHttp } from "../src/server.ts";
import {
  checkCredentialBindingAndLimits,
  checkExpiringGrants,
  checkRegistrationChallenge,
  enrollment,
} from "./authority-transactions.ts";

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

async function redeemResponse(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const set = response.headers.get("set-cookie");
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
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=300",
  ]);
  const parsed: unknown = await response.json();
  assert(
    typeof parsed === "object" &&
      parsed !== null &&
      "csrf" in parsed &&
      "maxAge" in parsed,
  );
  assert(isToken(parsed.csrf));
  assert.equal(parsed.maxAge, 300);
  assert.deepEqual(Object.keys(parsed).sort(), ["csrf", "maxAge"]);
  return { cookie, token, csrf: parsed.csrf };
}

requireLabEnvironment(process.env);
const directory = await createLab();
try {
  const access = await labStorage(directory);
  const db = await openLabDatabase(directory);
  try {
    const server = await startLabHttp({
      port: 0,
      page: labPage,
      verifyDatabase: () => db.verify(),
      authority: authoritySessions(access, clock.now),
    });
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
      const pair = await Promise.all([
        post("/bootstrap/redeem", payload),
        post("/bootstrap/redeem", payload),
      ]);
      assert.deepEqual(
        pair.map((response) => response.status).sort(),
        [200, 403],
      );
      const granted = pair.find((response) => response.status === 200);
      assert(granted);
      const first = await redeemResponse(granted);
      const used = pair.find((response) => response.status === 403);
      await used?.body?.cancel();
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
          { accounts: 1, operations: 1, sessions: 1, credentials: 0 },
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
      const secondPayload = JSON.stringify({
        code: await issueBootstrapGrant(access, clock.now),
      });
      const replacement = await post("/bootstrap/redeem", secondPayload, {
        cookie: first.cookie,
      });
      assert.equal(replacement.status, 403);
      await replacement.body?.cancel();
      const second = await redeemResponse(
        await post("/bootstrap/redeem", secondPayload),
      );
      await checkRegistrationChallenge(
        access,
        origin,
        clock,
        await enrollment(access, first.token, first.csrf),
        await enrollment(access, second.token, second.csrf),
      );
      const logout = await post("/logout", "{}", {
        cookie: first.cookie,
        "x-latchmap-csrf": first.csrf,
      });
      assert.equal(logout.status, 204);
      assert.equal(
        logout.headers.get("set-cookie"),
        "__Host-latchmap_session=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0",
      );
      const invalidated = await sessionRoute();
      assert.equal(invalidated.status, 403);
      await invalidated.body?.cancel();
      await checkCredentialBindingAndLimits(access, origin, clock);
      await checkExpiringGrants(access, clock);
      checkOperatorFile(directory);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
  console.log(
    JSON.stringify({
      probe: "local-lab-authority",
      bootstrap: "one scoped session, no credential, concurrent reuse denied",
      transport:
        "origin, body, required CSRF, scoped protected cookie, server logout",
      challenge:
        "scope and options checked; one concurrent claim and one consumption",
      expiry: "nonce, first enrollment, idle, and absolute checks at equality",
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
