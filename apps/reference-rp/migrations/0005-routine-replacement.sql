ALTER TABLE latchmap_rp.operations
  ADD COLUMN target_algorithm integer,
  ADD CONSTRAINT operation_algorithm_scope CHECK (target_algorithm IS NULL OR purpose = 'migration');

GRANT INSERT (target_algorithm) ON latchmap_rp.operations TO latchmap_runtime;
