# LatchMap

**Rehearse a passkey migration without changing production.**

Adding a new passkey algorithm does not move existing users to it. If you stop accepting the old one too soon, some users could lose access.

LatchMap is an open-source CLI. Give it a local account inventory, sign-in evidence, and a proposed policy. Its HTML and JSON reports show how many users can still sign in, how many need recovery, and what the records leave unknown. The CLI runs offline. It does not change accounts, contact providers, or send telemetry.

**[Try the interactive demo](https://conxlgtm.github.io/latchmap/) · [Use with your coding agent](#use-with-your-coding-agent) · [Documentation](#documentation)**

In the synthetic demo, counting accounts with only ES256 passkeys flags four. LatchMap finds four confirmed direct sign-in losses, but not the same four accounts.

![LatchMap cutoff report: four of seven synthetic accounts would lose direct sign-in. The report separates recovery-only cases, loss of all eligible methods, and unknown recovery.](demo/cutoff-report.png)

*HTML report generated from the bundled Supabase sample.*

**Who should we contact?** LatchMap reports counts and can [inspect one known account alias privately](docs/first-assessment.md#inspect-one-synthetic-account). The demo names synthetic accounts, but the CLI does not export an affected-account list.

## What you can check

- **[Assess your cutoff](docs/organization-export.md).** Compare policies against today's records. Separate confirmed losses from possible losses and find gaps in sign-in or recovery evidence.
- **[Simulate a rollout](docs/file-contracts.md#strategy-simulation).** Compare a planned deadline with an emergency refusal on the same synthetic population. See how the assumptions affect the outcome.
- **[Check results in CI](docs/file-contracts.md#compare-results-and-check-ci-thresholds).** Compare saved reports and fail CI if your explicit limits for losses or evidence coverage are not met.

## Use with your coding agent

Start in an empty folder on a [supported system](#quickstart). Paste this into Codex, Claude Code, Cursor, or another coding agent:

```text
Install @latchmap/cli@1.0.0 locally with npm and --ignore-scripts.
Read node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md and run
the Supabase demo with bundled sample data only.

How many accounts would lose direct sign-in? How many could recover,
and what should we verify before rollout? Give me the command and the
path to the HTML report. If a step fails, stop and say where.
```

See the [LatchMap skill](skills/latchmap/SKILL.md). For real data, run LatchMap outside the agent's access and share only a summary you've reviewed.

## Quickstart

Use Node.js 26.14.0 on [Linux x64 or native Apple Silicon macOS](docs/compatibility.md). On macOS, use local APFS with ownership enabled. Windows is unsupported.

In an empty directory, install LatchMap and run the bundled assessment:

```sh
npm install --ignore-scripts @latchmap/cli@1.0.0 &&
  ./node_modules/.bin/latchmap assess --example supabase \
    --policy node_modules/@latchmap/cli/dist/examples/cutoff.json \
    --format terminal
```

The sample reports four confirmed direct sign-in losses out of seven synthetic accounts. Two of those four have an eligible recovery method.

Use the [terminal recipe](skills/latchmap/SKILL.md#run-the-supabase-demo) to save the sample as HTML. For a local build, see [Development](#development).

## Worked example

<!-- The native disclosure keeps the account details optional without JavaScript. -->
<!-- markdownlint-disable MD033 -->

<details>
<summary>What changes when one user verifies their replacement?</summary>

G has another way to sign in. F has a replacement on file but no qualifying sign-in with it. When the example adds qualifying evidence for F's replacement, three accounts lose direct access instead of four. The stored passkey rows do not change.

[See how one sign-in maps to evidence](docs/pilots/supabase.md#map-one-successful-sign-in-for-f) or [run all three evidence stages](docs/pilots/supabase.md#read-the-example-first). ES256 retirement is hypothetical. See [how to set a hypothetical cutoff](docs/policy.md#choose-a-hypothetical-cutoff).

</details>

<!-- markdownlint-enable MD033 -->

[When is a SQL count enough?](docs/organization-export.md#when-is-sql-enough)

## Documentation

Start with [your own export](docs/organization-export.md) and a [proposed policy](docs/policy.md). Use the [CLI and result reference](docs/file-contracts.md#start-here) to read the report. An assessment informs a decision; it does not approve a cutoff.

## Development

Use the pinned Node.js and pnpm versions in [`package.json`](package.json). Set up the [pinned build tools](docs/compatibility.md#setup-downloads), then build the CLI from the checkout root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:cli
```

Setup can download development dependencies. Run the built CLI with `pnpm --silent latchmap`. See [Contributing](CONTRIBUTING.md#run-the-right-checks) for the Linux workspace checks and the separate native Apple Silicon check. The [security policy](SECURITY.md) explains how to report vulnerabilities.

## License

Copyright Conner Alegre. LatchMap uses [Apache-2.0](LICENSE). The CLI also includes notices for bundled third-party code.
