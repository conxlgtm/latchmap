# LatchMap

**Could you tell which passkey a user signed in with?**

LatchMap checks selected server code and SQL for gaps in sign-in records. When you have verified evidence, rehearse a cutoff offline. See who could lose direct access, who could use recovery and which answers are still unknown.

**[Check my implementation](docs/doctor.md#check-my-implementation) · [Try the offline example](docs/doctor.md#try-the-offline-example) · [Rehearse a migration](#quickstart)**

## Start without an inventory

Doctor is available in this checkout. The published 1.1.0 package covers migration assessments and predates Doctor. After [building locally](#development), try both synthetic examples.

```sh
pnpm --silent latchmap doctor --format terminal
pnpm --silent latchmap doctor --example after --format terminal
```

A login row for one account fits either of its two passkeys. Add a credential column and a verification hook. Can you tell which one signed in yet? Open [the offline demo](demo/index.html) from disk and try all three steps. No source files leave your computer. No project files are selected automatically.

## Rehearse a migration

Adding a new algorithm does not move anyone to a new passkey. Compare a proposed policy against local records before you stop accepting an old credential. LatchMap does not change accounts, contact providers or send telemetry.

**[Try the interactive demo](https://conxlgtm.github.io/latchmap/) · [Use with your coding agent](#use-with-your-coding-agent) · [Documentation](#documentation)**

**[Would an ES256 count miss people who need help?](docs/orchard.md)** In the new Orchard example, refusing ES256 costs one account direct sign-in. Refusing standalone P-256 and Ed25519 costs five. Use the January 2028 rehearsal in version 1.1.0 to check which accounts need help.

In the seven-account demo, both checks flag four accounts. The inventory check misses F and includes G. Switch to **With proof for F** to see what changes after one verified sign-in.

[![Try the LatchMap demo. Inventory flags B, C, E and G. Sign-in evidence shows that B, C, E and F would lose direct access.](demo/interactive-demo.png)](https://conxlgtm.github.io/latchmap/)

**Who should we contact?** LatchMap reports counts and can [inspect one known account alias privately](docs/first-assessment.md#inspect-one-synthetic-account). The demo names synthetic accounts, but the CLI does not export an affected-account list.

## What you can check

- **[Assess your cutoff](docs/organization-export.md).** Compare policies against today's records. Separate confirmed losses from possible losses and find gaps in sign-in or recovery evidence.
- **[Simulate a rollout](docs/file-contracts.md#strategy-simulation).** Compare a planned deadline with an emergency refusal on the same synthetic population. See how the assumptions affect the outcome.
- **[Check results in CI](docs/file-contracts.md#compare-results-and-check-ci-thresholds).** Compare saved reports against explicit limits. [Exit 0 can still mean insufficient evidence](docs/file-contracts.md#why-can-a-check-pass-with-insufficient-evidence).

## Use with your coding agent

### Try once

On a [supported system](#quickstart), paste this into your coding agent:

```text
Create a private temp directory. From there, run
npm install --prefix "$PWD" --ignore-scripts @latchmap/cli@1.1.0
and follow its bundled SKILL.md to run the synthetic Supabase demo.

If we stopped accepting ES256 passkeys, how many accounts would lose
direct sign-in? What recovery options remain?

Generate an HTML report and tell me where to find it.
```

### Install for reuse

Install the [LatchMap skill](skills/latchmap/SKILL.md) in your project:

```sh
npx --ignore-scripts skills@1.10.1 add conxlgtm/latchmap --skill latchmap
```

Choose a project install. Select your agent if prompted, then review the install. The skill gives your agent instructions. The npm package supplies the executable.

[Vercel's installer](https://github.com/vercel-labs/skills/tree/v1.10.1#telemetry) can send install telemetry and request security audits from skills.sh. Set `DISABLE_TELEMETRY=1` to skip both. LatchMap itself sends no telemetry.

Open a fresh Codex session in that project and ask:

> If we stopped accepting ES256 passkeys, how many users might lose access? Show me an example without connecting to our auth provider.

If Codex does not select the skill, start the question with `$latchmap`. For real data, run LatchMap outside the agent's access and share only a reviewed aggregate.

## Quickstart

Use Node.js 26.14.0 on [Linux x64 or native Apple Silicon macOS](docs/compatibility.md). On macOS, use local APFS with ownership enabled. Windows is unsupported.

In an empty directory, install LatchMap and run the bundled assessment:

```sh
npm install --prefix "$PWD" --ignore-scripts @latchmap/cli@1.1.0 &&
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

Setup can download development dependencies. Run `pnpm --silent latchmap --version` after building. This checkout reports `1.1.0`. The [published 1.0.0 archive](CHANGELOG.md) includes Supabase but predates Orchard. Record the source revision and archive digest when comparing builds.

Run the built CLI with `pnpm --silent latchmap`. See [Contributing](CONTRIBUTING.md#run-the-right-checks) for the Linux workspace checks and the separate native Apple Silicon check. The [security policy](SECURITY.md) explains how to report vulnerabilities.

## License

Copyright Conner Alegre. LatchMap uses [Apache-2.0](LICENSE). The CLI also includes notices for bundled third-party code.
