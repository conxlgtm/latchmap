# Prepare a local inventory

Export one approved snapshot. Keep the source system, mapping keys and raw export outside LatchMap. The CLI reads local files and does not contact an identity provider or change an account.

## Declare the snapshot

Record `snapshot.asOf` in UTC. List the relying party aliases in `scope`. Set `accountUniverse` to the known number of accounts in scope, or `null` if the number is unknown. Set the source class, mapping revision and alias namespace. Declare coverage for each table separately.

| Coverage | Use it when |
| --- | --- |
| `complete` | The export covers the named set, including a set with no records. |
| `partial` | The export covers part of the set. The omitted records cannot prove absence. |
| `unknown` | The exporter cannot establish the extent of coverage. |

Include accounts with no credentials. Do not infer the roster from a credential table or join people across relying parties. Give each account separate coverage for credentials, direct alternatives and recovery, or use `"inherit"`. A complete list can contain facts with unknown values. Use `null` or the field's explicit unknown state. Use `[]` for a known empty list only with the corresponding coverage.

## Map what you can support

| Table | Record |
| --- | --- |
| Accounts | Scoped alias, assurance profile and path coverage. Keep unknown activity or cohort separate from zero. |
| Credentials | One row per credential in a relying party. Record owner, algorithm, lifecycle and verified facts. A registration is not a successful assertion. Do not count copies as devices. |
| Methods | Direct alternative or recovery, approval, availability, independence and dated evidence. An address alone is not a verified recovery path. |
| Evidence | A specific claim, subject, source alias, UTC time, scope and outcome. Preserve independently recorded contradictions; the result may remain unknown. Invalid references or impossible chronology fail validation. |
| Sessions | Optional counts by scope and authority, with dates and exposure where known. Do not export tokens. |

Use separate, stable aliases for relying parties, accounts, credentials, methods and evidence. Prefer an organization-controlled lookup of random surrogates or an approved keyed pseudonymization service with separate domains for each scope and field. Do not use an unsalted hash of an enumerable ID. Keep the mapping and keys outside the inventory. Document namespace rotation; it breaks account matching until the organization reconciles the namespaces locally.

Review the finished export for identifiers or secrets in free text as well as in structured fields. Do not include names, emails, provider domains, raw user handles, credential bytes, key material, attestation, device serial numbers, tokens or passwords. Ask the source owner for approved algorithm metadata and dated evidence. Do not bring the underlying secrets or provider payloads into the CLI.

## Validate a private copy

See the [example with zero credentials](../examples/inventory-small.json) and [inventory schema](../schemas/v1/inventory.schema.json). Use owner-only files and an owner-only output directory. In this example, `INPUT`, `OUTPUT` and `POLICY` are approved local paths. `OUTPUT` must not exist and should end in `.ndjson`.

```sh
latchmap validate --input "$INPUT" --format json
latchmap normalize --input "$INPUT" --out "$OUTPUT"
latchmap assess --inventory "$OUTPUT" --policy "$POLICY" --format json
```

Normalization checks every row before it publishes a canonical copy. Neither validation nor normalization supplies missing evidence. An assessment compares one scope at one snapshot. Read its denominator, coverage, uncertainty and policy before drawing conclusions. Store reports privately. Share only an operator-approved aggregate, not raw rows or diagnostics.

