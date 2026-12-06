import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import {
  decideAuthority,
  isEffective,
  lockAccount,
  type AccountScope,
  type AuthorityStorageFailure,
} from "./authority-scope.ts";
import { authorityLifetime, newToken, tokenDigest } from "./authority-token.ts";
import { independentlyEnrolledSql } from "./incident-provenance.ts";
import {
  authenticationAlgorithms,
  incidentEpoch,
  initialEpoch,
} from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";
import type { StorageAccess } from "./transaction.ts";

export interface ActiveSession extends AccountScope {
  readonly session_id: string;
  readonly authenticated_at: Date;
  readonly idle_expires_at: Date;
  readonly expires_at: Date;
  readonly authority: "bootstrap" | "credential";
  readonly authority_operation: string | null;
  readonly authenticating_credential: string | null;
  readonly assurance: "none" | "uv";
}

type ActiveRow = Omit<ActiveSession, keyof AccountScope>;
type Denied = { readonly kind: "denied" };
const denied: Denied = { kind: "denied" };

export type SessionDelivery =
  | {
      readonly kind: "granted";
      readonly token: string;
      readonly csrf: string;
      readonly maxAge: number;
    }
  | Denied
  | AuthorityStorageFailure;

type SessionStatus =
  | { readonly kind: "active"; readonly authority: ActiveSession["authority"] }
  | Denied
  | AuthorityStorageFailure;

interface CommittedSession {
  readonly kind: "committed";
  readonly token: string;
  readonly csrf: string;
  readonly expiresAt: Date;
}

// Both queries bind the RP, account, epoch, and decision time first.
const unexpiredSession = `
  s.rp_id = $1 AND s.policy_epoch = $3 AND s.invalidated_at IS NULL
  AND s.idle_expires_at > $4 AND s.expires_at > $4`;

const bootstrapAuthority = `
  EXISTS (SELECT FROM latchmap_rp.operations o
    WHERE (o.rp_id, o.account_id, o.operation_id) = (s.rp_id, s.account_id, s.authority_operation)
      AND o.origin = s.origin AND o.policy_epoch = s.policy_epoch
      AND o.purpose = 'first_enrollment' AND o.created_at = s.authenticated_at AND o.expires_at > $4
      AND (
        (o.state = 'open' AND NOT EXISTS (SELECT FROM latchmap_rp.credentials c
          WHERE (c.rp_id, c.account_id) = (s.rp_id, s.account_id)))
        OR (o.state = 'pending_proof' AND EXISTS (SELECT FROM latchmap_rp.credentials c
          WHERE (c.rp_id, c.account_id, c.credential_ref) = (o.rp_id, o.account_id, o.target_credential)
            AND c.lifecycle = 'pending' AND c.enrollment_operation = o.operation_id
            AND c.authority_session = s.session_id))
      ))`;

export async function lockSession(
  client: Client,
  token: string,
  origin: string,
  now: () => Date,
  csrf?: string,
): Promise<ActiveSession | undefined> {
  const digest = tokenDigest(token);
  const owner = (
    await client.query<{ account_id: string; session_id: string }>(
      `
    SELECT account_id, session_id FROM latchmap_rp.sessions
    WHERE rp_id = $1 AND token_digest = $2 AND origin = $3
      AND ($4::bytea IS NULL OR csrf_digest = $4)`,
      [rpId, digest, origin, csrf === undefined ? null : tokenDigest(csrf)],
    )
  ).rows[0];
  if (owner === undefined) return undefined;
  const scope = await lockAccount(client, owner.account_id, now);
  if (scope === undefined) return undefined;
  return readActiveSession(client, scope, owner.session_id, origin, now);
}

export async function recheckSession(
  client: Client,
  session: ActiveSession,
  origin: string,
  now: () => Date,
  afterLock?: () => Promise<void>,
): Promise<ActiveSession | undefined> {
  const locked = await client.query(
    `
    SELECT 1 FROM latchmap_rp.sessions
    WHERE rp_id = $1 AND account_id = $2 AND session_id = $3 AND origin = $4 AND policy_epoch = $5
    FOR UPDATE`,
    [rpId, session.account, session.session_id, origin, session.epoch],
  );
  if (locked.rowCount !== 1) return undefined;
  await afterLock?.();
  return readActiveSession(client, session, session.session_id, origin, now);
}

