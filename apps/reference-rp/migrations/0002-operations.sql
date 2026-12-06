CREATE FUNCTION latchmap_rp.operation_reason(next_state text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE next_state
    WHEN 'open' THEN 'OPERATION_OPENED'
    WHEN 'pending_proof' THEN 'OPERATION_PENDING_PROOF'
    WHEN 'proved' THEN 'OPERATION_PROVED'
    WHEN 'completed' THEN 'OPERATION_COMPLETED'
    WHEN 'cancelled' THEN 'OPERATION_CANCELLED'
    WHEN 'expired' THEN 'OPERATION_EXPIRED'
    WHEN 'failed' THEN 'OPERATION_FAILED'
  END
$$;

CREATE TABLE latchmap_rp.operations (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('migration', 'first_enrollment', 'login')),
  source_credential uuid,
  target_credential uuid,
  authority_session uuid,
  request_digest bytea NOT NULL CHECK (octet_length(request_digest) = 32),
  idempotency_key uuid NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'pending_proof', 'proved', 'completed', 'cancelled', 'expired', 'failed')),
  policy_epoch integer NOT NULL,
  created_at timestamptz NOT NULL CHECK (isfinite(created_at)),
  updated_at timestamptz NOT NULL CHECK (isfinite(updated_at) AND updated_at >= created_at),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > created_at),
  result_code text,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (rp_id, account_id, operation_id),
  UNIQUE (rp_id, account_id, idempotency_key),
  FOREIGN KEY (rp_id, account_id) REFERENCES latchmap_rp.accounts (rp_id, account_id),
  FOREIGN KEY (rp_id, policy_epoch) REFERENCES latchmap_rp.policy_history (rp_id, epoch),
  FOREIGN KEY (rp_id, account_id, source_credential) REFERENCES latchmap_rp.credentials (rp_id, account_id, credential_ref),
  FOREIGN KEY (rp_id, account_id, target_credential) REFERENCES latchmap_rp.credentials (rp_id, account_id, credential_ref),
  CHECK (state <> 'open' OR result_code IS NULL),
  CHECK (result_code IS NULL OR result_code IS NOT DISTINCT FROM latchmap_rp.operation_reason(state)),
  CHECK (purpose <> 'migration' OR (source_credential IS NOT NULL AND authority_session IS NOT NULL)),
  CHECK (source_credential <> target_credential),
  CHECK (state NOT IN ('pending_proof', 'proved') OR (purpose <> 'login' AND target_credential IS NOT NULL)),
  CHECK (state <> 'completed' OR purpose = 'login' OR target_credential IS NOT NULL),
  CHECK (state <> 'open' OR updated_at < expires_at),
  CHECK (state <> 'expired' OR updated_at >= expires_at)
);

CREATE UNIQUE INDEX operations_live_migration_idx ON latchmap_rp.operations (rp_id, account_id)
  WHERE purpose = 'migration' AND state IN ('open', 'pending_proof', 'proved');
CREATE INDEX operations_policy_epoch_idx ON latchmap_rp.operations (rp_id, policy_epoch);
CREATE INDEX operations_source_credential_idx ON latchmap_rp.operations (rp_id, account_id, source_credential)
  WHERE source_credential IS NOT NULL;
CREATE INDEX operations_target_credential_idx ON latchmap_rp.operations (rp_id, account_id, target_credential)
  WHERE target_credential IS NOT NULL;
CREATE INDEX operations_authority_session_idx ON latchmap_rp.operations (rp_id, account_id, authority_session)
  WHERE authority_session IS NOT NULL;

