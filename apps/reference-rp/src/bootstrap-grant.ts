import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { decideAuthority, isEffective, lockPolicy } from "./authority-scope.ts";
import { authorityLifetime, newToken, tokenDigest } from "./authority-token.ts";
import { initialEpoch } from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import type { StorageAccess } from "./transaction.ts";

async function issue(client: Client, now: () => Date) {
  const epoch = await lockPolicy(client);
  if (epoch !== initialEpoch) return undefined;

  const issuedAt = now();
  if (!(await isEffective(client, epoch, issuedAt))) return undefined;
  const expiresAt = new Date(issuedAt.getTime() + authorityLifetime.bootstrap);
  const code = newToken();
  await client.query(
    `WITH account AS (
       INSERT INTO latchmap_rp.accounts
         (rp_id, account_id, user_handle, assurance, lifecycle, created_at)
       VALUES ($1, $2, $3, 'none', 'active', $4)
       RETURNING rp_id, account_id
     )
     INSERT INTO latchmap_rp.bootstrap_grants
       (rp_id, account_id, grant_digest, policy_epoch, issued_at, expires_at)
     SELECT rp_id, account_id, $5, $6, $4, $7 FROM account`,
    [
      rpId,
      randomUUID(),
      randomBytes(32),
      issuedAt,
      tokenDigest(code),
      epoch,
      expiresAt,
    ],
  );
  return code;
}

export async function issueBootstrapGrant(
  access: StorageAccess,
  now: () => Date,
): Promise<string> {
  const result = await decideAuthority(access, (client) =>
    issue(client, now),
  ).catch(() => {
    throw new LabFault("LAB_BOOTSTRAP_UNCONFIRMED", 3);
  });
  if (result === undefined) throw new LabFault("LAB_BOOTSTRAP_DENIED");
  if (typeof result !== "string")
    throw new LabFault(
      result.kind === "unavailable"
        ? "LAB_BOOTSTRAP_UNAVAILABLE"
        : "LAB_BOOTSTRAP_UNCONFIRMED",
      3,
    );
  return result;
}