async function readActiveSession(
  client: Client,
  { account, epoch }: AccountScope,
  sessionId: string,
  origin: string,
  now: () => Date,
): Promise<ActiveSession | undefined> {
  const at = now();
  if (!(await isEffective(client, epoch, at))) return undefined;
  const active = (
    await client.query<ActiveRow>(
      `
    SELECT s.session_id, s.authenticated_at, s.idle_expires_at, s.expires_at, s.authority_operation,
           s.authenticating_credential, s.assurance,
           CASE WHEN s.authority_operation IS NOT NULL THEN 'bootstrap' ELSE 'credential' END AS authority
    FROM latchmap_rp.sessions s
    WHERE ${unexpiredSession} AND s.last_seen_at <= $4 AND s.account_id = $2 AND s.session_id = $5 AND s.origin = $6
      AND ((${bootstrapAuthority} AND EXISTS (
        SELECT FROM latchmap_rp.bootstrap_slot b
        WHERE (b.rp_id,b.account_id,b.session_id) = (s.rp_id,s.account_id,s.session_id)
      ))
        OR EXISTS (SELECT FROM latchmap_rp.credentials c
          WHERE (c.rp_id, c.account_id, c.credential_ref) = (s.rp_id, s.account_id, s.authenticating_credential)
            AND s.assurance = 'uv' AND c.lifecycle = 'active' AND c.proved_at <= $4
            AND c.cose_algorithm = ANY($7::integer[])
            ${epoch === incidentEpoch ? `AND ${independentlyEnrolledSql("c", "$4")}` : ""})
      )`,
      [
        rpId,
        account,
        epoch,
        at,
        sessionId,
        origin,
        authenticationAlgorithms(epoch),
      ],
    )
  ).rows[0];
  return active === undefined ? undefined : { account, epoch, at, ...active };
}

async function redeem(
  client: Client,
  code: string,
  origin: string,
  now: () => Date,
) {
  const digest = tokenDigest(code);
  const grant = (
    await client.query<{ account_id: string }>(
      `
    SELECT account_id FROM latchmap_rp.bootstrap_grants WHERE rp_id = $1 AND grant_digest = $2`,
      [rpId, digest],
    )
  ).rows[0];
  if (grant === undefined) return denied;
  const scope = await lockAccount(client, grant.account_id, now, async () => {
    // One redemption at a time per database, including across server processes.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('latchmap_rp'), hashtext('bootstrap_redemption'))",
    );
  });
  if (scope?.epoch !== initialEpoch) return denied;
  const { account, epoch } = scope;
  const locked = await client.query(
    `
    SELECT 1 FROM latchmap_rp.bootstrap_grants
    WHERE rp_id = $1 AND account_id = $2 AND policy_epoch = $3 AND grant_digest = $4
      AND consumed_at IS NULL
    FOR UPDATE`,
    [rpId, account, epoch, digest],
  );
  if (locked.rowCount !== 1) return denied;
  const at = now();
  if (!(await isEffective(client, epoch, at))) return denied;
  const used = (
    await client.query<{ expires_at: Date }>(
      `
    UPDATE latchmap_rp.bootstrap_grants g SET consumed_at = $4
    WHERE rp_id = $1 AND account_id = $2 AND policy_epoch = $3 AND grant_digest = $5
      AND g.consumed_at IS NULL AND g.issued_at <= $4 AND g.expires_at > $4
      AND NOT EXISTS (SELECT FROM latchmap_rp.credentials c WHERE (c.rp_id, c.account_id) = (g.rp_id, g.account_id))
      AND NOT EXISTS (
        SELECT FROM latchmap_rp.bootstrap_slot b
        JOIN latchmap_rp.sessions s USING (rp_id, account_id, session_id)
        JOIN latchmap_rp.accounts a USING (rp_id, account_id)
        WHERE ${unexpiredSession} AND a.lifecycle = 'active' AND (${bootstrapAuthority})
      )
    RETURNING expires_at`,
      [rpId, account, epoch, at, digest],
    )
  ).rows[0];
  if (used === undefined) return denied;

  const operation = randomUUID();
  await client.query(
    `
    WITH saved AS (
      INSERT INTO latchmap_rp.operations
        (rp_id, account_id, operation_id, purpose, request_digest, idempotency_key,
         policy_epoch, created_at, updated_at, expires_at, origin)
      VALUES ($1,$2,$3,'first_enrollment',$4,gen_random_uuid(),$5,$6,$6,$7,$8)
      RETURNING operation_id
    )
    INSERT INTO latchmap_rp.events (rp_id,account_id,operation_id,policy_epoch,at,next_state,reason)
    SELECT $1,$2,operation_id,$5,$6,'open','OPERATION_OPENED' FROM saved`,
    [rpId, account, operation, digest, epoch, at, used.expires_at, origin],
  );
  const token = newToken();
  const csrf = newToken();
  await client.query(
    `
    WITH saved AS (
      INSERT INTO latchmap_rp.sessions
        (rp_id, account_id, session_id, token_digest, csrf_digest, authority_operation, assurance,
         policy_epoch, authenticated_at, last_seen_at, idle_expires_at, expires_at, origin)
      VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,'none',$6,$7,$7,$8,$8,$9)
      RETURNING rp_id, account_id, session_id
    )
    INSERT INTO latchmap_rp.bootstrap_slot (rp_id, account_id, session_id)
    SELECT rp_id, account_id, session_id FROM saved
    ON CONFLICT (rp_id) DO UPDATE SET account_id = EXCLUDED.account_id, session_id = EXCLUDED.session_id`,
    [
      rpId,
      account,
      tokenDigest(token),
      tokenDigest(csrf),
      operation,
      epoch,
      at,
      used.expires_at,
      origin,
    ],
  );
  return {
    kind: "committed",
    token,
    csrf,
    expiresAt: used.expires_at,
  } as const;
}

