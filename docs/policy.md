# Algorithm policy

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

These are policy decisions with the stated evidence. A proof decision does not record a successful assertion. Recovery eligibility does not complete recovery. `allow` in a policy model does not authorize a real RP. The source checkout's `packages/policy/test/policy-examples.test.ts` checks the millisecond before each boundary, the boundary itself, and the millisecond after it.

The [policy schema](../schemas/v1/policy.schema.json) defines the file shape. `validate --input PATH` checks structure and internal history. At each executable decision, the caller must supply the trusted RP, current policy digest, and incident head from outside the file. A previously verified policy object does not supply current authority. A resumed decision requires a binding for the same RP, account, and subject. In the source checkout, `fixtures/policy/head-oracles.json` contains test-only anchors.

Policy restrictions use known fields, never executable expressions. Later revisions cannot remove active incident distrust. A different key can also lose authority if it depends only on a suspect enrollment or session. Missing lineage or a missing incident start does not establish independence. The model can describe an unknown COSE ID, but the local execution path is limited to the verifier and key parameters that the [compatibility tests](capabilities.md) actually exercised.

An enrollment preference does not authorize the person who presents the request. Check the authorizer against current policy. Retirement also requires a currently usable replacement with recorded proof after storage. Every recovery route needs independently verified approval, even outside an incident. An alternate history requires the verified policy and history prefix at a declared fork. Only the model can use it.

Each registration preference needs an interval with an eligible authorizer and a later proof and sign-in path in the same cohort. A real offer also checks that the presented key still has enough time to reach those steps.

The proof and sign-in path must also survive any known incident that would taint the enrollment authority. An accepted authorizer today does not guarantee that a credential created under that authority will still qualify later.
