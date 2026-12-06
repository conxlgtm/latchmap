import type { Client } from "pg";
import { rpId } from "./lab-boundary.ts";
import { inTransaction, type StorageAccess } from "./transaction.ts";

export interface AccountScope {
  readonly account: string;
  readonly epoch: number;
  readonly at: Date;
}

export async function lockPolicy(client: Client): Promise<number | undefined> {
  const head = (
    await client.query<{ epoch: number; restore_state: string }>(
      "SELECT epoch, restore_state FROM latchmap_rp.lock_policy($1)",
      [rpId],
    )
  ).rows[0];
  return head?.restore_state === "verified" ? head.epoch : undefined;
}

export async function isEffective(
  client: Client,
  epoch: number,
  at: Date,
): Promise<boolean> {
  const result = await client.query(
    `
    SELECT 1 FROM latchmap_rp.policy_history WHERE rp_id = $1 AND epoch = $2 AND effective_at <= $3`,
    [rpId, epoch, at],
  );
  return result.rows.length === 1;
}

export async function lockAccount(
  client: Client,
  account: string,
  now: () => Date,
): Promise<AccountScope | undefined> {
  const epoch = await lockPolicy(client);
  if (epoch === undefined) return undefined;
  const row = (
    await client.query<{ account_id: string }>(
      `
    SELECT account_id FROM latchmap_rp.accounts
    WHERE rp_id = $1 AND account_id = $2 AND lifecycle = 'active' FOR UPDATE`,
      [rpId, account],
    )
  ).rows[0];
  if (row === undefined) return undefined;
  const at = now();
  return (await isEffective(client, epoch, at))
    ? { account: row.account_id, epoch, at }
    : undefined;
}

export type AuthorityStorageFailure = {
  readonly kind: "unavailable" | "unconfirmed";
};

export async function decideAuthority<Decision>(
  access: StorageAccess,
  decision: (client: Client) => Promise<Decision>,
): Promise<Decision | AuthorityStorageFailure> {
  for (let attempt = 1; ; attempt++) {
    const result = await access((client, control) =>
      inTransaction(control, () => decision(client)),
    );
    if (result.kind === "committed") return result.value;
    if (result.kind === "rolled-back" && result.retryable && attempt < 3)
      continue;
    return {
      kind: result.kind === "rolled-back" ? "unavailable" : "unconfirmed",
    };
  }
}
