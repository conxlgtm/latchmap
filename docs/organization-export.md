# Prepare a local inventory

What can your export tell you about account access? Try one synthetic snapshot before preparing an export from your organization.

**Keep real data private.** Get approval before exporting. Keep raw provider payloads, alias mappings and keys outside LatchMap. Do not include names, emails, provider domains, raw user handles, credential bytes, key material, attestation, device serial numbers, tokens or passwords. Check free text as well as fields. Keep inputs and reports local and private. Share only an approved aggregate, never raw rows or diagnostics.

LatchMap reads local files. It does not contact an identity provider or change accounts.

## Validate a private copy

Use an approved local install with `latchmap` on `PATH`. Run the blocks on a [supported local filesystem](file-contracts.md#command-line-files) in a POSIX shell. For a checkout, use the pinned Node.js and pnpm versions. Run `pnpm install --frozen-lockfile` and `pnpm build` from the project root. Replace each `latchmap` invocation with `pnpm --silent latchmap`.

Continue only after the [local example copy](file-contracts.md#command-line-files) succeeds.

```sh
umask 077
run=$(mktemp -d) &&
latchmap examples --out "$run/examples" &&
latchmap validate --input "$run/examples/provider-inventory.json" --format json &&
latchmap normalize --input "$run/examples/provider-inventory.json" --out "$run/inventory.ndjson" &&
latchmap assess --inventory "$run/inventory.ndjson" --policy "$run/examples/cutoff.json" \
  --format json --out "$run/assessment.json"
```

Validation checks the rows and reports coverage. Normalization writes a canonical copy without adding evidence. In the assessment, `population.included` and `population.declared` are both `1`. The only account has confirmed direct sign-in under the current policy. The hypothetical refusal removes that path (`loss.certain: 1`), and complete records show no eligible recovery (`retireNow.buckets.N: 1`).

Read [assessment fields and denominators](file-contracts.md#assessment-json) before using the counts. The result is a point-in-time model, not approval for a cutoff.

## Declare the snapshot

Record `snapshot.asOf` in UTC and list the relying party aliases in `scope`. Set the source class, mapping revision and alias namespace. Set `accountUniverse` to the known in-scope roster size or `null` if unknown. Declare coverage separately for each table:

| Coverage | Use it when |
| --- | --- |
| `complete` | The export covers the whole named set, even if it contains no records. |
| `partial` | The export covers part of the set. Missing rows cannot prove absence. |
| `unknown` | You cannot establish how much of the set the export covers. |

Include accounts with no credentials. Do not derive the roster from credential rows or match people across relying parties. Declare credential, direct alternative and recovery coverage for each account, or use `"inherit"`. Use `[]` for lists with no observed entries. Only complete coverage makes an empty list a known absence. A complete list can still contain facts with `null` values or an explicit unknown state.

## Map what you can support

Use separate, stable aliases for relying parties, accounts, credentials, methods and evidence. Prefer an organization-controlled lookup of random aliases or approved keyed pseudonymization with separate domains for each scope and field. Do not use an unsalted hash of an enumerable ID. Document namespace rotation. Aliases do not match across a rotation until the organization reconciles them locally.

| Table | Record |
| --- | --- |
| Accounts | Scoped alias, assurance profile and path coverage. Keep unknown activity or cohort separate from zero. |
| Credentials | Owner, algorithm, lifecycle and verified facts. Registration is not a successful assertion. Copies do not establish a device count. |
| Methods | Direct alternative or recovery with separate approval, availability, independence and verification facts. An address alone does not verify a recovery path. |
| Evidence | Specific claim, subject, source alias, UTC time, scope and outcome. Keep independent contradictions. |
| Sessions | Optional counts by scope and authority, with dates and exposure where known. Do not export tokens. |

See the [inventory schema](../schemas/v1/inventory.schema.json) and the [row and evidence rules](file-contracts.md#inventory-rows-and-evidence).

## Map a partial provider export

Keep the source, scope, snapshot, exclusions and mapping worksheet inside your organization. Follow up with the source owner for each gap:

| If the export lacks | Record | Ask for |
| --- | --- | --- |
| Scope or snapshot time | Do not assess until you can declare both. | The RP, UTC snapshot time and export exclusions. |
| Account roster | Mark roster coverage partial or unknown. Use `accountUniverse: null` if the total is unknown. | The scoped roster, including dormant accounts and accounts without credentials. |
| Credential ownership or key parameters | Record only mapped rows and known parameters. Use totals-only input if you have no account mapping. | The account-to-credential mapping and approved algorithm metadata, extracted upstream. |
| Sign-in proof or path facts | Keep unsupported path facts unknown. Storage and last-use dates do not prove sign-in. | Dated evidence for successful assertions, reachability, assurance and enrollment lineage. |
| Direct alternatives or recovery methods | Leave coverage partial or unknown. An unlisted method is not absent. | The method list with approval, availability, independence and dated verification. |

To add evidence, work on a copy and match the same RP, account, path and alias namespace. Preserve prior records. Cite the new witness at its recorded time and scope. For a new roster or alias namespace, obtain a new export or reconcile locally.

For totals only, use the [provider totals schema](../schemas/v1/provider-totals.schema.json). `algorithms` counts credential rows, not people or sign-ins. Preserve an explicitly reported `0`. Omit an unreported algorithm. Use `alg: null` for a reported group whose algorithm is unresolved. Even a known account total cannot supply missing ownership or access evidence.

If you have a partial roster, report counts for the included accounts. An unknown number of omitted accounts leaves the scope-wide upper bound unknown. A known omitted count bounds the additional possible losses. See [`scopeBounds`](file-contracts.md#assessment-json).

## Try complete and totals-only inputs

Continue with the same `run` directory. The totals example is a different synthetic export. Do not join its records to the complete snapshot.

```sh
latchmap assess --provider-totals "$run/examples/provider-totals.json" --policy "$run/examples/cutoff.json" \
  --format json --out "$run/partial-assessment.json"
latchmap simulate --scenario "$run/examples/provider-inventory-scenario.yaml" \
  --format json --out "$run/complete-simulation.json"
latchmap simulate --scenario "$run/examples/provider-totals-scenario.yaml" \
  --format json --out "$run/partial-simulation.json"
```

The complete simulation shows the same one account moving from other direct access to no qualifying path at the cutoff. It assumes no new behavior. The totals report records 18 ES256 and 0 RS256 credential rows. Its `accountMetrics` is `null`. Its simulation also leaves `replicates` null, so there is no account forecast.

To require complete coverage and a known account universe, apply a coverage gate. This example exits `1` and saves a valid failed gate result. Exit `2` or `3` means the run did not complete the gate evaluation.

```sh
latchmap validate --input "$run/examples/provider-totals.json" \
  --gate "$run/examples/coverage-gate.json" --format json --out "$run/coverage.json"
```

Report the totals as recorded and follow up on the missing account evidence before reporting account impact. Remove private copies when your retention rules allow it.

## Export CSV tables

Use the [CSV bundle rules](file-contracts.md#csv-inventory-bundles) to prepare a private directory with `manifest.json` and its named table files. Review the [synthetic bundle](../examples/inventory-csv/manifest.json) before preparing your own. Avoid spreadsheets that can silently change aliases, dates or numbers.

Give `validate`, `normalize` or `assess --inventory` the directory path. Validating just `manifest.json` does not check tables or joins. Keep the bundle unchanged and write output outside it. With the examples copied above:

```sh
latchmap validate --input "$run/examples/inventory-csv" --format json
latchmap normalize --input "$run/examples/inventory-csv" --out "$run/csv.ndjson"
```