See [line formats, limits and safe output](file-contracts.md#command-line-files).

## Export CSV tables

Put `manifest.json` and the named tables in one private directory. Use the [manifest schema](../schemas/v1/inventory-manifest.schema.json), [exact column layout](../schemas/v1/inventory-csv.layout.json), and [sample bundle](../examples/inventory-csv/manifest.json). The column layout lists each table's columns in order and the encoding for each cell. Use every header exactly once in that order. Supply a header-only file for a complete but empty table. Omit a non-complete table only if the manifest does not name a file.

Use owner-only files. The CLI refuses symbolic links and hard links to bundle files. Keep the bundle unchanged until the command finishes.

| Input | Rule |
| --- | --- |
| File bytes | UTF-8, optional leading UTF-8 BOM, commas, LF or CRLF between records. The last record can end without a delimiter. Blank records fail. |
| Quotes | Double-quote a cell that contains a comma, quote, or newline. Double each quote inside a quoted cell. Quoted line breaks remain part of the value. |
| Aliases and enums | Use text with no added whitespace. Preserve case and leading zeroes. `0007` and `7` are different aliases. |
| Dates, integers and booleans | Use the inventory's UTC `Z` dates, base-10 integers, and `true` or `false`. No grouping, plus signs, decimal points or exponents in integer columns. Algorithm IDs are signed 32-bit integers. |
| Lists and structured facts | Use strict JSON in the cell, then apply CSV quoting. Use `[]` for a known empty list. The `key-parameter` encoding takes an integer or the JSON object `{"state":"not-applicable"}`. |
| Blank cells | Where `blank` is `null`, blank means explicit JSON `null`. Where it is `omit`, blank leaves that field absent. Where it is `reject`, give a value. When `omitMarker` is present, use `\N` to omit that field instead of recording null. |
| Evidence subtype | Leave it blank for non-observations. For an observation, use the matching subtype from the evidence schema. |

Do not prepare the file with a spreadsheet that changes identifiers, dates, or numbers. The CLI rejects malformed cells but cannot detect a change from `0007` to the valid alias `7`. It never evaluates formulas or follows instructions in cells. Text such as a formula in a rationale stays inert. Review it before sharing or exporting to a spreadsheet.

Copy the bundled example to an owner-only directory. In a local install, set `EXAMPLE` to `node_modules/@latchmap/cli/dist/examples/inventory-csv`. In a checkout, use `examples/inventory-csv`.

```sh
run=$(mktemp -d)
(umask 077; mkdir "$run/csv"; cp "$EXAMPLE"/* "$run/csv/")
latchmap validate --input "$run/csv" --format json
latchmap normalize --input "$run/csv" --out "$run/inventory.ndjson"
```

Give the commands the directory path, not the manifest path, to validate the table rows and joins. A direct `validate --input PATH/manifest.json` checks only the manifest. `assess --inventory` also accepts the directory. Save output outside the bundle. Never rewrite the source.

CSV record locations use `/tables/<table>/records/<n>`. Record 1 is the header. A quoted record can span several physical lines. Diagnostics name the table and field, not the cell text or source filename.

## Map a partial provider export

Fill out this worksheet inside your organization. Record source, snapshot, scope, exclusions and the fields you could verify. Do not send the worksheet with internal field names or raw values.

| Ask the provider | Map to | If unavailable |
| --- | --- | --- |
| Which RP and snapshot does the export cover? Which accounts and methods did it exclude? | `scope`, `asOf`, `mappingRevision`, coverage declarations | Get scope and time before assessing. Keep exclusions separate from the included accounts. |
| Is there a distinct roster, including dormant accounts and accounts without credentials? | `accounts`, `accountUniverse`, `coverage.accounts` | Report the observed subset. Set `accountUniverse` to `null` if unknown. Do not use credential rows as the denominator. |
| Which stored credentials map to each account? What algorithms and key parameters are known? | `credentials`, `coverage.credentials` | Use a partial list or a `provider-totals` document. Extract only approved parameter metadata upstream with a maintained library. |
| Which exact paths have dated sign-in proof, reachability, assurance and enrollment lineage? | `evidence` and the matching credential rows | Storage and last use are not proof. Keep unresolved path facts unknown. |
| Which direct methods and recovery routes are approved, available and independent under the policy? | `methods` and the matching per-account coverage | Do not treat unlisted methods as absent. Recovery eligibility is not completion. |

Enrich a copy of a mapped snapshot. Match the same RP, account, method or credential, and alias namespace. Preserve original rows and evidence. Cite the new witness at the recorded time and scope. Do not fill a missing roster from an aggregate. A new roster or alias namespace needs a new export or local reconciliation, not enrichment. Only the organization can join aliases across a rotation. Keep lookup tables and keys separate under the source owner's access controls.

For a totals-only export, use the [provider totals schema](../schemas/v1/provider-totals.schema.json). `algorithms` holds reported credential counts, not people or verified sign-ins. Preserve a reported `0`. Leave an unreported algorithm out; use `alg: null` for a reported unresolved group. A declared account total does not supply the missing associations.

## Try complete and totals-only inputs

Use the same cutoff policy with two separate synthetic exports. Do not join their populations. Set `EXAMPLES` to `examples` in a checkout, or `node_modules/@latchmap/cli/dist/examples` in a local npm install. Run in an approved local shell with `latchmap` on `PATH`.

```sh
umask 077
run=$(mktemp -d)
for file in provider-inventory.json provider-totals.json provider-inventory-scenario.yaml \
  provider-totals-scenario.yaml cutoff.json coverage-gate.json retirement-control-capabilities.json
do
  cp "$EXAMPLES/$file" "$run/$file"
done
latchmap assess --inventory "$run/provider-inventory.json" --policy "$run/cutoff.json" \
  --format json --out "$run/complete-assessment.json"
latchmap assess --provider-totals "$run/provider-totals.json" --policy "$run/cutoff.json" \
  --format json --out "$run/partial-assessment.json"
latchmap simulate --scenario "$run/provider-inventory-scenario.yaml" \
  --format json --out "$run/complete-simulation.json"
latchmap simulate --scenario "$run/provider-totals-scenario.yaml" \
  --format json --out "$run/partial-simulation.json"
```

| Input | Assessment | Simulation |
| --- | --- | --- |
| Complete one-account example | 1 confirmed direct sign-in loses that path. Complete records show no eligible recovery. | The account moves from other direct access to no qualifying path at the cutoff. No new behavior is assumed. |
| Managed-provider totals | 18 ES256 and 0 RS256 credential rows. The account population and account impact are unavailable. | The same totals only. No projection is computed. |

To make missing coverage fail a CI job, require both complete coverage and a known roster. The command below exits 1 and saves a valid failed gate result. Exit 2 or 3 is a rejected run, not this result.

```sh
latchmap validate --input "$run/provider-totals.json" \
  --gate "$run/coverage-gate.json" --format json --out "$run/coverage.json"
```

Keep the output private. Ask the provider for the missing scope, roster and path evidence before reporting account impact. A valid report or coverage check does not authorize a cutoff. Remove the private copies when your retention rules allow it.
