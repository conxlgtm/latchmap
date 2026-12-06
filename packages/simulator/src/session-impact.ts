import type {
  AccountBundle,
  AssessmentContext,
} from "@latchmap/auditor/account-view";
import {
  incidentLineageMembership,
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type { ReplacementCredential } from "@latchmap/core/replacement-types";
import type { SessionImpact } from "./public-result.ts";

export type SessionTotals = {
  -readonly [K in keyof SessionImpact]: SessionImpact[K];
};
type Status = Exclude<keyof SessionImpact, "accountsWithoutInventory">;
type Origin = Pick<ReplacementCredential, "subject" | "key" | "authority">;

function disposition(
  at: AssessmentContext,
  since: number | null,
  until: number | null,
  origin: Origin | undefined,
): Status {
  if (until !== null && until <= at.now) return "expired";
  if (since === null || since > at.now || until === null) return "review";
  if (!at.incidents.length) return "unaffected";
  if (!origin) return "review";
  let uncertain = at.policy.continuity !== "verified";
  for (const incident of at.incidents) {
    const member = incidentMembership(incident.selector, origin.key);
    const lineage = incidentLineageMembership(
      incident,
      origin.authority,
      since,
    );
    if (member === true || lineage === true) return "blocked";
    uncertain ||= member === null || lineage === null;
  }
  return uncertain ? "review" : "unaffected";
}

export function sessionImpact(
  data: Pick<AccountBundle, "sessions">,
  credentials: readonly Origin[],
) {
  if (data.sessions.length === 0) return undefined;
  // Only snapshot credentials can authorize a session described by the snapshot.
  const sessions = data.sessions.map((row) => ({
    count: row.count,
    since: row.since === null ? null : policyInstant(row.since),
    until: row.until === null ? null : policyInstant(row.until),
    origin:
      row.authority === null
        ? undefined
        : credentials.find(({ subject }) => subject === row.authority),
  }));
  return (totals: SessionTotals, at: AssessmentContext) => {
    for (const session of sessions) {
      const status = disposition(
        at,
        session.since,
        session.until,
        session.origin,
      );
      totals[status] += session.count;
    }
  };
}
