# Algorithm policy

The [planned policy](../examples/cutoff.json) and [emergency policy](../examples/emergency-policy.json) both cover the synthetic `demo` relying party. Before refusal, both allow ES256 and RS256 sign-in. Only RS256 is offered for new registration. Registration order does not grant authentication permission.

The planned revision stops ES256 authentication at `2027-02-01T00:00:00Z`. The separate incident starts at `2027-01-31T23:59:59Z` and suspects authority used since January 15. It freezes enrollment and distrusts ES256. Neither policy deletes a credential.

| Action and evidence | Before refusal | Planned policy at cutoff | Emergency policy at incident |
| --- | --- | --- | --- |
| Register the tested RS256 target with fresh authority | Allow | Allow | Deny: freeze |
| Sign in with an active ES256 credential | Allow | Deny | Deny |
| Prove a saved, independently authorized RS256 target | Allow proof | Allow proof | Allow proof |
| Use ES256 to authorize replacement or a sensitive session | Allow | Deny | Deny |
| Explicitly retire a trusted ES256 row with consent, a proved replacement and confirmed continuity | Allow | Allow | Deny |
| Model a separately approved and verified independent recovery route | Eligible | Eligible | Eligible |

These are policy decisions with the stated evidence. A proof decision does not record a successful assertion. Recovery eligibility does not complete recovery. `allow` in a policy model does not authorize a real RP. The [executable oracle](../packages/policy/test/policy-examples.test.ts) checks the millisecond before each boundary, the boundary itself, and the millisecond after it.

`validate --input examples/cutoff.json` checks policy structure and internal history. For execution, a caller must supply a trusted RP, current policy digest and incident head from outside the policy file. A restored database or copied self-declared hash cannot supply this trust. The [test-only anchors](../fixtures/policy/head-oracles.json) illustrate the comparison. They have no authority outside these fixtures.

Policy restrictions use known fields, never executable expressions. Later revisions cannot remove active incident distrust. A different key can also lose authority if it depends only on a suspect enrollment or session. Missing lineage or a missing incident start does not establish independence. The model can describe an unknown COSE ID, but the local execution path is limited to the verifier and key parameters that the [compatibility tests](capabilities.md) actually exercised.
