# Account and credential facts

## What goes in `lastAssertion`?

`demo / 01` registered replacement passkey `t1` on January 25, 2027. No qualifying assertion is recorded:

```json
{
  "credential": "t1",
  "createdAt": "2027-01-25T12:00:00Z",
  "lastAssertion": null
}
```

Set `lastAssertion` to the time of the latest cited, qualifying assertion for that exact saved credential. The assertion follows storage and meets the required assurance.
A registration, a failed attempt, or a source last-use timestamp does not update it. See [assertion evidence rules](file-contracts.md#inventory-rows-and-evidence).

## Does an empty list mean there is no recovery?

For `demo / 00`, complete coverage and an empty list establish no recovery methods. For `demo / 01`, the list inherits partial coverage and cannot establish absence. Ask the source owner for the missing recovery records.

## Read the rest of the snapshot

The [scoped account fixture (source checkout only)](../fixtures/domain/scoped-accounts.json) includes four of five declared accounts. The missing account is not an empty account.
Use February 1, 2027 at 00:00 UTC and a seven-day proof window:

| RP / account | Recorded facts |
| --- | --- |
| `demo / 00` | Complete empty credential and method lists. A policy result still needs a policy. |
| `demo / 01` | `s1`: `STALE_ASSERTION`, `UNKNOWN_CURVE`. `t1`: `PENDING_PROOF`, `MISSING_ASSERTION`, `UNKNOWN_REACHABILITY`. Two sessions cite `s1`, but do not prove sign-in. |
| `demo / 1` | No credentials. An approved recovery method has dated verification. That does not prove completed recovery or sign-in. |
| `other / 01` | A separate `s1` has unknown algorithm, key parameters, reachability and proof. |

LatchMap counts `(rp, account)` pairs, not people or credentials. Aliases are case-sensitive. `01` and `1` differ. A credential has one owner within an RP, but another RP can reuse its alias.

## Check an inventory file

Use `validate` or `normalize` for private JSON, NDJSON/JSONL or CSV inventory bundles, including inventories with multiple RPs.
`assess --inventory` requires exactly one declared RP that matches the policy. Supply a local path, not stdin.
See [formats and permissions](file-contracts.md#command-line-files) and [inventory rows and evidence](file-contracts.md#inventory-rows-and-evidence) for field rules.

## Cutoff assessment

Both views use the same validated RP snapshot and observation time. The refusal view adds only the selected algorithm refusals. See [how to isolate a planned cutoff](policy.md#choose-a-hypothetical-cutoff).
The classifier uses recorded facts. It does not verify signatures or infer assurance flags.
Proof that qualifies at the snapshot can expire by the cutoff. `--reference-time` measures evidence age; it does not test whether a path will qualify at a later date. Use dated evidence for that later assessment.

The aggregate includes accounts without credentials, counts credential rows separately and omits account and path aliases. A one-account explanation can show aliases. Do not give a model's shell read access to a private explanation.
Campaign gains describe the current view. Gains retained under refusal are a separate projection. Compare baseline aliases only in the same namespace. A missing baseline does not prove a target was absent.
See [assessment JSON](file-contracts.md#assessment-json).
