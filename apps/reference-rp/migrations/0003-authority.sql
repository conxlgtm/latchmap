CREATE TABLE latchmap_rp.bootstrap_grants (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  grant_digest bytea NOT NULL CHECK (octet_length(grant_digest) = 32),
  policy_epoch integer NOT NULL,
  issued_at timestamptz NOT NULL CHECK (isfinite(issued_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > issued_at
    AND expires_at <= issued_at + INTERVAL '5 minutes'),
  consumed_at timestamptz CHECK (isfinite(consumed_at) AND consumed_at >= issued_at AND consumed_at < expires_at),
  PRIMARY KEY (rp_id, account_id),
  UNIQUE (rp_id, grant_digest),
  FOREIGN KEY (rp_id, account_id) REFERENCES latchmap_rp.accounts (rp_id, account_id),
  FOREIGN KEY (rp_id, policy_epoch) REFERENCES latchmap_rp.policy_history (rp_id, epoch)
);

CREATE INDEX bootstrap_grants_policy_epoch_idx ON latchmap_rp.bootstrap_grants (rp_id, policy_epoch);

CREATE FUNCTION latchmap_rp.guard_bootstrap_grant_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.consumed_at IS NOT NULL THEN
    RAISE check_violation USING MESSAGE = 'consumed bootstrap grant cannot change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER bootstrap_grants_guard_update BEFORE UPDATE ON latchmap_rp.bootstrap_grants
  FOR EACH ROW EXECUTE FUNCTION latchmap_rp.guard_bootstrap_grant_update();

REVOKE ALL ON FUNCTION latchmap_rp.guard_bootstrap_grant_update() FROM PUBLIC;

CREATE TABLE latchmap_rp.bootstrap_slot (
  rp_id text PRIMARY KEY,
  account_id uuid NOT NULL,
  session_id uuid NOT NULL,
  FOREIGN KEY (rp_id, account_id, session_id) REFERENCES latchmap_rp.sessions (rp_id, account_id, session_id)
);

CREATE TABLE latchmap_rp.account_attempt_limits (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  window_end timestamptz NOT NULL CHECK (isfinite(window_end)),
  attempts integer NOT NULL CHECK (attempts >= 0),
  PRIMARY KEY (rp_id, account_id),
  FOREIGN KEY (rp_id, account_id) REFERENCES latchmap_rp.accounts (rp_id, account_id)
);

CREATE TABLE latchmap_rp.session_attempt_limits (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  session_id uuid NOT NULL,
  window_end timestamptz NOT NULL CHECK (isfinite(window_end)),
  attempts integer NOT NULL CHECK (attempts >= 0),
  PRIMARY KEY (rp_id, account_id, session_id),
  FOREIGN KEY (rp_id, account_id, session_id) REFERENCES latchmap_rp.sessions (rp_id, account_id, session_id)
);

-- Existing rows have no origin evidence and cannot grant authority.
ALTER TABLE latchmap_rp.operations
  ADD COLUMN origin text CHECK (octet_length(origin) BETWEEN 1 AND 512);
ALTER TABLE latchmap_rp.sessions
  ADD COLUMN origin text CHECK (octet_length(origin) BETWEEN 1 AND 512);

ALTER TABLE latchmap_rp.challenges
  ADD COLUMN origin text CHECK (octet_length(origin) BETWEEN 1 AND 512),
  ADD COLUMN claim_id uuid,
  ADD COLUMN claimed_credential uuid,
  ADD CONSTRAINT challenges_claim_credential_fk FOREIGN KEY (rp_id, account_id, claimed_credential)
    REFERENCES latchmap_rp.credentials (rp_id, account_id, credential_ref),
  ADD CONSTRAINT challenges_claim_binding CHECK (
    CASE WHEN origin IS NULL THEN claim_id IS NULL
    ELSE (claim_id IS NULL) = (claimed_at IS NULL) END
  ),
  ADD CONSTRAINT challenges_claim_credential_shape CHECK (
    (claimed_credential IS NOT NULL) = (claim_id IS NOT NULL AND purpose <> 'registration')
  );

CREATE UNIQUE INDEX challenges_claim_idx ON latchmap_rp.challenges (rp_id, claim_id)
  WHERE claim_id IS NOT NULL;

-- A challenge without a recorded origin can expire but cannot grant authority.
CREATE OR REPLACE FUNCTION latchmap_rp.guard_challenge_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.origin IS NOT DISTINCT FROM OLD.origin AND (
    (OLD.state = 'issued' AND NEW.state = 'claimed' AND OLD.origin IS NOT NULL)
    OR (OLD.state = 'issued' AND NEW.state = 'expired' AND NEW.claimed_at IS NULL)
    OR (OLD.state = 'claimed' AND NEW.state IN ('consumed', 'expired')
      AND NEW.claimed_at = OLD.claimed_at AND NEW.claim_id IS NOT DISTINCT FROM OLD.claim_id
      AND NEW.claimed_credential IS NOT DISTINCT FROM OLD.claimed_credential
      AND (NEW.state = 'expired' OR OLD.claim_id IS NOT NULL))
  ) THEN
    RETURN NEW;
  END IF;
  RAISE check_violation USING MESSAGE = 'invalid challenge transition';
END;
$$;

REVOKE ALL ON latchmap_rp.bootstrap_grants, latchmap_rp.bootstrap_slot,
  latchmap_rp.account_attempt_limits, latchmap_rp.session_attempt_limits FROM PUBLIC;
GRANT SELECT ON latchmap_rp.bootstrap_grants TO latchmap_runtime;
GRANT INSERT (rp_id, account_id, grant_digest, policy_epoch, issued_at, expires_at)
  ON latchmap_rp.bootstrap_grants TO latchmap_runtime;
GRANT UPDATE (consumed_at) ON latchmap_rp.bootstrap_grants TO latchmap_runtime;
GRANT SELECT, INSERT ON latchmap_rp.bootstrap_slot TO latchmap_runtime;
GRANT UPDATE (account_id, session_id) ON latchmap_rp.bootstrap_slot TO latchmap_runtime;
GRANT SELECT, INSERT ON latchmap_rp.account_attempt_limits, latchmap_rp.session_attempt_limits TO latchmap_runtime;
GRANT UPDATE (window_end, attempts)
  ON latchmap_rp.account_attempt_limits, latchmap_rp.session_attempt_limits TO latchmap_runtime;
GRANT INSERT (origin) ON latchmap_rp.challenges TO latchmap_runtime;
GRANT INSERT (origin) ON latchmap_rp.operations TO latchmap_runtime;
GRANT UPDATE (claim_id, claimed_credential) ON latchmap_rp.challenges TO latchmap_runtime;
