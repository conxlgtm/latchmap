# Changelog

## Unreleased

- Added a development workspace and checks for synthetic fixtures. No assessment CLI has shipped.
- Added a private CLI installation check and local compatibility probes for SQLite, PostgreSQL, and WebAuthn.
- Added version 1.0 manifest and receipt contracts, strict JSON decoding, and independent schema and digest checks.
- Added offline `validate` for manifests, receipts, limits, and gates. It can write a new private result file without replacing existing data.
- Added a scoped inventory model and schema. Registered credentials, observed assertions, recovery eligibility, and sessions remain separate facts.
- Added offline capability resolution with dated operation-specific evidence. Virtual-browser and software observations do not establish physical support.
- Added time-dependent policy decisions and incident history checks. Validating a policy file does not approve it for execution.
