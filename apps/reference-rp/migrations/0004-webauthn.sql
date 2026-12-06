-- A pre-authentication ticket cannot grant authority. Its single use creates a scoped login claim.
CREATE TABLE latchmap_rp.login_tickets (
  rp_id text NOT NULL,
  ticket_digest bytea NOT NULL CHECK (octet_length(ticket_digest) = 32),
  challenge_digest bytea NOT NULL CHECK (octet_length(challenge_digest) = 32),
  policy_epoch integer NOT NULL,
  origin text NOT NULL CHECK (octet_length(origin) BETWEEN 1 AND 512),
  issued_at timestamptz NOT NULL CHECK (isfinite(issued_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > issued_at
    AND expires_at <= issued_at + INTERVAL '2 minutes'),
  PRIMARY KEY (rp_id, ticket_digest),
  UNIQUE (rp_id, challenge_digest),
  FOREIGN KEY (rp_id, policy_epoch) REFERENCES latchmap_rp.policy_history (rp_id, epoch)
);

CREATE TABLE latchmap_rp.login_issue_limit (
  rp_id text PRIMARY KEY REFERENCES latchmap_rp.policy_state (rp_id),
  window_end timestamptz NOT NULL CHECK (isfinite(window_end)),
  attempts integer NOT NULL CHECK (attempts > 0)
);

REVOKE ALL ON latchmap_rp.login_tickets, latchmap_rp.login_issue_limit FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON latchmap_rp.login_tickets TO latchmap_runtime;
GRANT SELECT, INSERT ON latchmap_rp.login_issue_limit TO latchmap_runtime;
GRANT UPDATE (window_end, attempts) ON latchmap_rp.login_issue_limit TO latchmap_runtime;
GRANT INSERT (state, claim_id, claimed_at, claimed_credential) ON latchmap_rp.challenges TO latchmap_runtime;
