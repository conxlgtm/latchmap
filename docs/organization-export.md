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
