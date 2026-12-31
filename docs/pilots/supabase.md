# Supabase Auth exports

Four of the seven accounts have only ES256 passkeys on file: B, C, E and G. G can still sign in through an independent method. F has an RS256 replacement on file but no qualifying assertion with it. Follow up with F.

## Read the example first

[Select an approved launcher](../../skills/latchmap/SKILL.md#find-or-install-the-cli) and run the [Supabase demo](../../skills/latchmap/SKILL.md#run-the-supabase-demo) in the same shell. Use the bundled sample. Do not connect to Supabase or supply account data.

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

To compare the packaged inventories, add this loop before the closing `)` in the demo. It uses only the copied synthetic files.

```sh
for stage in export-only enriched verified-f; do
  printf '\n%s\n' "$stage"
  run_latchmap assess --inventory "$scratch/examples/supabase-$stage.json" \
    --policy "$scratch/examples/cutoff.json" --reference-time 2027-02-01T23:59:59Z \
    --format terminal
done
```

The export shows which algorithms are on file. The enriched files add synthetic records of witnessed sign-ins and evidence for independent sign-in and recovery methods.

| Evidence | Result |
| --- | --- |
| Original export only | Direct access and recovery are unknown for all seven accounts in both views. There are no confirmed direct losses and seven possible losses. D has no passkey on file, but an unrecorded direct method may depend on ES256. |
| Enriched records (the bundled demo) | Confirmed direct access drops from six to two. Independent evidence confirms four direct losses and G's continued access. F still lacks qualifying proof. |
| Enriched records plus qualifying proof for F | F keeps direct access. The refusal view has three confirmed direct losses: B, C and E. No stored row changes. |

## Map one successful sign-in for F

The verified example adds four claims to the existing RS256 replacement, `F-target`. Its storage and enrollment evidence stays in place.

| Claim | Evidence reference | What to look for in your records |
| --- | --- | --- |
| `assert` | `F-target-assert` | A successful assertion that the RP verified for this account and credential. |
| `user-verification` | `F-target-user-verification` | The user verification result for that same assertion. |
| `phishing-resistance` | `F-target-phishing-resistance` | Evidence that the same verified ceremony met the applicable phishing-resistance requirement. |
| `reachable-credential` | `F-target-reachable-credential` | A dated observation that the same credential was reachable in the assessed environment. |

All four synthetic rows name account `F` and subject `F-target`, with RP `demo`, environment `supabase-demo`, and algorithm `-257`. Their recorded time is `2027-01-31T23:58:00.000Z`. The assertion and its two assurance claims share one verification record digest. The reachability row has no digest. A digest alone does not prove a sign-in.

The generator appends the four IDs to the replacement's `evidence` list. It sets `lastAssertion` to the assertion time, changes `state` from `pendingProof` to `active`, and sets `usable` from `unknown` to `yes`. Scope and cite what your source supports. Several claims can come from one event. A last-used timestamp alone supports none of these four claims.
If you lack assertion or assurance evidence, the sign-in does not establish a qualifying replacement. If reachability is unsupported, leave `usable` unknown. Keep the source records private.

With the enriched records, F's ES256 passkey is its only confirmed direct method. With qualifying proof, F can still sign in through RS256 in the refusal view. The confirmed losses fall from four to three with no change to the stored passkeys. Saved comparisons show the totals side by side because the inventory differs. The reports cannot establish whether the same accounts are present.

To inspect the known synthetic alias `F`, run this inside the same demo subshell before its closing `)`. The trace goes to a new file outside the copied examples.

```sh
run_latchmap assess --inventory "$scratch/examples/supabase-verified-f.json" \
  --policy "$scratch/examples/cutoff.json" --explain-account F --rp demo \
  --format json --out "$scratch/f-trace.json"
```

For real data, inspect only an alias you already know and have permission to use. Keep the trace and the alias-to-user mapping private. Aggregate reports omit aliases and cannot tell you whom to contact.

## Export from an authorized copy

The source-only helper is not part of the installed CLI. Its mapping is pinned to [Supabase Auth v2.198.0](https://github.com/supabase/auth/releases/tag/v2.198.0), commit `387e91f37e00b64b9060352988066bbb685f6e45`. Other versions and hosted projects were not tested.

**Planning the [Orchard cutoff](../orchard.md)?** The helper reads key type and curve for ES256 and ESP256. For EdDSA (`-8`), Ed25519 (`-19`) and ES384 (`-35`), it retains the numeric ID as `unrecognized-algorithm` and leaves key type and curve unknown. This export alone cannot establish Orchard’s coverage. Reconcile those keys with an independent source before relying on the result. Do not guess the curve or edit the stored fields during enrichment.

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

Keep each method's identity and role. Scope dated evidence to the same RP, account, subject and environment. Follow the [worked mapping](#map-one-successful-sign-in-for-f) for a replacement. Record approval, availability, independence and verification for each alternative or recovery method. Leave missing facts unknown.
The enrichment check does not authenticate the witness. See [input and evidence](../file-contracts.md#input-and-evidence) for field rules. A report does not authorize a policy change.
