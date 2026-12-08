# Supabase Auth pilot

Four of the seven accounts have only ES256 passkeys on file: B, C, E and G. G can still sign in through an independent method. F has an RS256 replacement on file but no qualifying assertion with it. Follow up with F.

## Read the example first

Use the pinned Node.js and pnpm versions from the [development instructions](../../README.md#development). Run this synthetic example from the checkout on Linux x64. Do not connect to Supabase or supply account data.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:cli
pnpm --silent latchmap assess --example supabase --policy examples/cutoff.json \
  --reference-time 2027-02-01T23:59:59Z --format json
```

The report covers seven of seven accounts. `loss.certain` is `4`, and `loss.possible` is `0`. Use `--format terminal` for a short text summary.

Both views use the January 31, 2027 snapshot. The reference time measures evidence age. ES256 and RS256 illustrate a policy change, not a post-quantum deployment.

| Access at the snapshot | Current | If ES256 is refused |
| --- | ---: | ---: |
| Verified target passkey | 1 | 1 |
| Other eligible direct method | 5 | 1 |
| Recovery only | 0 | 2 |
| No eligible method | 1 | 2 |
| Not enough evidence | 0 | 1 |

B, C, E and F lose confirmed direct access. B and F have eligible recovery. C alone newly has no eligible method. D already had none. For E, direct loss is confirmed and recovery is unknown.

All three variants use the same seven accounts and nine stored passkeys. Seven passkeys use ES256.

| Evidence | Result |
| --- | --- |
| Original export only | Direct access and recovery are unknown for all seven accounts in both views. No confirmed direct losses. Six accounts with stored ES256 are possible losses. D's complete empty credential list rules out ES256 exposure, not access or recovery. |
| Enriched records (the command above) | Confirmed direct access drops from six to two. Independent evidence confirms four direct losses and G's continued access. F still lacks qualifying proof. |
| Enriched records plus qualifying proof for F | F keeps direct access. The refusal view has three confirmed direct losses: B, C and E. No stored row changes. |

## Export from an authorized copy

The source-only helper is not part of the installed CLI. Its mapping is pinned to [Supabase Auth v2.198.0](https://github.com/supabase/auth/releases/tag/v2.198.0), commit `387e91f37e00b64b9060352988066bbb685f6e45`. Other versions and hosted projects were not tested.

Use an approved local copy with a PostgreSQL Unix socket and one known relying party (RP) history. The helper cannot detect an unrecorded RP change. Do not confirm mixed or unknown history.
Do not give a model's shell read access to the inventory, alias key, connection profile or full reports. Share only an approved aggregate. See the [organization export guide](../organization-export.md#declare-the-snapshot).

The helper reads two tables in one read-only, repeatable-read transaction. It does not use the public Auth API. Use a non-superuser role without `BYPASSRLS` and with authorized visibility, schema `USAGE` and `SELECT` on these columns:

| Table | Columns |
| --- | --- |
| `auth.users` | `id`, `instance_id` |
| `auth.webauthn_credentials` | `id`, `user_id`, `public_key`, `created_at`, `last_used_at`, `backup_eligible`, `backed_up` |

Do not disable Row Level Security (RLS) or expose Auth tables to the Data API. Coverage stays partial unless independent exact counts for the same scope support both `--expected-accounts` and `--expected-credentials` and neither table has active RLS. Mismatches fail. A missing or hidden roster cannot establish population coverage. See the [partial export worksheet](../organization-export.md#map-a-partial-provider-export).

The helper writes no output if it exceeds 16,000 rows per table, 4 KiB per key, 8 MiB of public keys, a 16 MiB inventory, or 20 seconds. It does not sample.

## Add independent evidence to a copy

Keep the export unchanged. In the authorized source environment, match aliases using the helper's RP- and field-scoped mapping. Keep the protected key, RP alias and namespace stable across related exports. Reconcile changes to the key, source or RP locally before matching. Never add provider IDs or the alias key to the candidate.

`storage.lastUsedAt` does not qualify as `lastAssertion`. The helper checks timestamp order at PostgreSQL precision before rounding down to UTC milliseconds. Equal rounded times cannot establish event order.
It reads the signed algorithm value from COSE label `3` and distinguishes unreadable keys from unfamiliar numeric IDs.

Keep each method's identity and role. Scope dated evidence to the same RP, account, subject and environment. Cite qualifying sign-in after storage and separate reachability evidence before marking the credential usable. Record approval, availability, independence and verification for each alternative or recovery method. Leave missing facts unknown.
The enrichment check does not authenticate the witness. See [input and evidence](../file-contracts.md#input-and-evidence) for field rules. A report does not authorize a policy change.
