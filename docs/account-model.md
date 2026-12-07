# Account and credential facts

## What goes in `lastAssertion`?

Account `demo / 01` registered replacement passkey `t1` on January 25, 2027. The export shows no successful sign-in with it:

```json
{
  "credential": "t1",
  "createdAt": "2027-01-25T12:00:00Z",
  "lastAssertion": null
}
```

If you record a successful sign-in with `t1`, cite the evidence and update `lastAssertion`. A failed attempt leaves it unchanged.

## Does an empty list mean there is no recovery?

For `demo / 00`, the recovery list is complete and empty. There are no recovery methods on file. For `demo / 01`, the empty list may be missing methods. Check with the source owner before ruling out recovery.

## Read the rest of the snapshot

The [scoped account fixture (source checkout only)](../fixtures/domain/scoped-accounts.json) shows four observed accounts in a declared scope of five. The fifth account is missing, not empty. These facts use February 1, 2027 at 00:00 UTC and a seven-day proof window:

| RP / account | Recorded facts | What the facts do not show |
| --- | --- | --- |
| `demo / 00` | Complete credential and method lists with no rows. | The snapshot alone gives no policy result. |
| `demo / 01` | `s1` has an old assertion and an unknown curve. `t1` still needs proof. Two sessions cite `s1`. | Sessions do not prove access. Reasons include `STALE_ASSERTION`, `UNKNOWN_CURVE`, `PENDING_PROOF`, `MISSING_ASSERTION` and `UNKNOWN_REACHABILITY`. |
| `demo / 1` | No credentials. An approved recovery method has a dated verification. | Approval is not completed recovery or a sign-in. |
| `other / 01` | This RP has its own `s1`. | Algorithm, key parameters, reachability and proof are unknown. |

LatchMap counts `(rp, account)` pairs, not people or credentials. Aliases are case-sensitive. `01` and `1` differ. A credential has one owner within an RP, but another RP can reuse its alias.

## Check an inventory file

Use `validate` to check owner-only JSON or NDJSON/JSONL files, or a private CSV bundle directory. `normalize` accepts the same formats. Both can read more than one RP, as in this fixture. `assess --inventory` accepts those formats but requires exactly one declared RP that matches the policy.

Supply a local path. Incremental CSV and NDJSON reads do not accept piped stdin. See [formats, byte limits and permissions](file-contracts.md#command-line-files) and [row validation and troubleshooting](file-contracts.md#inventory-rows-and-evidence).

The [inventory schema](../schemas/v1/inventory.schema.json) gives the field shapes. For `"inherit"`, freshness, conflicts, and the witness for each claim, see [inventory rows and evidence](file-contracts.md#inventory-rows-and-evidence).

## Cutoff assessment

The classifier uses the same validated RP snapshot and observation time for both views. It applies the current policy first. The planned view also refuses the selected algorithms. The next policy revision can identify those algorithms, but the classifier does not move the clock or apply that revision's other rules.

The classifier uses recorded facts. It does not verify a signature or infer flags from a credential row. See [what qualifies as assertion evidence](file-contracts.md#inventory-rows-and-evidence).

The aggregate counts accounts without credentials and reports credential rows separately. It omits account and path aliases. A separate bounded explanation can show them for one account.

In a source checkout, see `docs/phase-1-review.md` for the hand-checked twelve-account results. Its campaign baseline uses the same alias namespace as the cutoff snapshot. A missing baseline does not show that a target was absent. Campaign gains describe the current view. Gains retained under refusal are a separate projection.
