# Capability evidence

An allowlisted ES256 assertion worked with one virtual Chrome authenticator. That supports a request in the tested scope, not one for physical hardware or another browser build.

## Local observation: `compat-20261206`

Run `compat-20261206` used Linux 7.3.5 x64, SimpleWebAuthn server 14.1.0 and Node 26.14.0. `pnpm test:browser` recorded it at commit `ea572c0b81f6bdb3599bc6a781a62eb90f060ed7` on December 6, 2026, 01:43:30.032 to 01:43:31.536 UTC.

The registry has four positive operations per measured lane: `create`, `verify-registration`, `assert` and `verify-assertion`. Both lanes required user verification. Assertions used an allowlist and the entries use the recording cutoff.

| Lane | Key tested | Scope |
| --- | --- | --- |
| Chrome for Testing 156.0.8078.4, Playwright 1.64.1, DevTools virtual CTAP2, internal transport | ES256, EC2 P-256 | No RS256 browser test, other curve, hardware or multi-device observation. |
| NID 0.2.18, in-process software authenticator | RS256, RSA 2048 bits, exponent 65537 | No browser, other RSA parameters or hardware observation. |
| Server runtime | ML-DSA-44 capability reported | No ceremony or signature verification. No positive operation in the registry. |

Neither measured lane tested assertion without an allowlist, coexistence or sync. The backup setting is a request requirement, not a report of credential backup flags.

### Registry labels and key parameters

[IANA](https://www.iana.org/assignments/cose/algorithms.csv) names ES256 (`-7`) and ML-DSA-44 (`-48`). [RFC 9864](https://www.rfc-editor.org/rfc/rfc9864#section-2.1) distinguishes ESP256 (`-9`) from ES256. [RFC 8812](https://www.rfc-editor.org/rfc/rfc8812) identifies RS256 (`-257`). A registry label, including a deprecation label, does not set local policy.

Generic COSE capability records use the registry's key rules. RS256 needs RSA with at least 2048 bits. ESP256 needs EC2 P-256. Generic ES256 specifies EC2 without fixing the curve. ML-DSA-44 uses [AKP](https://www.rfc-editor.org/rfc/rfc9964#section-3) with parameter set `ML-DSA-44`. Unknown algorithm IDs can carry scoped evidence.

The offline access assessment applies [WebAuthn Level 3 §5.8.5](https://www.w3.org/TR/webauthn-3/#typedefdef-cosealgorithmidentifier) to the stored key metadata. ES256 needs P-256, ES384 needs P-384, ES512 needs P-521, and EdDSA needs Ed25519. Contradictory metadata leaves eligibility unknown (`CONTRADICTORY_WEBAUTHN_KEY`). It does not change the input or prove an assertion failed. The assessment does not inspect encoded points or verify signatures.

ES256 (`-7`) and ESP256 (`-9`) are distinct [WebAuthn algorithm IDs](https://www.w3.org/TR/webauthn-3/#dom-publickeycredentialcreationoptions-pubkeycredparams). Both use P-256. Retiring ES256 while keeping ESP256 leaves P-256 exposure in place. Use a key-family incident to assess curve distrust separately.

The [capability](../schemas/v1/capabilities.schema.json) and [registry](../schemas/v1/registry.schema.json) schemas define the records. The initial registry is `data/registry/initial.json` in the checkout or `dist/registry.json` in the CLI package. `latchmap validate --input PATH` checks the file, not a device.

## Local replacement observation

`pnpm test:lab:replacement-ui` used Linux 7.3.5 x64, Chromium 158.0.8127.36, Playwright 1.64.1, Node 26.14.0, SimpleWebAuthn server 14.1.0 and PostgreSQL 17.12.
The browser lane required discoverability and user verification. DevTools supplied two virtual CTAP2 authenticators with separately controlled presence. Registration used attestation `none`.

| Lane | Result | Scope limit |
| --- | --- | --- |
| Chromium virtual: internal ES256 (`-7`, EC2 P-256) to USB RS256 (`-257`, RSA 2048, exponent 65537) | Stored both algorithms. The target needed a separate signed test. After explicit retirement and an HTTP and database restart, source sign-in returned `403` and target sign-in returned `200`. | Only the selected source was retired. ES256 sign-in was not disabled. |
| Ordinary lab policy | Registration options refused ES256 with `403` and saved no replacement. The only target offer was RS256. | A policy refusal does not test device support. |
| Chromium virtual: ES256 to ES256 | Refused the old key and accepted the new key after restart. | Rotation, not algorithm migration. |
| NID 0.2.18 software protocol | A separate signed test exercised ES256 to RS256 for the same RP. | No browser or hardware evidence. |
| Physical devices, provider sync, other browser or OS combinations | Untested. | Unknown. |
| ML-DSA-44, ESP256, other targets | Not offered. | No new support observation. |

The tested pair exercises replacement. It does not recommend a security upgrade or authorize a production change.

## Decision cases

Match the algorithm, operation, key parameters, environment, policy requirements and time before using an observation.

| Input | Baseline conclusion |
| --- | --- |
| Scoped vendor documentation, no observation | Supported when documented evidence is sufficient. Unknown when observation is required. |
| Fresh, definitive rejection in the required lane | Unsupported for the tested parameters. No matching evidence means unknown. |
| Cancelled ceremony or expired observation | Unknown. Neither is a definitive rejection. |
| Matching fresh negative vendor documentation and fresh positive observation | Conflict, even if observation is required. |
| Two qualifying observations disagree | Conflict until a qualifying later entry supersedes the contrary record. |
| Different build or virtual result for a physical request | Unknown. A reason identifies the result and age status in the recorded scope. |
| Only one side of coexistence or sync was retested | Unknown. Coexistence needs the exact old and new paths. Sync needs the same key parameters in both named environments. |
| Model assumption without evidence | Baseline unknown. Only the simulation uses the assumption. |

Semantic SHA-256: `3ba7f94d257d6f2bcf3c7417ad52295c58c8e315f157c801e4bc71fc263dd795`. The `registry` digest covers the revision, sources, labels and scoped observations. It is not a signature. Resolution does not fetch citations.
