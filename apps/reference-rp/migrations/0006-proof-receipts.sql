ALTER TABLE latchmap_rp.credentials
  ADD COLUMN proof_receipt uuid,
  ADD CONSTRAINT credential_proof_receipt_scope FOREIGN KEY (rp_id, account_id, proof_receipt)
    REFERENCES latchmap_rp.challenges (rp_id, account_id, challenge_id),
  ADD CONSTRAINT credential_proof_receipt_recorded CHECK (proof_receipt IS NULL OR proved_at IS NOT NULL);

GRANT UPDATE (proof_receipt) ON latchmap_rp.credentials TO latchmap_runtime;
