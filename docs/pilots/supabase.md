# Supabase Auth pilot

## Read the example first

Use Linux x64, Node 26.14.0, and pnpm 10.34.9. From a clean checkout:

```sh
pnpm install --frozen-lockfile
pnpm build:cli
pnpm --silent latchmap assess --example supabase --policy examples/cutoff.json \
  --reference-time 2027-02-01T23:59:59Z --format terminal
```

The **credential inventory** has 7 synthetic accounts and 9 stored passkeys. Seven source rows belong to 6 accounts. Four accounts have only source rows on file (B, C, E, G). Two have a mix of source and other rows. D has no credentials. These are storage facts, not sign-in results.

| Sign-in impact | Current | Refuse ES256 |
| --- | ---: | ---: |
| Verified target | 1 | 1 |
| Other direct | 5 | 1 |
| Recovery only | 0 | 2 |
| No eligible method | 1 | 2 |
| Not enough evidence | 0 | 1 |

Four accounts lose confirmed direct access: B, C, E, and F. C alone newly has no eligible method; D already lacked one. E loses direct access, but its recovery status is unknown. An approved recovery route is not completed recovery. G can still sign in through an independent method. F's stored target lacks qualifying proof. Counting only source rows on file gives the same total of four, but includes G and misses F.

Without the independent evidence, all seven accounts remain unresolved in both views. Six have stored source credentials and remain possible direct losses under the refusal. The complete empty credential list for D shows no source exposure. Its direct and recovery access are still unknown. Zero confirmed losses do not establish zero losses. If F supplies qualifying proof after registration, confirmed losses fall from four to three without a change in the stored rows. ES256 and RS256 exercise the policy mechanics. This is not a post-quantum deployment.

## Export from an authorized copy

