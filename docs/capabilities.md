# Capability evidence

The initial registry separates algorithm names from what actually worked. [IANA](https://www.iana.org/assignments/cose/algorithms.csv) supplies the ES256 and ML-DSA-44 labels. [RFC 9864](https://www.rfc-editor.org/rfc/rfc9864#section-2.1) defines ESP256 (`-9`) separately from ES256 (`-7`). [RFC 8812](https://www.rfc-editor.org/rfc/rfc8812) identifies RS256 (`-257`). A registry label, including a deprecation label, is not a local cutoff policy.

## Local observation: `compat-20261206`

On Linux 7.3.5 x64, `pnpm test:browser` ran at `ea572c0b81f6bdb3599bc6a781a62eb90f060ed7` from 01:43:30.032 to 01:43:31.536 UTC on 2026-12-06. Each entry uses the recording cutoff. SimpleWebAuthn server 14.1.0 and Node 26.14.0 verified the key parameters and a fresh assertion. Both requests required user verification. Neither lane used a physical authenticator.

| Context | What was observed | What it does not show |
| --- | --- | --- |
| Chrome for Testing 156.0.8078.4, Playwright 1.64.1, DevTools virtual CTAP2, internal transport | Creation, verified registration, allowlisted assertion, and verified assertion with ES256 on EC2 P-256. | No other curve, RS256 browser result, hardware, or multi-device access. |
| NID 0.2.18, in-process software authenticator | The same four operations with RS256, a 2048-bit RSA modulus and public exponent 65537. | No browser, other RSA parameters, or hardware observation. |
| ML-DSA-44 | The server runtime reported a verification capability; no ceremony or signature verification was performed. | No observed positive operation in the registry. |

Neither test tried credential discovery without an allowlist. The assertion mode records that limit. The backup setting describes the request, not the credential's backup flags. In the source checkout, `packages/adapters/test/initial-registry.test.ts` distinguishes all eight measured claims from other builds, curves, key sizes and modes.

A claimed positive must use compatible key parameters on both paths. RS256 needs RSA with at least 2048 bits. ESP256 needs EC2 P-256. ES256 specifies EC2 without fixing the curve. For ML-DSA-44, the registry uses [AKP](https://www.rfc-editor.org/rfc/rfc9964#section-3) and parameter set `ML-DSA-44`. Unknown algorithm IDs remain available for scoped evidence.

A fresh, definitive rejection counts as unsupported for the exact parameters tested. A key-format rule alone does not turn an untested request into an observed failure.

The [capability](../schemas/v1/capabilities.schema.json) and [registry](../schemas/v1/registry.schema.json) schemas define the file shapes. The initial registry is `data/registry/initial.json` in the source checkout or `dist/registry.json` in the CLI package. `latchmap validate --input PATH` checks the file without testing a device.

## Local replacement observation

`pnpm test:lab:replacement-ui` ran on Linux 7.3.5 x64 with Chromium 158.0.8127.36, Playwright 1.64.1, Node 26.14.0, SimpleWebAuthn server 14.1.0 and PostgreSQL 17.12. The browser lane required discoverable keys and user verification. DevTools supplied two CTAP2 virtual authenticators with separately controlled presence. Registration used attestation `none`.

| Lane | Result | Scope limit |
| --- | --- | --- |
| Chromium virtual, internal ES256 (`-7`, EC2 P-256) to USB RS256 (`-257`, RSA 2048, exponent 65537) | The verifier stored two distinct algorithms. The target needed its own signed test. After explicit retirement and an HTTP and database restart, the source assertion received `403` and the target received `200`. | Only the selected source credential was retired. The lab did not disable all ES256 sign-in. |
| Ordinary lab policy | The registration options endpoint refused ES256 with `403` and saved no replacement. The only offered target was RS256. | Policy refusal is not a browser or device capability result. |
| Chromium virtual, ES256 to ES256 | A separate rotation test refused the old key and accepted the new key after restart. | Zero algorithm migrations. |
| NID 0.2.18 software protocol | A separate signed test exercised ES256 to RS256 with the same relying party. | No browser or hardware evidence. |
| Physical devices, provider synchronization, other browser and OS combinations | Not tested in this replacement run. | Unknown. Do not infer scope from the virtual result. |
| ML-DSA-44, ESP256 and other proposed targets | The replacement policy did not offer them. | No new support observation. |

ES256 and RS256 test the replacement process. This pair is not a security upgrade recommendation. The observed result does not authorize a production change.

## Decision cases

These cases use an exact algorithm, operation, environment, policy requirements and evaluation time unless the row says otherwise.

| Input | Baseline conclusion |
| --- | --- |
| Scoped vendor documentation and no observation | Supported for a documented request. Unknown for an observed request. |
| A definitive negative from the required lane | Unsupported. No matching evidence would mean unknown. |
| A cancelled ceremony or expired observation | Unknown. Neither proves a definitive negative. |
| Fresh negative vendor documentation contradicts a fresh positive observation of the same claim | Conflict, even when the request requires observed support. Documentation alone cannot answer an observed request. |
| Two qualifying observations disagree | Conflict until a qualifying later entry supersedes the contrary record. |
| Different build or virtual evidence for physical request | Unknown. A separate reason gives the result and age status in the recorded scope. |
| Only one side of a coexistence or sync test was retested | Unknown. Coexistence needs the exact old and new paths. Sync needs the same key parameters in both named environments. |
| A simulation assumes support without evidence | Baseline unknown. Only the simulation result uses the assumption. |

Semantic SHA-256: `3ba7f94d257d6f2bcf3c7417ad52295c58c8e315f157c801e4bc71fc263dd795`. It covers the revision, sources, labels and scoped observations in the `registry` digest domain. A matching digest is not a signature. The resolver never fetches a citation.
