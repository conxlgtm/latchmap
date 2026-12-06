# Capability evidence

The [initial registry](../data/registry/initial.json) separates algorithm names from what actually worked. [IANA](https://www.iana.org/assignments/cose/algorithms.csv) supplies the ES256 and ML-DSA-44 labels. [RFC 9864](https://www.rfc-editor.org/rfc/rfc9864#section-2.1) defines ESP256 (`-9`) separately from ES256 (`-7`). [RFC 8812](https://www.rfc-editor.org/rfc/rfc8812) identifies RS256 (`-257`). A registry label, including a deprecation label, is not a local cutoff policy.

## Local observation: `compat-20261206`

On Linux 7.3.5 x64, `pnpm test:browser` ran against `3a5821c9b8f525cf7122f6b123379e2195a8ed2f` between 2026-12-06 01:34:12.129 and 01:34:13.969 UTC. Each entry uses the recording cutoff, not a fabricated ceremony timestamp. Node 26.14.0 and SimpleWebAuthn server 14.1.0 verified the actual credential algorithm and a fresh assertion. Both ceremonies required user verification. No physical authenticator was tested.

| Context | What was observed | What it does not show |
| --- | --- | --- |
| Chrome for Testing 156.0.8078.4, Playwright 1.64.1, DevTools virtual CTAP2, internal transport | Creation, verified registration, fresh assertion, and verified assertion with ES256. | No RS256 browser result, hardware, multi-device access, or migration. |
| NID 0.2.18, in-process software authenticator | The same four steps with RS256 in an independent lane. | No browser or hardware observation. |
| ML-DSA-44 | The server runtime reported a verification capability; no ceremony or signature verification was performed. | No observed positive operation in the registry. |

The discoverability field describes the registration setting, not a successful test of synchronization or passkey discovery without an allowlist. The backup field records that the test set no backup requirement; it does not describe the credential's backup flags. With an exact fresh scope, the [decision cases](../packages/adapters/test/initial-registry.test.ts) distinguish the eight measured operations from untested operations and builds.

Validate the source copy with `pnpm --silent latchmap validate --input data/registry/initial.json`. The private CLI package also ships `dist/registry.json`. Validation checks the file without testing a device.

## Decision cases

These cases use an exact algorithm, operation, environment, policy requirements and evaluation time unless the row says otherwise.

| Input | Baseline conclusion |
| --- | --- |
| Scoped vendor documentation and no observation | Supported for a documented request. Unknown for an observed request. |
| A definitive negative from the required lane | Unsupported. No matching evidence would mean unknown. |
| A cancelled ceremony or expired observation | Unknown. Neither proves a definitive negative. |
| Fresh positive and negative observations of the same claim | Conflict until a qualifying later entry explicitly supersedes the disagreement. |
| A different build or only virtual evidence for a physical request | Unknown. Preserve the reason for the mismatch. |
| A simulation assumes support without evidence | Baseline unknown. Only the simulation result uses the assumption. |

Semantic SHA-256: `ee605088344f8dc98715ef65e787c71c596f6b24b44d78b4b741d73a9bcc745d`. It covers the revision, sources, labels and scoped observations in the `registry` digest domain. A matching digest is not a signature. The resolver never fetches a citation.
