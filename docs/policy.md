# Algorithm policy

Use an approved local install on Linux x64. From a fresh private working directory, run the next command only if the preceding command succeeds:

```sh
latchmap examples --out examples
latchmap validate --input examples/cutoff.json
latchmap assess --example twelve --policy examples/cutoff.json
```

Validation checks the file and its internal history. The [twelve-account assessment](first-assessment.md) shows confirmed direct access dropping from 10 accounts to 6. It does not show four confirmed lockouts or authorize a cutoff.

The [planned policy](../examples/cutoff.json) and [emergency policy](../examples/emergency-policy.json) cover the same synthetic relying party, `demo`. Initially both allow ES256 and RS256 sign-in and offer only RS256 for registration. Registration order does not grant sign-in permission.

The scheduled refusal starts at `2027-02-01T00:00:00Z`. The separate incident starts at `2027-01-31T23:59:59Z` and treats authority used since January 15 as suspect. It freezes enrollment and distrusts ES256. Neither policy deletes credentials.

| Action and evidence | Before refusal | Planned policy at cutoff | Emergency policy at incident |
| --- | --- | --- | --- |
| Register a new RS256 target with a current independent RS256 authorizer | Allow | Allow | Deny: freeze |
| Sign in with an active ES256 credential | Allow | Deny | Deny |
| Prove a saved, independently authorized RS256 target | Allow proof | Allow proof | Allow proof |
| Use ES256 to authorize replacement or a sensitive session | Allow | Deny | Deny |
| Explicitly retire a trusted ES256 row with consent, a proved replacement and confirmed continuity | Allow | Allow | Deny |
| Model a separately approved and verified independent recovery route | Eligible | Eligible | Eligible |

A decision applies at its effective instant, not before. Each row assumes the listed evidence. Permission to prove a credential does not record an assertion. Recovery eligibility does not complete recovery. Neither the model nor validation tests an authenticator.

The [policy schema](../schemas/v1/policy.schema.json) defines the fields. For execution, supply the trusted RP, current policy digest and incident head from outside the file. A previously verified policy does not supply current authority. A resumed decision needs a binding for the same RP, account and subject.

Restrictions use known fields, never executable expressions. Later revisions cannot clear active incident distrust. A different key can lose authority if it depends only on suspect enrollment or a suspect session. Missing lineage or a missing incident start does not establish independence.

Check the authorizer separately from the registration preference. Each preference needs an interval with an eligible authorizer and a later proof and sign-in path in the same cohort. Check that the proposed key still has time for both steps and that known incidents do not taint enrollment authority. Retirement needs a currently usable replacement with proof after storage. Recovery needs independently verified approval, including outside an incident.

An alternate history needs a verified policy and history prefix at its declared fork. Only the model can use it. The model can describe unknown COSE IDs, but local execution is limited to the verifier and key parameters in the [capability observations](capabilities.md).

## Choose a hypothetical cutoff

For a planned assessment, put a dated refusal revision immediately after the revision active at your snapshot. Use a hypothetical UTC `effective` time if you have not chosen a rollout date. Remove only the selected source algorithms from sign-in. Keep other sign-in and recovery rules the same.

The assessment applies that refusal to the snapshot, not to accounts at the future cutoff. It rejects a revision whose other changes would affect the comparison. Isolate the refusal in an analysis policy or use a [supported simulation](file-contracts.md#strategy-simulation) for behavior over time.

[COSE IDs](capabilities.md#registry-labels-and-key-parameters) are not curves. Refusing ES256 (`-7`) while allowing ESP256 (`-9`) still permits P-256. Use the separate incident model to assess distrust of a key family.

[Compare ES256 alone with all four P-256 and Ed25519 IDs](orchard.md) on one synthetic snapshot. The walkthrough explains the January 2028 scenario and how to check your own baseline.

## Assumption worksheet

For each claim, record the RP, cohort or account, operation, time and source. Mark it verified, assumed, unknown or conflicting. Use assumptions only in forecasts.

| Fact | What a forecast can assume | What to verify before relying on it |
| --- | --- | --- |
| Policy | A hypothetical cutoff, target, and incident window. | The approved revision and scope. For an executable decision, verify the current digest and incident head against independent anchors. |
| Observation | A modeled capability in a named environment. | A matching [capability observation](capabilities.md) for the operation, parameters, environment, and time. A virtual or software lane is not a physical observation. |
| Reachability | Which cohorts can reach a usable alternate method. | Access to an accepted method in that scope. Keep missing or conflicting method records unresolved. |
| Enrollment | That a cohort can enroll and prove a target on time. | Current authority and consent, safe coexistence, and a qualifying assertion from the exact saved target. Verify lineage separately during distrust. |
| Recovery | Availability, demand, or capacity for a separate route. | Independent approval, availability, and required assurance. Record a completed recovery separately. |

See the [simulation contract](file-contracts.md#strategy-simulation) for equations and workload assumptions. A digest binds inputs but does not authenticate the witness.

## Recovery and rollback

1. Pause if loss exceeds a gate or a required fact is unknown. Keep the result and evidence cut.
2. Check the exact replacement and current authority. If direct access fails, ask the recovery owner to verify an independent route.
3. For an ordinary cutoff, model a revised date or narrower scope separately. Keep the original gate and result. Use the [same comparison requirements](file-contracts.md#compare-results-and-check-ci-thresholds).
4. For an incident, never restore suspect authority to regain access. Stop if trusted history is missing or conflicts. Refer the decision to the incident and recovery owners.

Ordinary rollback can restore permission for an active, still-trusted credential. It cannot reverse credential retirement. Changing the model does not change account state. For a disposable drill, see `docs/local-lab.md#exercise-emergency-distrust` in the source checkout.
