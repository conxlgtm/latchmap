const users = { id: "uuid", instance_id: "uuid" };
const credentials = {
  id: "uuid",
  user_id: "uuid",
  public_key: "bytea",
  created_at: "timestamp with time zone",
  last_used_at: "timestamp with time zone",
  backup_eligible: "boolean",
  backed_up: "boolean",
};

export const columns = new Map<string, string>([
  ...Object.entries(users).map(([name, type]): [string, string] => [
    `users.${name}`,
    type,
  ]),
  ...Object.entries(credentials).map(([name, type]): [string, string] => [
    `webauthn_credentials.${name}`,
    type,
  ]),
]);

export const inspectSchema = `
  SELECT c.relname AS relation, a.attname AS attribute,
         pg_catalog.format_type(a.atttypid, NULL) AS type,
         c.relkind = 'r' AND NOT EXISTS (
           SELECT 1 FROM pg_catalog.pg_inherits AS i WHERE i.inhparent = c.oid
         ) AS base_table,
         pg_catalog.row_security_active(c.oid) AS rls,
         (r.rolsuper OR r.rolbypassrls) AS privileged,
         pg_catalog.to_char(pg_catalog.statement_timestamp() AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS as_of
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    JOIN pg_catalog.pg_roles AS r ON r.rolname = CURRENT_USER
   WHERE n.nspname = 'auth' AND (c.relname::text || '.' || a.attname::text) = ANY ($1::text[])
     AND a.attnum > 0 AND NOT a.attisdropped`;

export const ownerStats = `
  SELECT count(*)::int AS rows,
         (count(DISTINCT instance_id) + (count(*) > count(instance_id))::int)::int AS instances
    FROM (SELECT instance_id FROM ONLY auth.users LIMIT $1::int) AS bounded`;

export const credentialStats = `
  SELECT count(*)::int AS rows,
         coalesce(max(key_bytes), 0) AS largest,
         coalesce(sum(key_bytes), 0)::text AS total
    FROM (
      SELECT pg_catalog.octet_length(public_key) AS key_bytes
        FROM ONLY auth.webauthn_credentials LIMIT $1::int
    ) AS bounded`;

export const readOwners = `
  WITH visible AS MATERIALIZED (
    SELECT id, instance_id FROM ONLY auth.users LIMIT $1::int
  ), scope AS (
    SELECT (count(DISTINCT instance_id) + (count(*) > count(instance_id))::int)::int AS instances
      FROM visible
  )
  SELECT visible.id, scope.instances FROM visible CROSS JOIN scope`;

export const readCredentials = `
  SELECT id, user_id, backup_eligible, backed_up,
         CASE WHEN within_budget THEN public_key END AS public_key,
         within_budget,
         pg_catalog.to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
         pg_catalog.to_char(last_used_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS used,
         (created_at >= '0001-01-01T00:00:00Z'::timestamptz
           AND created_at <= $1::timestamptz
           AND (last_used_at IS NULL OR last_used_at BETWEEN created_at AND $1::timestamptz)) AS chronology
    FROM (
      SELECT id, user_id, public_key, backup_eligible, backed_up, created_at, last_used_at,
             pg_catalog.octet_length(public_key) <= $3::int
               AND sum(pg_catalog.octet_length(public_key)) OVER () <= $4::bigint AS within_budget
        FROM (
          SELECT id, user_id, public_key, backup_eligible, backed_up, created_at, last_used_at
            FROM ONLY auth.webauthn_credentials LIMIT $2::int
        ) AS visible
    ) AS bounded`;
