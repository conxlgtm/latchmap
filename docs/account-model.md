# Account and credential facts

LatchMap counts accounts by `(rp, account)`, not by person or credential. Aliases are case-sensitive. `01` and `1` are different accounts. A credential has exactly one owner within an RP. A second RP can use the same credential alias.

The synthetic snapshot at `fixtures/domain/scoped-accounts.json` in the source checkout has four observed accounts against a declared universe of five. The unobserved account is a coverage gap, not an empty account. These are the expected facts at 2027-02-01 00:00 UTC with a seven-day proof window:

| RP / account | Recorded facts | What remains unknown |
| --- | --- | --- |
| `demo / 00` | No credentials or methods; complete lists. | No current sign-in policy has been applied. |
| `demo / 01` | `s1` has an old assertion and an unknown curve. The saved `t1` has registration evidence but no assertion. Two sessions cite `s1`. | `STALE_ASSERTION`, `UNKNOWN_CURVE`, `PENDING_PROOF`, `MISSING_ASSERTION`, `UNKNOWN_REACHABILITY`. Sessions do not prove access. |
| `demo / 1` | No credentials. An approved recovery method has a dated verification. | Approval is not completed recovery or a sign-in. |
| `other / 01` | One `s1`, distinct from `demo / 01`'s `s1`. | Algorithm, key parameters, reachability, and proof are unknown. |

Account coverage is explicit or inherits the snapshot declarations. Inheritance uses the credentials table for credentials and the methods table for both alternatives and recovery. A partial empty list cannot establish absence. `lastAssertion` records proof, not creation. A claim becomes stale at the end of its configured freshness window. The model retains stale and conflicting evidence; it does not make a policy decision.

A claim of persistence requires a `persist-credential` witness; a claim of reachability requires `reachable-credential`. A method's approval, verification, independence and availability are four separate claims. A storage-only observation can support persistence, not independent enrollment authority. `lastAssertion` and `lastVerified` must agree with their latest cited, qualifying success. A negative observation is not a newer success. With complete account coverage and a declared universe, the observed account count must match it exactly.

The [inventory schema](../schemas/v1/inventory.schema.json) describes the rows. The reader checks ownership, evidence references, chronology, backup flags, and enrollment lineage. Validation errors name a field and row index, never an account alias. The assessor accepts one owner-only, size-limited JSON inventory for one RP. It does not accept streams or provider dumps. No raw key, token, or user handle belongs in these rows.

Generated account rows retain the activity state, device profile alias, and environment even when there are no paths. A device profile is a synthetic label, not a device identifier. A known synthetic `lastActivity` cannot precede a recorded successful assertion. An unknown time stays `null`.

`storage.lastUsedAt` records a source-side timestamp, not verified proof. `storage.algorithm` distinguishes a mapped ID, an unfamiliar numeric ID, and unreadable metadata. An unreadable key uses `alg: null`. A valid unfamiliar ID stays numeric without claiming support. The source checkout describes evidence mapping in `docs/pilots/supabase.md`.

## Cutoff assessment

The classifier uses the same validated RP snapshot and observation time for both views. It applies the current policy first. The planned view also refuses the selected algorithms. The next policy revision can identify those algorithms, but the classifier does not move the clock or apply that revision's other rules.

An assertion must follow evidence of persistence. `user-verification` and `phishing-resistance` claims must identify the same verification record by RP, account, subject, scope, source, instant, and artifact digest. In [WebAuthn's assertion verification procedure](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion), the RP checks the signature and applicable flags. The classifier uses the recorded facts. It does not verify a signature or infer flags from a credential row.

An approved recovery path is not a completed recovery. The assessment counts distinct RP accounts, including accounts without credentials. It reports credential rows separately. It does not copy account or path aliases into the aggregate. A separate bounded explanation can show them for one account.

The twelve-account walkthrough in the source checkout's `docs/phase-1-review.md` is the hand-labeled oracle. Its campaign baseline uses the same alias namespace as the cutoff snapshot. A missing baseline does not imply that a target was absent. Campaign gains describe the current view. Gains retained under refusal are a separate projection.
