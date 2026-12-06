import { decideAuthority } from "./authority-scope.ts";
import {
  authoritySessions,
  lockSession,
  recheckSession,
} from "./authority-sessions.ts";
import { authorityLifetime } from "./authority-token.ts";
import { firstEnrollment } from "./first-enrollment.ts";
import { incidentEpoch } from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";
import { passkeyLogin } from "./passkey-login.ts";
import type { ReadCoexistence } from "./routine-evidence.ts";
import { routineReplacement } from "./routine-replacement.ts";
import type { StorageAccess } from "./transaction.ts";

const denied = { kind: "denied" } as const;

export function labAuthority(
  access: StorageAccess,
  origin: string,
  now: () => Date,
  coexistence?: ReadCoexistence,
) {
  const { view: replacementView, ...replacement } = routineReplacement(
    access,
    origin,
    now,
    coexistence,
  );
  return {
    ...authoritySessions(access, origin, now),
    ...firstEnrollment(access, origin, now),
    ...passkeyLogin(access, origin, now),
    ...replacement,
    credentials(token: string) {
      return decideAuthority(access, async (client) => {
        const current = await lockSession(client, token, origin, now);
        if (current === undefined) return denied;
        const session = await recheckSession(client, current, origin, now);
        if (session === undefined) return denied;
        const { rows } = await client.query<{
          lifecycle: "pending" | "active" | "quarantined" | "retired";
          proved_at: Date | null;
          replacement_key: boolean;
        }>(
          `SELECT k.lifecycle, k.proved_at, (o.purpose = 'migration') IS TRUE AS replacement_key
           FROM latchmap_rp.credentials k
           LEFT JOIN latchmap_rp.operations o ON (o.rp_id,o.account_id,o.operation_id) = (k.rp_id,k.account_id,k.enrollment_operation)
           WHERE k.rp_id = $1 AND k.account_id = $2 AND k.created_at <= $3
           ORDER BY replacement_key DESC, k.created_at, k.credential_ref`,
          [rpId, session.account, session.at],
        );
        if (session.authority === "credential") {
          const idle = new Date(
            Math.min(
              session.expires_at.getTime(),
              session.at.getTime() + authorityLifetime.idle,
            ),
          );
          await client.query(
            `UPDATE latchmap_rp.sessions SET last_seen_at = $4, idle_expires_at = $5
             WHERE rp_id = $1 AND account_id = $2 AND session_id = $3`,
            [rpId, session.account, session.session_id, session.at, idle],
          );
        }
        const replacement = await replacementView(client, session);
        return {
          kind: "credentials",
          view: {
            passkeys: rows.map((row, index) => ({
              label:
                replacement === null
                  ? index === 0
                    ? "First passkey"
                    : `Passkey ${index + 1}`
                  : row.replacement_key
                    ? "New passkey"
                    : "Original passkey",
              state: row.lifecycle,
              lastProof: row.proved_at?.toISOString() ?? null,
            })),
            canEnroll: session.authority === "bootstrap" && rows.length === 0,
            canProve:
              session.authority === "bootstrap" &&
              rows.length === 1 &&
              rows[0]?.lifecycle === "pending",
            replacement,
            ...(session.epoch === incidentEpoch
              ? ({ enrollment: "frozen" } as const)
              : {}),
          },
        } as const;
      });
    },
  };
}
