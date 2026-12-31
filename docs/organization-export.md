# Prepare a local inventory

Unsure which passkey a sign-in record can identify? [Try Doctor](doctor.md) before you prepare an inventory.

Start with a synthetic snapshot. LatchMap reads local files without contacting a provider or changing accounts. The installed CLI has no provider integration.

## Validate a private copy

Use an approved local install with Node.js 26.14.0, the exact tested runtime. Run these commands in a POSIX shell on Linux x64 or native Apple Silicon macOS, with a [supported local filesystem](file-contracts.md#command-line-files). On macOS, use local APFS with ownership enforced and no ACL grants at private boundaries. Windows is unsupported.

Use Linux x64 for source workspace checks. In a checkout, use the pinned Node.js and pnpm versions. Run `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm build:cli` from the project root. Replace `latchmap` with `pnpm --silent latchmap`.

```sh
umask 077
run=$(mktemp -d) &&
run=$(cd -P "$run" && pwd -P) &&
latchmap examples --out "$run/examples" &&
latchmap validate --input "$run/examples/provider-inventory.json" --format json &&
latchmap normalize --input "$run/examples/provider-inventory.json" --out "$run/inventory.ndjson" &&
latchmap assess --inventory "$run/inventory.ndjson" --policy "$run/examples/cutoff.json" \
  --format json --out "$run/assessment.json"
```

Validation checks the rows and coverage. Normalization writes a canonical copy without adding evidence.
The report has `population.included: 1` and `population.declared: 1`. The only account loses its confirmed direct path under refusal (`loss.certain: 1`). Complete records show no eligible recovery (`retireNow.buckets.N: 1`).
See [assessment fields and denominators](file-contracts.md#assessment-json). The result does not authorize a cutoff.

## When is SQL enough?

Use SQL to count stored passkeys by algorithm. A query can also answer the access question if your records and query account for qualifying alternatives, evidence age, and missing facts.

Testing a policy against logs shows which observed attempts it would reject. Those users may have other ways to sign in, and dormant users may not appear in the logs. Start with the account roster to include them.

If your provider's policy tools answer the rollout question, use them. An offline LatchMap assessment is useful when you need to combine provider records with your application's sign-in and recovery evidence. The [Supabase example](pilots/supabase.md#map-one-successful-sign-in-for-f) shows how to map one sign-in. With only credential rows, report stored exposure and leave unsupported access and recovery facts unknown.

## Declare the snapshot

Get approval before exporting. Keep inputs, full reports, raw provider payloads, alias mappings and keys private.
Check fields and free text for names, emails, provider domains, raw user handles, credential bytes, key material, attestation, device serial numbers, tokens and passwords. Do not include them in a LatchMap input.

Run sensitive work outside the model's shell. That shell must not have read access to private inputs or full reports. Give the model only an approved aggregate, never raw rows or diagnostics.

Record `snapshot.asOf` in UTC, the relying party aliases in `scope`, the source class, the mapping revision and the alias namespace. Set `accountUniverse` to the known roster size for that scope or `null`. Declare coverage for each table:

| Coverage | Use it when |
| --- | --- |
| `complete` | The export covers the whole named set, even if it contains no records. |
| `partial` | The export covers part of the set. Missing rows cannot prove absence. |
| `unknown` | You cannot establish how much of the set the export covers. |

Include accounts with no credentials. Do not derive the roster from credential rows or match people across relying parties.
Declare coverage for each account's credentials, direct alternatives and recovery, or use `"inherit"`.
Use `[]` for no observed entries. Only complete coverage establishes absence. A complete list can still contain unknown facts.

## Map what you can support

Use separate stable aliases for relying parties, accounts, credentials, methods and evidence. Prefer an organization-controlled lookup of random aliases or approved keyed pseudonymization with separate domains for each scope and field.
Do not use an unsalted hash of an enumerable ID. Record namespace rotations. Reconcile aliases locally before matching records across a rotation.

| Table | Record |
| --- | --- |
| Accounts | Scoped alias, assurance profile and path coverage. Keep unknown activity or cohort separate from zero. |
| Credentials | Owner, algorithm, lifecycle and verified facts. Copies do not establish a device count. |
| Methods | Separate approval, availability, independence and verification for each direct or recovery method. An address alone does not verify recovery. |
| Evidence | Claim, subject, source alias, UTC time, scope and outcome. Keep contradictions. |
| Sessions | Optional counts by scope and authority, with dates and exposure where known. Never include tokens. |

See the [inventory schema](../schemas/v1/inventory.schema.json) and [row and evidence rules](file-contracts.md#inventory-rows-and-evidence).

See the [Supabase example mapping](pilots/supabase.md#export-from-an-authorized-copy) for a provider-specific example. The source-only helper reads an approved local PostgreSQL copy for one pinned Supabase Auth version. It maps roster and stored passkey metadata. It does not establish who can sign in or recover.

## Map a partial provider export

Keep the source, scope, snapshot, exclusions and mapping worksheet private. Ask the source owner for missing facts:

| If the export lacks | Record | Ask for |
| --- | --- | --- |
| Scope or snapshot time | Do not assess until you can declare both. | The RP, UTC snapshot time and export exclusions. |
| Account roster | Mark roster coverage partial or unknown. Use `accountUniverse: null` if the total is unknown. | The scoped roster, including dormant accounts and accounts without credentials. |
| Credential ownership or key parameters | Record only mapped rows and known parameters. Use totals-only input if there is no account mapping. | Ownership and approved algorithm metadata, extracted upstream. |
| Sign-in proof or path facts | Keep unsupported facts unknown. Storage and last-use dates do not prove sign-in. | Dated evidence of successful assertions, reachability, assurance and enrollment lineage. |
| Direct alternatives or recovery methods | Leave coverage partial or unknown. An unlisted method is not absent. | The method list with approval, availability, independence and dated verification. |

Add evidence to a copy. Preserve earlier records and match the same RP, account, path and alias namespace. Add each evidence ID to the credential or method it supports, including any relevant contradictory observations. Cite the witness at its recorded time and scope. For a new roster or namespace, obtain a new export or reconcile locally.

For totals only, use the [provider totals schema](../schemas/v1/provider-totals.schema.json). `algorithms` counts credential rows. Keep a reported `0`, omit an unreported algorithm and use `alg: null` for a reported group with an unresolved algorithm. An account total cannot supply missing ownership or access facts.

Report partial-roster counts for included accounts. A known omitted count bounds additional possible losses. Otherwise the scope-wide upper bound is unknown. See [`scopeBounds`](file-contracts.md#assessment-json).

## Try complete and totals-only inputs

Continue in the same shell. Do not join the totals example to the complete snapshot. They describe different synthetic exports.

```sh
latchmap assess --provider-totals "$run/examples/provider-totals.json" --policy "$run/examples/cutoff.json" \
  --format json --out "$run/partial-assessment.json"
latchmap simulate --scenario "$run/examples/provider-inventory-scenario.yaml" \
  --format json --out "$run/complete-simulation.json"
latchmap simulate --scenario "$run/examples/provider-totals-scenario.yaml" \
  --format json --out "$run/partial-simulation.json"
```

The complete simulation moves one account from other direct access to no qualifying path at the cutoff. It assumes no new behavior.
The totals report shows 18 ES256 and 0 RS256 credential rows, with `accountMetrics: null`. Its simulation has `replicates: null`, so it gives no account forecast.

The gate below requires complete coverage and a known account universe. It saves a valid failed gate result and exits `1`. Exit `2` or `3` means the gate evaluation did not complete.

```sh
latchmap validate --input "$run/examples/provider-totals.json" \
  --gate "$run/examples/coverage-gate.json" --format json --out "$run/coverage.json"
```

Request missing account evidence before reporting account impact. Remove private copies when your retention rules allow it.

## What should we record before a cutoff?

Practice with [Orchard](orchard.md) and the [Supabase sample](first-assessment.md#run-the-supabase-demo). Who needs help when two lists of five disagree? Which recovery checks expire before the cutoff? If the export leaves zero to seven possible losses, what evidence would narrow that range?

Keep a private decision record alongside the original reports. Use a fresh copy for each proposal and keep it outside the repository and any agent’s access.

| Question | Record |
| --- | --- |
| What did we check? | Relying party, policy owner, current and proposed rules, effective time, CLI version, archive or build digest, input and gate digests. |
| Who is included? | Snapshot time, included and declared accounts, omissions and unknown scope. Reconcile these with the source roster. |
| What could change the answer? | Confirmed and additional possible losses, unknowns by cause, qualifying replacement sign-ins, alternative methods, recovery eligibility, required proof windows and expiry dates. |
| Can we support the change? | Recovery capacity, unresolved cases, remediation owners and a date to check again. |
| Who decides? | All [four check fields](file-contracts.md#why-can-a-check-pass-with-insufficient-evidence), the original limits, and the identity owner’s separate decision and date. Leave the decision open if evidence is missing. |

## Export CSV tables

Give `validate`, `normalize` or `assess --inventory` the directory path. Validating only `manifest.json` does not check the tables or joins.
With the examples copied above:

```sh
latchmap validate --input "$run/examples/inventory-csv" --format json
latchmap normalize --input "$run/examples/inventory-csv" --out "$run/csv.ndjson"
latchmap assess --inventory "$run/examples/inventory-csv" --policy "$run/examples/cutoff.json" \
  --format json --out "$run/csv-assessment.json"
```

To prepare your own bundle, copy the layout of the [synthetic bundle](../examples/inventory-csv/manifest.json) and follow the [CSV bundle rules](file-contracts.md#csv-inventory-bundles).
Keep `manifest.json` and its named tables in a private directory. Keep the bundle unchanged during a run and write output outside it. Avoid spreadsheets that silently change aliases, dates or numbers.