// Call under the account lock, after the verified effect and before commit.
export async function saveCredentialSession(
  client: Client,
  { account, epoch, at }: AccountScope,
  credential: string,
  origin: string,
): Promise<CommittedSession> {
  const token = newToken();
  const csrf = newToken();
  const expiresAt = new Date(at.getTime() + authorityLifetime.absolute);
  const idle = new Date(at.getTime() + authorityLifetime.idle);
  await client.query(
    `INSERT INTO latchmap_rp.sessions
      (rp_id,account_id,session_id,token_digest,csrf_digest,authenticating_credential,assurance,policy_epoch,
       authenticated_at,last_seen_at,idle_expires_at,expires_at,origin)
     VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,'uv',$6,$7,$7,$8,$9,$10)`,
    [
      rpId,
      account,
      tokenDigest(token),
      tokenDigest(csrf),
      credential,
      epoch,
      at,
      idle,
      expiresAt,
      origin,
    ],
  );
  return { kind: "committed", token, csrf, expiresAt };
}

export async function confirmSessionDelivery(
  access: StorageAccess,
  delivery: CommittedSession,
  origin: string,
  now: () => Date,
): Promise<SessionDelivery> {
  const current = await decideAuthority(access, async (client) => {
    const session = await lockSession(client, delivery.token, origin, now);
    return session === undefined ? denied : ({ kind: "active" } as const);
  });
  if (current.kind !== "active") return current;
  const maxAge = Math.floor(
    (delivery.expiresAt.getTime() - now().getTime()) / 1000,
  );
  return maxAge < 1
    ? denied
    : { kind: "granted", token: delivery.token, csrf: delivery.csrf, maxAge };
}

export async function invalidateSession(
  client: Client,
  session: ActiveSession,
  origin: string,
): Promise<boolean> {
  const changed = await client.query(
    `UPDATE latchmap_rp.sessions SET invalidated_at = $6
     WHERE rp_id = $1 AND account_id = $2 AND session_id = $3 AND origin = $4
       AND policy_epoch = $5 AND invalidated_at IS NULL`,
    [
      rpId,
      session.account,
      session.session_id,
      origin,
      session.epoch,
      session.at,
    ],
  );
  return changed.rowCount === 1;
}

export function authoritySessions(
  access: StorageAccess,
  origin: string,
  now: () => Date,
) {
  function status(token: string): Promise<SessionStatus> {
    return decideAuthority(access, async (client) => {
      const session = await lockSession(client, token, origin, now);
      return session === undefined
        ? denied
        : { kind: "active", authority: session.authority };
    });
  }
  return {
    async redeem(code: string): Promise<SessionDelivery> {
      const delivery = await decideAuthority(access, (client) =>
        redeem(client, code, origin, now),
      );
      if (delivery.kind !== "committed") return delivery;
      return confirmSessionDelivery(access, delivery, origin, now);
    },
    status,
    logout(
      token: string,
      csrf: string,
    ): Promise<{ readonly kind: "done" } | Denied | AuthorityStorageFailure> {
      return decideAuthority(access, async (client) => {
        const current = await lockSession(client, token, origin, now, csrf);
        if (current === undefined) return denied;
        const session = await recheckSession(client, current, origin, now);
        if (session === undefined) return denied;
        return (await invalidateSession(client, session, origin))
          ? { kind: "done" }
          : denied;
      });
    },
  };
}
