# Development rules

## Keep the lab separate

- Use synthetic accounts and fixtures you can distribute. Test only systems you own or have explicit permission to use in isolation. Keep production credentials, customer records, raw provider exports, remote targets, and third-party accounts out of development, CI, demos, issues, and commits.
- An assessment reads local files, writes only requested outputs and private scratch, and sends nothing. Do not fetch remote references, load plugins from input, follow links to providers, or change source files. Never implement credential extraction, remote probing, recovery bypass, or enforcement against real accounts.
- Keep the reference relying party (RP), browser profiles, and test controls outside the CLI execution path. Use disposable local state. Never export a private key from its test authenticator. Do not log secrets or raw credential identifiers. Do not attach browser traces or private reports to a public issue.
- In the lab, get the account holder's explicit consent before opening a device creation prompt. “Do this later” must not open the prompt, save a replacement, or retire a credential. Consent to create is not consent to retire.
- A policy preference, saved registration, session, simulation, or passing test does not authorize retirement. Decide with current scoped policy and evidence. Missing authority denies execution; material missing evidence stays unknown in analysis. Recovery eligibility is not completed recovery.

## Write and check changes

- Prefer small, idiomatic TypeScript modules with one owner for each rule. Keep the classifier pure. Parse untrusted data as `unknown` at the boundary; pass validated values inward. Use discriminated unions and exhaustive branches for policy and evidence states. Do not encode “unknown” as zero, false, or an empty list.
- Keep I/O, clocks, randomness, CLI formatting, and lab state outside the domain. Supply the observation instant and seed explicitly where relevant. Do not add a dependency or abstraction without a concrete use. Use maintained protocol libraries; do not implement cryptography.
- Use two spaces, UTF-8, LF, and a final newline. Use the pinned formatter for code and configuration. Markdown uses compact tables and Markdownlint. Keep the runtime, package manager, and development tools pinned.
- Start each guide with a question a user actually has. Answer it with one working example and explain the result. Put warnings just before the step where they matter. Give each detailed rule one home and link to it. Remove repeated explanations when you edit a page.
- Use strict type checking. Prefer narrowing over casts. Avoid `any`, non-null assertions, blanket lint exceptions, or ignored compiler errors. If an exception is necessary, limit it to one site and document the invariant that makes it safe.
- Test observable results with independently derived expectations. Cover boundaries, partial evidence, rejected operations, and affected callers. Never generate a fixture's expected answer from the classifier under test. Keep the first failing case and seed; a retry cannot turn a failed gate into a pass.
- Review behavior and expectation changes together. Record the exact tested revision and limitations in [the ledger](docs/progress.md).
- Follow the plan's phase index. Complete Phase 11A after Phase 11 and before Phase 12. The pilot records technical checks, external trials, and the owner's decision separately. It adds no external trial requirement to the release gates.
- At the end of each phase, ask a fresh GPT-6.2 Sol Max agent to review the tested revision against the acceptance criteria. Use GPT-6.2 Astra Max instead for phases 11, 20, 32, 42, and 49. Record the findings, fix material defects, and rerun affected checks before advancing. Explain any declined finding. An AI review cannot replace a required device observation or maintainer authorization.
- Block the change for unauthorized acceptance, re-enabling distrusted authority, premature retirement, cross-account effects, successful replay, private-data leaks, silent truncation, false evidence claims, corrupt artifacts, or wrong material counts. Add a regression before closing the defect.
- Keep commits small. Use a public-safe Git identity and no coauthor trailer. Do not commit external briefs or handoffs, credentials, generated reports, or lab state. A local commit or configured remote is not approval to push or publish.

## Run local checks

Use the versions and commands in the [development instructions](README.md#development). Run `pnpm check` before submitting. It must fail on format drift, lint errors, type errors, forbidden imports, or failed fast tests. Add a new check only when it exercises working code.

The source can be public. Keep real inventories, unpublished candidate archives, and raw release evidence outside the checkout and out of public logs and artifacts.

Build test fixtures from synthetic values. Keep the fixture workspace out of product imports. Only `@latchmap/cli` may be published to npm. Keep `"private": true` on the workspace root and every other workspace package. This setting prevents npm publication. It does not restrict access to source.

Policy source can import only policy and core. Reference RP source may use core, policy, and its own lab dependencies. Only tests may import fixtures.

Expose public offline result types in `src/public-result.ts`. Across packages, reporting and the harness must use `import type` for these types. The harness may call the reference RP through `src/test-interface.ts`. Do not import a private implementation to reach either interface.

## Use skills by task

The implementation plan and these rules take precedence. Load only the guidance needed for the current work. A skill does not require a new audit, wider test run, architecture change, or dependency.

| Skill | When to load it |
| --- | --- |
| TypeScript strict and expert | When designing types, validating inputs, or changing TypeScript. Keep the repo's strict settings and checks. |
| Trail of Bits `property-based-testing` | When defining invariants, generating histories, or reducing a failure. Keep the first seed and an independent oracle. |
| OpenAI `security-threat-model` | When adding or changing a trust boundary. Record assets, misuse, safeguards, and remaining risk. |
| OpenAI `security-best-practices` | When a change needs language-specific security guidance. Read only relevant references. Do not start an unrelated audit. |
| Supabase `supabase` | For the Phase 11A Auth mapping, supported version, and local smoke test. Keep the exporter outside the CLI. |
| Supabase `supabase-postgres-best-practices` | For PostgreSQL queries, transactions, roles, or schemas. In Phase 11A use the read-only guidance; do not change the source database. |

Do not install or load Google's Modern Web Guidance passkey skill before Phase 33. Use the current [W3C WebAuthn specification](https://www.w3.org/TR/webauthn-3/), [IANA COSE registry](https://www.iana.org/assignments/cose/cose.xhtml), and [COSE specification](https://www.rfc-editor.org/rfc/rfc9052.html) for protocol and cryptographic behavior. Use official implementation docs for version-specific behavior.