CREATE TABLE latchmap_rp.sessions (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  session_id uuid NOT NULL,
  token_digest bytea NOT NULL CHECK (octet_length(token_digest) = 32),
  csrf_digest bytea NOT NULL CHECK (octet_length(csrf_digest) = 32),
  authenticating_credential uuid,
  authority_operation uuid,
  assurance text NOT NULL CHECK (assurance IN ('none', 'uv')),
  policy_epoch integer NOT NULL,
  authenticated_at timestamptz NOT NULL CHECK (isfinite(authenticated_at)),
  last_seen_at timestamptz NOT NULL CHECK (isfinite(last_seen_at) AND last_seen_at >= authenticated_at),
  idle_expires_at timestamptz NOT NULL CHECK (isfinite(idle_expires_at) AND idle_expires_at > last_seen_at),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at >= idle_expires_at),
  invalidated_at timestamptz CHECK (isfinite(invalidated_at) AND invalidated_at >= last_seen_at),
  PRIMARY KEY (rp_id, account_id, session_id),
  UNIQUE (rp_id, token_digest),
  FOREIGN KEY (rp_id, account_id) REFERENCES latchmap_rp.accounts (rp_id, account_id),
  FOREIGN KEY (rp_id, policy_epoch) REFERENCES latchmap_rp.policy_history (rp_id, epoch),
  FOREIGN KEY (rp_id, account_id, authenticating_credential) REFERENCES latchmap_rp.credentials (rp_id, account_id, credential_ref),
  FOREIGN KEY (rp_id, account_id, authority_operation) REFERENCES latchmap_rp.operations (rp_id, account_id, operation_id),
  CHECK (num_nonnulls(authenticating_credential, authority_operation) = 1)
);

CREATE INDEX sessions_policy_epoch_idx ON latchmap_rp.sessions (rp_id, policy_epoch);
CREATE INDEX sessions_authenticating_credential_idx ON latchmap_rp.sessions (rp_id, account_id, authenticating_credential)
  WHERE authenticating_credential IS NOT NULL;
CREATE INDEX sessions_authority_operation_idx ON latchmap_rp.sessions (rp_id, account_id, authority_operation)
  WHERE authority_operation IS NOT NULL;

ALTER TABLE latchmap_rp.operations ADD CONSTRAINT operations_authority_session_fk
  FOREIGN KEY (rp_id, account_id, authority_session) REFERENCES latchmap_rp.sessions (rp_id, account_id, session_id);
ALTER TABLE latchmap_rp.credentials
  ADD COLUMN authority_session uuid,
  ADD COLUMN enrollment_operation uuid,
  ADD CONSTRAINT credentials_authority_session_fk
    FOREIGN KEY (rp_id, account_id, authority_session) REFERENCES latchmap_rp.sessions (rp_id, account_id, session_id),
  ADD CONSTRAINT credentials_enrollment_operation_fk
    FOREIGN KEY (rp_id, account_id, enrollment_operation) REFERENCES latchmap_rp.operations (rp_id, account_id, operation_id);

CREATE INDEX credentials_authority_session_idx ON latchmap_rp.credentials (rp_id, account_id, authority_session)
  WHERE authority_session IS NOT NULL;
CREATE INDEX credentials_enrollment_operation_idx ON latchmap_rp.credentials (rp_id, account_id, enrollment_operation)
  WHERE enrollment_operation IS NOT NULL;

CREATE TABLE latchmap_rp.challenges (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  challenge_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  session_id uuid,
  challenge_digest bytea NOT NULL CHECK (octet_length(challenge_digest) = 32),
  purpose text NOT NULL CHECK (purpose IN ('registration', 'login', 'proof')),
  allowed_algorithms integer[] CHECK (CASE WHEN array_ndims(allowed_algorithms) = 1
    THEN array_position(allowed_algorithms, NULL) IS NULL ELSE allowed_algorithms IS NULL END),
  issued_at timestamptz NOT NULL CHECK (isfinite(issued_at)),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > issued_at),
  state text NOT NULL DEFAULT 'issued',
  claimed_at timestamptz CHECK (isfinite(claimed_at) AND claimed_at >= issued_at AND claimed_at < expires_at),
  consumed_at timestamptz CHECK (isfinite(consumed_at) AND consumed_at >= claimed_at AND consumed_at < expires_at),
  PRIMARY KEY (rp_id, account_id, challenge_id),
  UNIQUE (rp_id, challenge_digest),
  FOREIGN KEY (rp_id, account_id, operation_id) REFERENCES latchmap_rp.operations (rp_id, account_id, operation_id),
  FOREIGN KEY (rp_id, account_id, session_id) REFERENCES latchmap_rp.sessions (rp_id, account_id, session_id),
  CHECK (purpose <> 'registration' OR allowed_algorithms IS NOT NULL),
  CHECK (CASE state
    WHEN 'issued' THEN claimed_at IS NULL AND consumed_at IS NULL
    WHEN 'claimed' THEN claimed_at IS NOT NULL AND consumed_at IS NULL
    WHEN 'consumed' THEN claimed_at IS NOT NULL AND consumed_at IS NOT NULL
    WHEN 'expired' THEN consumed_at IS NULL
    ELSE false END)
);

