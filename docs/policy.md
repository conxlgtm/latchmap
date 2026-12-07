# Algorithm policy

What changes when a scheduled cutoff becomes an incident? From an approved local install, use a fresh private working directory and copy the version-matched examples:

```sh
latchmap examples --out examples
latchmap validate --input examples/cutoff.json
latchmap assess --example twelve --policy examples/cutoff.json
```

Validation checks the file and its internal history. The assessment shows confirmed direct access dropping from 10 accounts to 6. That does not identify four confirmed lockouts. Follow the [twelve-account example](first-assessment.md) to see why. Neither command approves the cutoff or tests an authenticator.

The [planned policy](../examples/cutoff.json) and [emergency policy](../examples/emergency-policy.json) both cover the synthetic `demo` relying party. Before refusal, both allow ES256 and RS256 sign-in. Only RS256 is offered for new registration. Registration order does not grant authentication permission.

The planned revision stops ES256 authentication at `2027-02-01T00:00:00Z`. The separate incident starts at `2027-01-31T23:59:59Z` and suspects authority used since January 15. It freezes enrollment and distrusts ES256. Neither policy deletes a credential.

| Action and evidence | Before refusal | Planned policy at cutoff | Emergency policy at incident |
| --- | --- | --- | --- |
| Register a new RS256 target with a current independent RS256 authorizer | Allow | Allow | Deny: freeze |
| Sign in with an active ES256 credential | Allow | Deny | Deny |
| Prove a saved, independently authorized RS256 target | Allow proof | Allow proof | Allow proof |
| Use ES256 to authorize replacement or a sensitive session | Allow | Deny | Deny |
| Explicitly retire a trusted ES256 row with consent, a proved replacement and confirmed continuity | Allow | Allow | Deny |
| Model a separately approved and verified independent recovery route | Eligible | Eligible | Eligible |

The table assumes the evidence in each row. A proof decision does not record an assertion. Recovery eligibility does not complete recovery. A modeled allowance does not authorize a real RP. In the source checkout, `packages/policy/test/policy-examples.test.ts` checks the millisecond before each boundary, the boundary itself, and the millisecond after it.

The [policy schema](../schemas/v1/policy.schema.json) defines the file shape. For each executable decision, the caller supplies the trusted RP, current policy digest, and incident head from outside the file. A previously verified policy object does not supply current authority. A resumed decision needs a binding for the same RP, account, and subject. In the source checkout, `fixtures/policy/head-oracles.json` contains test-only anchors.

Policy restrictions use known fields, never executable expressions. Later revisions cannot remove active incident distrust. A different key can also lose authority if it depends only on a suspect enrollment or session. Missing lineage or a missing incident start does not establish independence. The model can describe an unknown COSE ID, but the local execution path is limited to the verifier and key parameters that the [compatibility tests](capabilities.md) actually exercised.

An enrollment preference does not authorize the person who presents the request. Check the authorizer against current policy. Retirement also requires a currently usable replacement with recorded proof after storage. Every recovery route needs independently verified approval, even outside an incident. An alternate history requires the verified policy and history prefix at a declared fork. Only the model can use it.

Each registration preference needs an interval with an eligible authorizer and a later proof and sign-in path in the same cohort. A real offer also checks that the presented key still has enough time to reach those steps.

The proof and sign-in path must also survive any known incident that would taint the enrollment authority. An accepted authorizer today does not guarantee that a credential created under that authority will still qualify later.

## Assumption worksheet

For each row, record the RP, cohort or account, operation, evaluation time, and source. Mark the fact verified, assumed, unknown, or conflicting. Use assumptions only in forecasts. Keep unknowns in the assessment until evidence resolves them.

| Fact | What a forecast can assume | What to verify before relying on it |
| --- | --- | --- |
| Policy | A hypothetical cutoff, target, and incident window. | The approved revision and scope. For an executable decision, verify the current digest and incident head against independent anchors. |
| Observation | A modeled capability in a named environment. | A matching [capability observation](capabilities.md) for the operation, parameters, environment, and time. A virtual or software lane is not a physical observation. |
| Reachability | Which cohorts can reach a usable alternate method. | Access to an accepted method in that scope. Keep missing or conflicting method records unresolved. |
| Enrollment | That a cohort can enroll and prove a target on time. | Current authority and consent, safe coexistence, and a qualifying assertion from the exact saved target. Verify lineage separately during distrust. |
| Recovery | Availability, demand, or capacity for a separate route. | Independent approval, availability, and required assurance. Record a completed recovery separately. |

Use the [account model](account-model.md) for coverage and access states, and the [simulation contract](file-contracts.md#strategy-simulation) for equations and workload assumptions. A digest can bind inputs but does not prove who supplied the evidence.

## Recovery and rollback

1. Pause the decision if loss exceeds a gate or a required fact remains unknown. Keep the result and its evidence cut.
2. Check the exact replacement and current authority. If direct access fails, ask the recovery owner to verify an independent route. Do not treat a recovery record as a successful recovery.
3. For an ordinary cutoff, model a revised date or narrower scope as a separate input. Compare saved results under the [same comparison requirements](file-contracts.md#compare-results-and-check-ci-thresholds). Keep the original gate and result.
4. For emergency distrust, do not restore suspect authority to regain access. Stop on missing or conflicting trusted history. Refer the decision to the incident and recovery owners.

Changing the model does not change an account or reverse credential retirement. For a disposable restore drill only, see `docs/local-lab.md#exercise-emergency-distrust` in the source checkout.
