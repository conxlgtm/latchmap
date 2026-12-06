import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { admitAccountAttempt } from "./authority-attempts.ts";
import {
  decideAuthority,
  isEffective,
  lockAccount,
  lockPolicy,
  type AccountScope,
} from "./authority-scope.ts";
import {
  confirmSessionDelivery,
  saveCredentialSession,
} from "./authority-sessions.ts";
import { authorityLifetime, newToken, tokenDigest } from "./authority-token.ts";
import {
  readKey,
  recordAssertion,
  transitionCeremony,
  type StoredKey,
} from "./credential-store.ts";
import { permitsIncidentCredential } from "./incident-provenance.ts";
import { authenticationAlgorithms, incidentEpoch } from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";
import type { StorageAccess } from "./transaction.ts";
import {
  makeAssertionOptions,
  verifyAssertion,
  type AssertionInput,
  type VerifiedAssertion,
} from "./webauthn.ts";

const denied = { kind: "denied" } as const;
const limited = { kind: "limited" } as const;

async function issue(client: Client, origin: string, now: () => Date) {
  const epoch = await lockPolicy(client);
  if (epoch === undefined) return denied;
  // Serialize the run-wide issue budget before reading the time.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('latchmap_rp'), hashtext('login_issue'))",
  );
  const at = now();
  if (!(await isEffective(client, epoch, at))) return denied;
  const budget = await client.query(
    `INSERT INTO latchmap_rp.login_issue_limit AS b (rp_id,window_end,attempts)
     VALUES ($1,$2::timestamptz + INTERVAL '1 minute',1)
     ON CONFLICT (rp_id) DO UPDATE SET
       window_end = CASE WHEN b.window_end <= $2 THEN EXCLUDED.window_end ELSE b.window_end END,
       attempts = CASE WHEN b.window_end <= $2 THEN 1 ELSE b.attempts + 1 END
     WHERE b.window_end <= $2 OR b.attempts < 12`,
    [rpId, at],
  );
  if (budget.rowCount !== 1) return limited;
  const token = newToken();
  const nonce = newToken();
  const expiresAt = new Date(at.getTime() + authorityLifetime.challenge);
  await client.query(
    "DELETE FROM latchmap_rp.login_tickets WHERE rp_id = $1 AND expires_at <= $2",
    [rpId, at],
  );
  await client.query(
    `INSERT INTO latchmap_rp.login_tickets (rp_id,ticket_digest,challenge_digest,policy_epoch,origin,issued_at,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      rpId,
      tokenDigest(token),
      tokenDigest(nonce),
      epoch,
      origin,
      at,
      expiresAt,
    ],
  );
  return { kind: "issued", token, nonce } as const;
}

async function takeTicket(
  client: Client,
  ticket: Buffer,
  digest: Buffer,
  origin: string,
  epoch: number,
) {
  const {
    rows: [row],
  } = await client.query<{ issued_at: Date; expires_at: Date }>(
    `DELETE FROM latchmap_rp.login_tickets
     WHERE rp_id = $1 AND ticket_digest = $2 AND challenge_digest = $3 AND origin = $4 AND policy_epoch = $5
     RETURNING issued_at, expires_at`,
    [rpId, ticket, digest, origin, epoch],
  );
  return row;
}

interface LoginClaim extends AccountScope {
  readonly kind: "claimed";
  readonly key: StoredKey;
  readonly operation: string;
  readonly challenge: string;
  readonly requestDigest: Buffer;
}

async function claim(
  client: Client,
  token: string,
  input: AssertionInput,
  origin: string,
  now: () => Date,
) {
  // The authenticator selects the account. Neither a submitted handle by itself nor a ticket can sign in.
  const candidate =
    input.userHandle === null
      ? undefined
      : await readKey(client, input.credentialId, "active");
  const scope =
    candidate === undefined
      ? undefined
      : await lockAccount(client, candidate.account, now);
  const epoch = scope?.epoch ?? (await lockPolicy(client));
  if (epoch === undefined) return denied;
  const digest = tokenDigest(input.nonce);
  const requestDigest = tokenDigest(token);
  const ticket = await takeTicket(client, requestDigest, digest, origin, epoch);
  if (ticket === undefined || scope === undefined || input.userHandle === null)
    return denied;
  const at = now();
  if (
    ticket.issued_at > at ||
    ticket.expires_at <= at ||
    !(await isEffective(client, epoch, at))
  )
    return denied;
  if (!(await admitAccountAttempt(client, { ...scope, at }))) return limited;
  const key = await readKey(
    client,
    input.credentialId,
    "active",
    scope.account,
  );
  if (
    key === undefined ||
    !key.userHandle.equals(input.userHandle) ||
    !authenticationAlgorithms(epoch).includes(key.algorithm) ||
    (epoch === incidentEpoch &&
      !(await permitsIncidentCredential(
        client,
        { ...scope, at },
        key.reference,
      )))
  )
    return denied;

  const operation = randomUUID();
  const challenge = randomUUID();
  await client.query(
    `WITH saved AS (
       INSERT INTO latchmap_rp.operations
         (rp_id,account_id,operation_id,purpose,source_credential,request_digest,idempotency_key,policy_epoch,
          created_at,updated_at,expires_at,origin)
       VALUES ($1,$2,$3,'login',$4,$5,$3,$6,$7,$7,$8,$9)
       RETURNING operation_id
     )
     INSERT INTO latchmap_rp.events (rp_id,account_id,operation_id,policy_epoch,at,next_state,reason)
     SELECT $1,$2,operation_id,$6,$7,'open','OPERATION_OPENED' FROM saved`,
    [
      rpId,
      scope.account,
      operation,
      key.reference,
      requestDigest,
      epoch,
      at,
      ticket.expires_at,
      origin,
    ],
  );
  await client.query(
    `INSERT INTO latchmap_rp.challenges
       (rp_id,account_id,operation_id,challenge_id,challenge_digest,purpose,issued_at,expires_at,state,
        claimed_at,claim_id,claimed_credential,origin)
     VALUES ($1,$2,$3,$4,$5,'login',$6,$7,'claimed',$8,gen_random_uuid(),$9,$10)`,
    [
      rpId,
      scope.account,
      operation,
      challenge,
      digest,
      ticket.issued_at,
      ticket.expires_at,
      at,
      key.reference,
      origin,
    ],
  );
  return {
    kind: "claimed",
    account: scope.account,
    at,
    epoch,
    key,
    operation,
    challenge,
    requestDigest,
  } satisfies LoginClaim;
}

async function finish(
  client: Client,
  check: LoginClaim,
  facts: VerifiedAssertion | undefined,
  origin: string,
  now: () => Date,
) {
  const { account, challenge, epoch, key, operation, requestDigest } = check;
  const scope = await lockAccount(client, account, now);
  if (scope?.epoch !== epoch) return denied;
  const open = await client.query(
    `SELECT 1 FROM latchmap_rp.operations
     WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND policy_epoch = $4
       AND origin = $5 AND request_digest = $6 AND purpose = 'login' AND state = 'open' AND source_credential = $7
     FOR UPDATE`,
    [rpId, account, operation, epoch, origin, requestDigest, key.reference],
  );
  if (open.rowCount !== 1) return denied;
  const locked = await client.query(
    `SELECT 1 FROM latchmap_rp.challenges
     WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND challenge_id = $4
       AND purpose = 'login' AND state = 'claimed' AND origin = $5 AND claimed_credential = $6 AND session_id IS NULL
     FOR UPDATE`,
    [rpId, account, operation, challenge, origin, key.reference],
  );
  if (locked.rowCount !== 1) return denied;
  await client.query(
    `SELECT 1 FROM latchmap_rp.credentials WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3 FOR UPDATE`,
    [rpId, account, key.reference],
  );
  const at = now();
  const current = { account, epoch, at };
  if (
    !authenticationAlgorithms(epoch).includes(key.algorithm) ||
    !(await isEffective(client, epoch, at)) ||
    (epoch === incidentEpoch &&
      !(await permitsIncidentCredential(client, current, key.reference)))
  )
    return denied;
  const spent = await client.query(
    `UPDATE latchmap_rp.challenges SET state = 'consumed', consumed_at = $5
     WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 AND challenge_id = $4 AND claimed_at <= $5 AND expires_at > $5`,
    [rpId, account, operation, challenge, at],
  );
  if (spent.rowCount !== 1) return denied;
  if (
    facts === undefined ||
    !(await recordAssertion(client, key, facts, at, "login"))
  ) {
    await transitionCeremony(client, current, operation, "open", "failed");
    return denied;
  }
  await transitionCeremony(client, current, operation, "open", "completed");
  return saveCredentialSession(client, current, key.reference, origin);
}

export function passkeyLogin(
  access: StorageAccess,
  origin: string,
  now: () => Date,
) {
  return {
    async loginOptions() {
      const result = await decideAuthority(access, (client) =>
        issue(client, origin, now),
      );
      if (result.kind !== "issued") return result;
      return {
        kind: "login_options",
        token: result.token,
        options: await makeAssertionOptions(result.nonce),
      } as const;
    },
    async loginFinish(token: string, input: AssertionInput) {
      const check = await decideAuthority(access, (client) =>
        claim(client, token, input, origin, now),
      );
      if (check.kind !== "claimed") return check;
      const facts = await verifyAssertion(input, origin, check.key);
      const result = await decideAuthority(access, (client) =>
        finish(client, check, facts, origin, now),
      );
      return result.kind === "committed"
        ? confirmSessionDelivery(access, result, origin, now)
        : result;
    },
    cancelLogin(token: string, nonce: string) {
      return decideAuthority(access, async (client) => {
        const epoch = await lockPolicy(client);
        if (epoch === undefined) return denied;
        const ticket = await takeTicket(
          client,
          tokenDigest(token),
          tokenDigest(nonce),
          origin,
          epoch,
        );
        return ticket === undefined ? denied : ({ kind: "done" } as const);
      });
    },
  };
}