CREATE INDEX challenges_operation_idx ON latchmap_rp.challenges (rp_id, account_id, operation_id);
CREATE INDEX challenges_session_idx ON latchmap_rp.challenges (rp_id, account_id, session_id)
  WHERE session_id IS NOT NULL;

CREATE TABLE latchmap_rp.challenge_credentials (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  challenge_id uuid NOT NULL,
  credential_ref uuid NOT NULL,
  PRIMARY KEY (rp_id, account_id, challenge_id, credential_ref),
  FOREIGN KEY (rp_id, account_id, challenge_id) REFERENCES latchmap_rp.challenges (rp_id, account_id, challenge_id),
  FOREIGN KEY (rp_id, account_id, credential_ref) REFERENCES latchmap_rp.credentials (rp_id, account_id, credential_ref)
);

CREATE INDEX challenge_credentials_credential_idx ON latchmap_rp.challenge_credentials (rp_id, account_id, credential_ref);

CREATE FUNCTION latchmap_rp.operation_transition_allowed(previous_state text, next_state text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN previous_state IS NULL THEN next_state = 'open'
    WHEN next_state IN ('cancelled', 'expired', 'failed') THEN previous_state IN ('open', 'pending_proof', 'proved')
    WHEN previous_state = 'open' THEN next_state IN ('pending_proof', 'completed')
    WHEN previous_state = 'pending_proof' THEN next_state = 'proved'
    WHEN previous_state = 'proved' THEN next_state = 'completed'
    ELSE false
  END
$$;

CREATE TABLE latchmap_rp.events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  policy_epoch integer NOT NULL,
  at timestamptz NOT NULL CHECK (isfinite(at)),
  previous_state text,
  next_state text NOT NULL,
  reason text NOT NULL,
  FOREIGN KEY (rp_id, account_id, operation_id) REFERENCES latchmap_rp.operations (rp_id, account_id, operation_id),
  FOREIGN KEY (rp_id, policy_epoch) REFERENCES latchmap_rp.policy_history (rp_id, epoch),
  CHECK (latchmap_rp.operation_transition_allowed(previous_state, next_state)),
  CHECK (reason IS NOT DISTINCT FROM latchmap_rp.operation_reason(next_state))
);

CREATE INDEX events_operation_idx ON latchmap_rp.events (rp_id, account_id, operation_id, event_id);
CREATE INDEX events_policy_epoch_idx ON latchmap_rp.events (rp_id, policy_epoch);

CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON latchmap_rp.events
  FOR EACH STATEMENT EXECUTE FUNCTION latchmap_rp.reject_log_change();