The exporter is separate from the CLI. It needs an authorized local PostgreSQL **Unix socket** and one database with one known RP history. The pinned mapping is [Supabase Auth v2.198.0](https://github.com/supabase/auth/releases/tag/v2.198.0), commit `387e91f37e00b64b9060352988066bbb685f6e45`. It reads `auth.users` and `auth.webauthn_credentials` in one read-only, repeatable-read transaction. It does not use the public Auth API. Other versions and hosted projects were not tested. See the [observations](../progress.md#phase-11a-supabase-auth-pilot).

Use only a copy approved for this purpose. Have the database owner supply a non-superuser role without `BYPASSRLS`. The role needs schema `USAGE`, `SELECT (id, instance_id)` on `auth.users`, and `SELECT (id, user_id, public_key, created_at, last_used_at, backup_eligible, backed_up)` on `auth.webauthn_credentials`. If Row Level Security applies, the role also needs authorized visibility of the selected rows. Do not disable RLS or expose Auth tables to the Data API. A missing or hidden roster is not a complete population. The exporter cannot distinguish RP histories the database did not record. Do not confirm a mixed or unknown history.

```sh
umask 077
pilot=$(mktemp -d)
node -e 'process.stdout.write(require("node:crypto").randomBytes(32))' > "$pilot/alias-key"
```

Put the connection in `$pilot/profile.json`, mode `0600`. Use this shape: `{"socket":"/path/to/private/socket-directory","port":5432,"user":"latchmap_export","database":"approved_copy"}`. Add `password` only if the approved local role requires it. Do not put a password in command arguments. Run without `PG*` connection overrides or a `DATABASE_URL`.

Use `demo` only as an opaque RP alias. Put a separate reviewed policy in `$pilot/policy.json` for that alias. In the copy of `examples/cutoff.json`, set the first revision to start before the observed snapshot and the refusal revision to start after it. Check the organization's acceptable algorithms and assurance rules before using any real policy. The next revision must refuse authentication for a listed source; removing registration alone is not refusal.

```sh
pnpm --silent --filter @latchmap/supabase-export export-inventory \
  --profile "$pilot/profile.json" --alias-key "$pilot/alias-key" \
  --rp demo --confirm-single-rp --out "$pilot/export.json"
pnpm --silent latchmap assess --inventory "$pilot/export.json" \
  --policy "$pilot/policy.json" --out "$pilot/aggregate.json"
```

The second command reads files only. It writes one private aggregate, without account or path aliases. Use `--reference-time UTC` to display age at a chosen instant without changing either view. Do not share the inventory, key, profile, or report. The report is not permission to change a policy.

The exporter omits no rows on purpose. It declares partial coverage by default. Supply both `--expected-accounts` and `--expected-credentials` only when you have independent exact counts for this scope. Mismatches fail. An export subject to active RLS remains partial. The helper fails without an output file if it exceeds its budgets: 16,000 rows per queried table, 4 KiB per key, 8 MiB of public keys, a 16 MiB inventory, or 20 seconds. It does not sample.

Use this independent count on the same unchanged authorized copy:

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH per_account AS (
  SELECT u.id, count(c.id) AS registrations
  FROM auth.users AS u
  LEFT JOIN auth.webauthn_credentials AS c ON c.user_id = u.id
  GROUP BY u.id
)
SELECT count(*) AS accounts, coalesce(sum(registrations), 0) AS credential_rows,
       count(*) FILTER (WHERE registrations = 0) AS empty_lists
FROM per_account;
COMMIT;
```

To compare stored algorithm groups, group your sanitized rows by account alias and tally known source IDs, known non-source IDs, and unresolved IDs. Report this as an observed inventory tally, not as the number of people who will lose access.

## Add independent evidence to a copy

Keep `export.json` unchanged. Keep the same protected alias key, RP alias, and namespace for a related export. Within your authorized source environment, match aliases by applying the source helper's [RP- and field-scoped mapping](../../apps/supabase-export/src/snapshot.ts) to the same internal IDs. Do not put internal IDs or the key in the candidate. A different key, source, or RP needs local reconciliation before any matching.

The database records creation and nullable last use. The helper checks their order at PostgreSQL precision, then rounds down to UTC milliseconds. `storage.lastUsedAt` is not `lastAssertion`. If two events fall in the same millisecond, do not claim a later assertion from their rounded times. The helper reads the signed algorithm at COSE label `3`, not an authenticator name or key size. It keeps unreadable keys and unfamiliar numeric IDs distinct. A stored row, backup flag, enrollment, or active session does not establish usable access.

For a worked synthetic copy, use the same stored rows in both files:

```sh
node --input-type=module - "$pilot" <<'JS'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { supabaseExample } from './examples/supabase-example.ts';
for (const mode of ['export-only', 'enriched']) {
  writeFileSync(join(process.argv[2], `demo-${mode}.json`),
    JSON.stringify(supabaseExample(mode)), { flag: 'wx', mode: 0o600 });
}
JS
node tools/enrich-inventory.ts "$pilot/demo-export-only.json" \
  "$pilot/demo-enriched.json" "$pilot/demo-validated.json"
pnpm --silent latchmap assess --inventory "$pilot/demo-validated.json" \
  --policy examples/cutoff.json --out "$pilot/demo-aggregate.json"
```

For your own candidate, add dated evidence scoped to the same RP, account, subject, and environment. Keep existing method identities and roles. A credential claim must name a known credential and match its recorded key and environment, even before a row cites it. A method claim must name a known method on the account. Cite qualifying later proof and reachability before declaring a credential usable. Record approval, availability, independence, and verification for each alternative or recovery route. Leave missing facts unknown. The enrichment check does not authenticate your witness.

If the provider has no mapped account roster, use the [partial export worksheet](../organization-export.md#map-a-partial-provider-export). Aggregate credential totals cannot recover the missing associations.

Use retained private files only for this assessment. When finished, remove the scratch directory and stop the disposable database. Deletion is not secure erasure. Keep backups and sharing under your organization's controls.

## Private trial invitation draft

> We're testing LatchMap, a local tool that estimates how a passkey policy change would affect account access. Could you try the short Supabase example and compare it with how you'd answer that question today? If useful, you can run it privately against an authorized test copy. We'd like to know what you learned, what was missing, and whether you'd use it again. Keep records and credentials on your own systems.

No invitations sent. Target: two independent engineering teams with responsibility for sign-in policy. Track direct use separately from review. Keep identities and operational details out of this record.

| Field | Record only with consent |
| --- | --- |
| Current workflow | Last comparable decision, tools, and approximate effort. |
| Setup and use | Time to first useful result, missing permissions or fields, and help required. |
| Correctness | Independent spot check, surprising outcomes, and discrepancies. |
| Benefit | Decision changed, risk found, evidence requested, or time saved. |
| Repeat use | Specific next use or why they would stay with their current process. |

Trial state: **pending**. No use, review, or commitment from an external team is recorded. Recommend owner-led trials; do not treat engineering completion as evidence of demand.
