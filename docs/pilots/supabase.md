# Supabase Auth pilot

Which accounts need help if the policy stops accepting ES256? Four accounts have only ES256 passkeys on file: B, C, E, and G. That list includes G, who can still sign in through an independent method. It misses F, whose replacement passkey has no qualifying sign-in proof. Follow up with F.

## Read the example first

Use the Node.js and pnpm versions in the [development instructions](../../README.md#development). Run these commands from the source checkout. This example uses synthetic records. Do not connect to Supabase or supply account data.

```sh
pnpm install --frozen-lockfile
pnpm build:cli
pnpm --silent latchmap assess --example supabase --policy examples/cutoff.json --reference-time 2027-02-01T23:59:59Z --format terminal
```

Both views use the January 31, 2027 snapshot. The reference time sets the clock for evidence age. The example uses ES256 and RS256 to illustrate a policy change, not a post-quantum deployment.

| Access at the snapshot | Current | If ES256 is refused |
| --- | ---: | ---: |
| Verified target passkey | 1 | 1 |
| Other eligible direct method | 5 | 1 |
| Recovery only | 0 | 2 |
| No eligible method | 1 | 2 |
| Not enough evidence | 0 | 1 |

With independent evidence, confirmed direct access drops from six accounts to two. The number of confirmed losses matches the source-only count, but the accounts differ: B, C, E, and F lose direct access. B and F have eligible recovery routes. C alone newly has no eligible method. D already lacked one. E's direct loss is confirmed even though its recovery status is unknown.

Seven of the nine stored passkeys use ES256. The stored rows stay the same in all three cases:

| Evidence | Result |
| --- | --- |
| Original export only | All seven accounts have unknown direct access and recovery in both views. There are no confirmed direct losses. Six accounts with stored ES256 passkeys are possible direct losses. D's complete empty credential list establishes no ES256 exposure, but does not establish access or recovery. |
| Enriched records in the example | Independent evidence confirms the four direct losses and G's continued access. F's stored replacement still lacks qualifying proof. |
| Enriched records plus qualifying proof for F | The refusal view retains direct access for F. Confirmed direct losses drop from four to three without a change to any stored passkey row. |

## Export from an authorized copy

The source-only helper is separate from the installed CLI. Its mapping is for [Supabase Auth v2.198.0](https://github.com/supabase/auth/releases/tag/v2.198.0), commit `387e91f37e00b64b9060352988066bbb685f6e45`. Other versions and hosted projects were not tested.

Use only an approved local copy with a PostgreSQL Unix socket and one known relying party (RP) history. Do not confirm a mixed or unknown RP history. Keep the inventory, alias key, connection profile, and reports private. Use the [organization export guide](../organization-export.md) for rules on preparing and sharing files.

The helper reads `auth.users` and `auth.webauthn_credentials` in one read-only, repeatable-read transaction. It does not use the public Auth API. Use a non-superuser role without `BYPASSRLS` and with authorized visibility of the selected rows. The role needs schema `USAGE` and column `SELECT` on `auth.users` (`id`, `instance_id`) and `auth.webauthn_credentials` (`id`, `user_id`, `public_key`, `created_at`, `last_used_at`, `backup_eligible`, `backed_up`). Do not disable Row Level Security (RLS) or expose Auth tables to the Data API.

The helper declares partial coverage by default. Supply `--expected-accounts` and `--expected-credentials` together only if you have independent exact counts for the same scope. Mismatches fail. Active RLS keeps the export partial. A missing or hidden account roster does not establish population coverage. Use the [partial export worksheet](../organization-export.md#map-a-partial-provider-export) when a provider omits records.

The helper fails without an output file if it exceeds its limits: 16,000 rows per queried table, 4 KiB per key, 8 MiB of public keys, a 16 MiB inventory, or 20 seconds. It does not sample.

## Add independent evidence to a copy

Keep the original export unchanged. Keep the same protected alias key, RP alias, and namespace for related exports. Match aliases within the authorized source environment using the helper's RP- and field-scoped mapping. Reconcile changes to the key, source, or RP locally before matching records. Never put provider IDs or the alias key in the candidate.

The source timestamp `storage.lastUsedAt` is not verified proof for `lastAssertion`. The helper checks timestamp order at PostgreSQL precision, then rounds down to UTC milliseconds. Equal rounded times cannot establish which event came later. The helper maps the signed algorithm from COSE label `3` and distinguishes unreadable keys from unfamiliar numeric IDs.

Keep method identities and roles unchanged. Scope dated evidence to the same RP, account, subject, and environment. Cite qualifying later sign-in proof and reachability before marking a credential usable. Record approval, availability, independence, and verification for each alternative or recovery route. Leave missing facts unknown. The enrichment check does not authenticate the witness.

See [Input and evidence](../file-contracts.md#input-and-evidence) for the field rules. A report does not authorize a policy change.
