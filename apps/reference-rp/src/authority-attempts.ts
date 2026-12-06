import type { Client } from "pg";
import type { ActiveSession } from "./authority-sessions.ts";
import { rpId } from "./lab-boundary.ts";

const windowMillis = 60_000;
const accountLimit = 12;
const sessionLimit = 6;

// The account lock serializes both counters, including newly created windows.
export async function admitAuthorityAttempt(
  client: Client,
  session: ActiveSession,
): Promise<boolean> {
  const end = new Date(session.at.getTime() + windowMillis);
  const result = await client.query<{ admitted: boolean }>(
    `
    WITH account_budget AS (
      INSERT INTO latchmap_rp.account_attempt_limits AS a (rp_id,account_id,window_end,attempts)
      VALUES ($1,$2,$4,1)
      ON CONFLICT (rp_id,account_id) DO UPDATE SET
        window_end = CASE WHEN a.window_end <= $5 THEN $4 ELSE a.window_end END,
        attempts = CASE WHEN a.window_end <= $5 THEN 1 ELSE a.attempts + 1 END
      WHERE a.window_end <= $5 OR a.attempts < $6
      RETURNING account_id
    ), session_budget AS (
      INSERT INTO latchmap_rp.session_attempt_limits AS s (rp_id,account_id,session_id,window_end,attempts)
      SELECT $1,account_id,$3,$4,1 FROM account_budget
      ON CONFLICT (rp_id,account_id,session_id) DO UPDATE SET
        window_end = CASE WHEN s.window_end <= $5 THEN $4 ELSE s.window_end END,
        attempts = CASE WHEN s.window_end <= $5 THEN 1 ELSE s.attempts + 1 END
      WHERE s.window_end <= $5 OR s.attempts < $7
      RETURNING session_id
    )
    SELECT EXISTS (SELECT FROM session_budget) AS admitted`,
    [
      rpId,
      session.account,
      session.session_id,
      end,
      session.at,
      accountLimit,
      sessionLimit,
    ],
  );
  return result.rows[0]?.admitted === true;
}