CREATE FUNCTION latchmap_rp.guard_operation_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.state IN ('completed', 'cancelled', 'expired', 'failed') THEN
    RAISE check_violation USING MESSAGE = 'terminal operation cannot change';
  END IF;
  IF NEW.state <> OLD.state AND (
    NOT latchmap_rp.operation_transition_allowed(OLD.state, NEW.state)
    OR (OLD.state = 'open' AND NEW.state = 'completed' AND OLD.purpose <> 'login')
    OR (OLD.state = 'open' AND NEW.state IN ('pending_proof', 'completed') AND NEW.updated_at >= OLD.expires_at)
  ) THEN
    RAISE check_violation USING MESSAGE = 'invalid operation transition';
  END IF;
  IF NEW.updated_at < OLD.updated_at OR (
    OLD.target_credential IS NOT NULL AND NEW.target_credential IS DISTINCT FROM OLD.target_credential
  ) THEN
    RAISE check_violation USING MESSAGE = 'operation update cannot replace committed facts';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER operations_guard_update BEFORE UPDATE ON latchmap_rp.operations
  FOR EACH ROW EXECUTE FUNCTION latchmap_rp.guard_operation_update();

CREATE FUNCTION latchmap_rp.guard_session_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.last_seen_at < OLD.last_seen_at OR (
    OLD.invalidated_at IS NOT NULL AND (
      NEW.invalidated_at IS DISTINCT FROM OLD.invalidated_at
      OR NEW.last_seen_at <> OLD.last_seen_at
      OR NEW.idle_expires_at <> OLD.idle_expires_at
    )
  ) THEN
    RAISE check_violation USING MESSAGE = 'session update cannot restore authority';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sessions_guard_update BEFORE UPDATE ON latchmap_rp.sessions
  FOR EACH ROW EXECUTE FUNCTION latchmap_rp.guard_session_update();

CREATE FUNCTION latchmap_rp.guard_challenge_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (OLD.state = 'issued' AND NEW.state = 'claimed')
    OR (OLD.state = 'issued' AND NEW.state = 'expired' AND NEW.claimed_at IS NULL)
    OR (OLD.state = 'claimed' AND NEW.state IN ('consumed', 'expired') AND NEW.claimed_at = OLD.claimed_at)
  THEN
    RETURN NEW;
  END IF;
  RAISE check_violation USING MESSAGE = 'invalid challenge transition';
END;
$$;

CREATE TRIGGER challenges_guard_update BEFORE UPDATE ON latchmap_rp.challenges
  FOR EACH ROW EXECUTE FUNCTION latchmap_rp.guard_challenge_update();

REVOKE ALL ON FUNCTION latchmap_rp.operation_reason(text), latchmap_rp.operation_transition_allowed(text, text),
  latchmap_rp.guard_operation_update(), latchmap_rp.guard_session_update(),
  latchmap_rp.guard_challenge_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION latchmap_rp.operation_reason(text),
  latchmap_rp.operation_transition_allowed(text, text) TO latchmap_runtime;

REVOKE ALL ON latchmap_rp.operations, latchmap_rp.sessions, latchmap_rp.challenges,
  latchmap_rp.challenge_credentials, latchmap_rp.events FROM PUBLIC;
GRANT SELECT, INSERT ON latchmap_rp.sessions, latchmap_rp.challenge_credentials TO latchmap_runtime;
GRANT SELECT ON latchmap_rp.operations, latchmap_rp.challenges, latchmap_rp.events TO latchmap_runtime;
GRANT INSERT (rp_id, account_id, operation_id, purpose, source_credential, authority_session,
  request_digest, idempotency_key, policy_epoch, created_at, updated_at, expires_at)
  ON latchmap_rp.operations TO latchmap_runtime;
GRANT INSERT (rp_id, account_id, challenge_id, operation_id, session_id, challenge_digest, purpose,
  allowed_algorithms, issued_at, expires_at) ON latchmap_rp.challenges TO latchmap_runtime;
GRANT INSERT (rp_id, account_id, operation_id, policy_epoch, at, previous_state, next_state, reason)
  ON latchmap_rp.events TO latchmap_runtime;
GRANT UPDATE (target_credential, state, updated_at, result_code, version) ON latchmap_rp.operations TO latchmap_runtime;
GRANT UPDATE (last_seen_at, idle_expires_at, invalidated_at) ON latchmap_rp.sessions TO latchmap_runtime;
GRANT UPDATE (state, claimed_at, consumed_at) ON latchmap_rp.challenges TO latchmap_runtime;
