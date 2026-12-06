CREATE SCHEMA latchmap_rp AUTHORIZATION latchmap_admin;
REVOKE ALL ON SCHEMA latchmap_rp FROM PUBLIC;
GRANT USAGE ON SCHEMA latchmap_rp TO latchmap_runtime;

CREATE TABLE latchmap_rp.policy_state (
  rp_id text PRIMARY KEY CHECK (octet_length(rp_id) BETWEEN 1 AND 253),
  epoch integer NOT NULL CHECK (epoch >= 0),
  head_revision text NOT NULL CHECK (octet_length(head_revision) BETWEEN 1 AND 256),
  head_digest bytea NOT NULL CHECK (octet_length(head_digest) = 32),
  restore_state text NOT NULL CHECK (restore_state IN ('verified', 'needs_review'))
);

CREATE TABLE latchmap_rp.policy_history (
  rp_id text NOT NULL REFERENCES latchmap_rp.policy_state (rp_id),
  epoch integer NOT NULL CHECK (epoch >= 0),
  revision text NOT NULL CHECK (octet_length(revision) BETWEEN 1 AND 256),
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  prior_digest bytea CHECK (octet_length(prior_digest) = 32 AND prior_digest <> digest),
  effective_at timestamptz NOT NULL CHECK (isfinite(effective_at)),
  kind text NOT NULL CHECK (kind IN ('ordinary', 'incident')),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  PRIMARY KEY (rp_id, epoch),
  UNIQUE (rp_id, digest),
  UNIQUE (rp_id, epoch, revision, digest),
  FOREIGN KEY (rp_id, prior_digest) REFERENCES latchmap_rp.policy_history (rp_id, digest)
);

CREATE INDEX policy_history_prior_idx ON latchmap_rp.policy_history (rp_id, prior_digest)
  WHERE prior_digest IS NOT NULL;

CREATE FUNCTION latchmap_rp.reject_log_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE check_violation USING MESSAGE = 'log is append-only';
END;
$$;

CREATE TRIGGER policy_history_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON latchmap_rp.policy_history
  FOR EACH STATEMENT EXECUTE FUNCTION latchmap_rp.reject_log_change();

REVOKE ALL ON FUNCTION latchmap_rp.reject_log_change() FROM PUBLIC;

-- The initial state and its history entry must commit together.
ALTER TABLE latchmap_rp.policy_state ADD CONSTRAINT policy_state_head_fk
  FOREIGN KEY (rp_id, epoch, head_revision, head_digest)
  REFERENCES latchmap_rp.policy_history (rp_id, epoch, revision, digest)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE latchmap_rp.accounts (
  rp_id text NOT NULL REFERENCES latchmap_rp.policy_state (rp_id),
  account_id uuid NOT NULL,
  user_handle bytea NOT NULL CHECK (octet_length(user_handle) BETWEEN 1 AND 64),
  assurance text NOT NULL CHECK (assurance IN ('none', 'uv')),
  lifecycle text NOT NULL CHECK (lifecycle IN ('active', 'closed')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL CHECK (isfinite(created_at)),
  PRIMARY KEY (rp_id, account_id),
  UNIQUE (rp_id, user_handle)
);

CREATE TABLE latchmap_rp.credentials (
  rp_id text NOT NULL,
  account_id uuid NOT NULL,
  credential_ref uuid NOT NULL,
  credential_id bytea NOT NULL CHECK (octet_length(credential_id) BETWEEN 1 AND 1023),
  public_key bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 1 AND 65536),
  cose_algorithm integer NOT NULL,
  key_parameters jsonb NOT NULL CHECK (jsonb_typeof(key_parameters) = 'object'),
  signature_counter bigint NOT NULL CHECK (signature_counter BETWEEN 0 AND 4294967295),
  transports text[] CHECK (CASE WHEN cardinality(transports) = 0 THEN true
    WHEN array_ndims(transports) = 1 THEN array_position(transports, NULL) IS NULL
    ELSE transports IS NULL END),
  backup_eligible boolean NOT NULL,
  backup_state boolean NOT NULL,
  lifecycle text NOT NULL CHECK (lifecycle IN ('pending', 'active', 'quarantined', 'retired')),
  created_at timestamptz NOT NULL CHECK (isfinite(created_at)),
  proved_at timestamptz CHECK (isfinite(proved_at) AND proved_at >= created_at),
  retired_at timestamptz CHECK (isfinite(retired_at) AND retired_at >= COALESCE(proved_at, created_at)),
  authority_session uuid,
  enrollment_operation uuid,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (rp_id, account_id, credential_ref),
  UNIQUE (rp_id, credential_id),
  FOREIGN KEY (rp_id, account_id) REFERENCES latchmap_rp.accounts (rp_id, account_id),
  CHECK (NOT backup_state OR backup_eligible),
  CHECK (lifecycle <> 'pending' OR proved_at IS NULL),
  CHECK (lifecycle <> 'active' OR proved_at IS NOT NULL),
  CHECK ((lifecycle = 'retired') = (retired_at IS NOT NULL))
);

CREATE FUNCTION latchmap_rp.guard_credential_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.signature_counter < OLD.signature_counter
    OR (OLD.lifecycle = 'retired' AND NEW.lifecycle <> 'retired')
  THEN
    RAISE check_violation USING MESSAGE = 'credential update cannot restore authority or reduce the counter';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER credentials_guard_update BEFORE UPDATE ON latchmap_rp.credentials
  FOR EACH ROW EXECUTE FUNCTION latchmap_rp.guard_credential_update();

REVOKE ALL ON FUNCTION latchmap_rp.guard_credential_update() FROM PUBLIC;

-- Row locks need UPDATE privilege. Expose the policy lock without granting policy writes.
CREATE FUNCTION latchmap_rp.lock_policy(rp_id text)
RETURNS TABLE (epoch integer, restore_state text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT state.epoch, state.restore_state
  FROM latchmap_rp.policy_state AS state
  WHERE state.rp_id = $1
  FOR SHARE
$$;

REVOKE ALL ON FUNCTION latchmap_rp.lock_policy(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION latchmap_rp.lock_policy(text) TO latchmap_runtime;

REVOKE ALL ON latchmap_rp.policy_state, latchmap_rp.policy_history, latchmap_rp.accounts,
  latchmap_rp.credentials FROM PUBLIC;
GRANT SELECT ON latchmap_rp.policy_state, latchmap_rp.policy_history TO latchmap_runtime;
GRANT SELECT, INSERT ON latchmap_rp.accounts, latchmap_rp.credentials TO latchmap_runtime;
GRANT UPDATE (assurance, lifecycle, version) ON latchmap_rp.accounts TO latchmap_runtime;
GRANT UPDATE (signature_counter, backup_state, lifecycle, proved_at, retired_at, version)
  ON latchmap_rp.credentials TO latchmap_runtime;
