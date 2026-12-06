# LatchMap

**If we stop accepting a passkey signature algorithm at cutoff, which accounts can still sign in?** LatchMap is an offline, read-only CLI. It compares policies against the same accounts and reports what changes, what was already true, and what the records cannot establish.

## First working milestone

Run `latchmap assess --example twelve --policy examples/cutoff.json` to compare access before and after refusal at the same snapshot. The example includes 12 synthetic accounts, including dormant and empty accounts and accounts with missing records. See [the twelve-account walkthrough](docs/first-assessment.md) for the expected results and a private account trace.

The [Supabase Auth pilot](docs/pilots/supabase.md) compares stored passkey counts with sign-in impact for seven more synthetic accounts. The separate exporter reads authorized local database metadata. The assessment still reads local files only.

| Outcome | What the reader can conclude |
| --- | --- |
| Can sign in directly | A verified target passkey or another eligible direct method works under the policy. Report these two groups separately. |
| Needs account recovery | No direct method qualifies. An approved recovery route exists; recovery has not necessarily happened. |
| No eligible method | Complete records rule out both direct sign-in and recovery within the stated scope. |
| Not enough information | A missing fact could change the answer. Say which fact, rather than calling the account locked out. |

## Try the CLI now

From a built checkout on Linux, validate the supplied manifest:

```sh
pnpm --silent latchmap validate --input fixtures/contracts/documents/valid-manifest.json
```

This checks the manifest, not the contents of the CSV files it names. The example declares some tables partial and leaves the account universe unknown. It exits 0 without a gate. To require both complete coverage and a known universe:

```sh
pnpm --silent latchmap validate --input fixtures/contracts/documents/valid-manifest.json \
  --gate fixtures/contracts/documents/coverage-gate.json --format json
```

A failed gate still produces a valid result and exits 1. Validation does not assess sign-in access. See [local file and output rules](docs/file-contracts.md#command-line-files).

Validate the same scenario as JSON or restricted YAML, or generate a small synthetic line inventory:

```sh
pnpm --silent latchmap validate --input examples/scenario-small.yaml
scratch=$(mktemp -d)
pnpm --silent latchmap generate --population examples/population-small.json --out "$scratch/population.ndjson"
```

Generation writes a new private file. It does not forecast sign-in outcomes.

Use `latchmap normalize --help` to convert a validated JSON, NDJSON, or CSV inventory to canonical line records. All three formats work with `assess`. If a provider supplies only algorithm totals, use `assess --provider-totals`; the result does not estimate account impact. See the [local export guide and worked examples](docs/organization-export.md#try-complete-and-totals-only-inputs).

Use `latchmap simulate --help` to run a synthetic scenario, a bundled strategy, or a frozen projection from mapped account rows. See the [model rules](docs/file-contracts.md#strategy-simulation).

Use `latchmap audit --help` to check a declared environment and its supplied evidence. The [audit contract](docs/file-contracts.md#environment-audit) explains missing data, contradictory facts, and waivers.

Use `--bundle` with `assess`, `audit`, or `simulate` to save a result with a digest and a run receipt. Use `report` to read it without reopening the original inputs, or add `--format html --out NEW_PATH` to open a confidential report offline. See [saved reports](docs/file-contracts.md#saved-reports).

Use `compare` to review changed inputs before differences between two saved results. Use `check` for exact local CI thresholds. A valid check report can record failure. See [comparison and CI checks](docs/file-contracts.md#compare-results-and-check-ci-thresholds).

## Use LatchMap with a coding agent

Point your agent at the [LatchMap skill](skills/latchmap/SKILL.md). No plugin or skill installation is needed. In an npm install, point it at `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md` instead. Use an existing `latchmap` executable and tell the agent which local files it may read.

## Who uses it

- **Offline analyst:** Compare the same accounts under both policies. Ask for K's recovery status and L's missing method records; do not count either as locked out.
- **Identity engineer:** Trace B's replacement to its enrollment authority. Explain why it counts in the planned case but not the emergency case. Test uncertain behavior only in an authorized, isolated lab.
- **Security reviewer:** Ask for a successful sign-in test of H's exact replacement. A saved passkey proves registration, not access. Check the scope and date of the evidence before accepting a retest.
- **Release maintainer:** Reject an assessment that drops dormant I or empty J. Trace the expected result to the tested revision; check privacy, package contents, and publication rights before release.

## Development

Use the Node.js version in [`.node-version`](.node-version) and the pnpm version in [`package.json`](package.json). From a clean checkout, run:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check
```

The build compiles the synthetic fixture and private CLI. `pnpm check` checks formatting, lint, types, imports, runtime dependencies, and fast tests. The reserved-ID fixture test must pass. Run one test file with `pnpm exec vitest run <file>`. The fast checks need no browser, server database, or identity provider.

Run `pnpm test:compat:offline` to check SQLite, schema export, validation, and the bundled assessment from a fresh, offline CLI installation. The separate [compatibility probes](docs/compatibility.md) use a disposable PostgreSQL server and a synthetic authenticator.

Use the separate [local reference lab](docs/local-lab.md) to check the loopback server and its private database. The CLI does not start the lab.

See the [file contracts](docs/file-contracts.md) for the versioned manifest, receipt, and evidence formats. `pnpm check:schemas` checks the published schemas against their runtime decoders.

The [scoped account model](docs/account-model.md) shows how a missing account, an empty account, a stale assertion, and a registration without proof differ.

The [capability registry](docs/capabilities.md) records the narrow cases actually tested. Checking a local registry file does not test a device.

The [policy examples](docs/policy.md) distinguish a scheduled cutoff from an incident. They include the action decisions immediately before and after both boundaries.

## Scope and authority

Assessment reads local files. It must not call providers, open a listener, change an account, or send telemetry. The separate reference lab is for disposable synthetic identities only. No hosted dashboard, remote discovery, credential extraction, custom cryptography, recovery service, or production enforcement. An algorithm in an example is not a claim that it is broken. A report is not permission to change a policy.

The organization owns the cutoff, acceptable assurance, recovery, incident response, and any decision to share results. The project maintainer owns the release, not those decisions.

[Glossary and decision owners](docs/decisions.md) · [Trust boundaries](docs/boundaries.md) · [Phase 1 walkthroughs](docs/phase-1-review.md) · [Design review](docs/design.md) · [Progress](docs/progress.md) · [Development rules](AGENTS.md)
