# LatchMap

**Which passkey did your user sign in with?**

River has two passkeys. Yesterday’s sign-in succeeded. Could your records tell you which one was used?

**[Try the interactive example](demo/index.html)** · Select **Download raw file** on GitHub, then open the file in a browser. No account or upload required.

> **1.2.0 is in review.** npm still serves 1.1.0. To try Doctor now, use the file above or the [development build](#development). The [live demo](https://conxlgtm.github.io/latchmap/#check) still opens the migration exercise.

Doctor checks selected server code and PostgreSQL table definitions for the evidence your app could record. Already have sign-in records? [Rehearse a migration](#rehearse-a-migration).

## Quickstart

These commands require the upcoming 1.2.0 release.

Use Node.js 26.14.0 with npm in a clean directory outside your project. npm may download and cache the CLI. Both examples are synthetic. Doctor opens no project files.

```sh
npx --yes --ignore-scripts @latchmap/cli@1.2.0 doctor --format terminal
```

**Either P or Q could have signed in.** The login event identifies the account but has no credential reference.

### Try the updated schema

```sh
npx --yes --ignore-scripts @latchmap/cli@1.2.0 doctor --example after --format terminal
```

**Credential reference on the login event** changes from **Not seen** to **Found**. The handler reads the credential ID and user verification result, then discards both. Yesterday’s event is still ambiguous. Test a sign-in with each passkey and check which internal reference survives each completed session.

Use [Linux x64 or native Apple Silicon macOS](docs/compatibility.md) with local storage. On macOS, use APFS with ownership enabled. Windows is unsupported and WSL is unverified. If setup is blocked, the browser example includes both results.

<!-- markdownlint-disable MD033 -->

<details>
<summary>Use my own files</summary>

Choose one server file that verifies sign-ins or one PostgreSQL login table definition. Use a sanitized copy in an owner-only folder outside your project and your coding agent’s reach. Leave the original alone. Never pass private paths to npm or npx.

In a trusted POSIX shell, install a temporary copy for this session. Setup can use the network. For offline setup, add `--offline` after `--ignore-scripts` and replace the package name and version with the quoted absolute path of the approved archive.

```sh
install_latchmap_doctor() (
  set -eu
  umask 077
  install_dir=$(mktemp -d) || exit 1
  cd -P "$install_dir" || exit 1
  npm install --prefix "$PWD" --ignore-scripts --no-audit --no-fund --cache "$PWD/npm-cache" @latchmap/cli@1.2.0 >&2 || exit 1
  test "$("$PWD/node_modules/.bin/latchmap" --version)" = 1.2.0 || exit 1
  "$PWD/node_modules/.bin/latchmap" doctor --help >&2 || exit 1
  printf '%s\n' "$PWD/node_modules/.bin/latchmap"
)
LATCHMAP_CLI=$(install_latchmap_doctor) &&
  export LATCHMAP_CLI &&
  "$LATCHMAP_CLI" doctor --format terminal
```

If setup fails, stop. Keep that shell and install directory for the session. From the separate private folder, choose the command for your prepared copy. The installed CLI works offline.

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source auth=auth.ts --format terminal
```

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source db=auth.sql --format terminal
```

[Check both files, diagnose errors and test each handler in CI](docs/doctor.md#check-my-implementation). A passing check only describes recognized patterns. Runtime writes, history and recovery remain unverified. When finished, remove only the temporary files and directories you created.

</details>

<!-- markdownlint-enable MD033 -->

[![River has two registered passkeys. Yesterday’s successful sign-in identifies the account but has no field for the passkey.](demo/doctor-demo.png)](demo/index.html)

## Rehearse a migration

Adding a new algorithm does not move anyone to a new passkey. Compare a proposed policy against local records before you stop accepting an old credential. LatchMap does not change accounts, contact providers or send telemetry.

**[See who could lose direct access](https://conxlgtm.github.io/latchmap/#enriched) · [Use with your coding agent](#use-with-your-coding-agent) · [Documentation](#documentation)**

**[Would an ES256 count miss people who need help?](docs/orchard.md)** In the Orchard example, refusing ES256 costs one account direct sign-in. Refusing standalone P-256 and Ed25519 costs five. Use the January 2028 rehearsal in version 1.1.0 or later to check which accounts need help.

In the seven-account demo, both checks flag four accounts. The inventory check misses F and includes G. Switch to **With proof for F** to see what changes after one verified sign-in.

[![Try the LatchMap demo. Inventory flags B, C, E and G. Sign-in evidence shows that B, C, E and F would lose direct access.](demo/interactive-demo.png)](https://conxlgtm.github.io/latchmap/#enriched)

**Who should we contact?** LatchMap reports counts and can [inspect one known account alias privately](docs/first-assessment.md#inspect-one-synthetic-account). The demo names synthetic accounts, but the CLI does not export an affected-account list.

In an empty trusted directory, run the seven-account Supabase example with Node.js 26.14.0 and npm.

```sh
npm install --prefix "$PWD" --ignore-scripts --no-audit --no-fund @latchmap/cli@1.2.0 &&
  ./node_modules/.bin/latchmap assess --example supabase \
    --policy node_modules/@latchmap/cli/dist/examples/cutoff.json \
    --format terminal
```

Four accounts lose direct sign-in. Two of those four have an eligible recovery method.

## What you can check

- **[Assess your cutoff](docs/organization-export.md).** Compare policies against today's records. Separate confirmed losses from possible losses and find gaps in sign-in or recovery evidence.
- **[Simulate a rollout](docs/file-contracts.md#strategy-simulation).** Compare a planned deadline with an emergency refusal on the same synthetic population. See how the assumptions affect the outcome.
- **[Check results in CI](docs/file-contracts.md#compare-results-and-check-ci-thresholds).** Compare saved reports against explicit limits. [Exit 0 can still mean insufficient evidence](docs/file-contracts.md#why-can-a-check-pass-with-insufficient-evidence).

## Use with your coding agent

No extension is required. Give your agent this prompt for a synthetic run. Only authorize npm setup if your environment allows it.

```text
Use the approved LatchMap 1.2.0 launcher in a new private temporary directory
outside my project. If LATCHMAP_CLI is set, use that exact path or stop.
If no launcher is selected and npm setup is approved, run this there.
npm install --prefix "$PWD" --ignore-scripts --no-audit --no-fund --cache "$PWD/npm-cache" @latchmap/cli@1.2.0
Select "$PWD/node_modules/.bin/latchmap" after setup. Stop if any step fails.
Check --version and doctor --help on that launcher. If Doctor is missing,
explain how to select the supported release. Run doctor --format terminal
and doctor --example after --format terminal with the same launcher.
Which passkey did River use yesterday? What changed? What needs a runtime test?
Use only bundled examples. Do not inspect my project, open real data,
contact a provider or change accounts.
```

For the migration exercise, ask the agent to follow the [bundled skill](skills/latchmap/SKILL.md#run-the-supabase-demo) with the same launcher and save the synthetic Supabase HTML report. The installed file is `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md`. Run private assessments outside the agent’s reach and share only a reviewed aggregate. Agent transcripts can leave your machine.

### Install for reuse

For repeated use, copy the bundled `SKILL.md` into a new `.agents/skills/latchmap/` directory in a trusted project. Review it first and keep any existing local version. In a fresh session, ask `$latchmap` to run the synthetic Doctor example. The skill contains instructions. You still need the approved CLI.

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

Start with [your own export](docs/organization-export.md) and a [proposed policy](docs/policy.md). Use the [CLI and result reference](docs/file-contracts.md#start-here) to read the report. An assessment informs a decision. It does not approve a cutoff.

## Development

Use the pinned Node.js and pnpm versions in [`package.json`](package.json). Set up the [pinned build tools](docs/compatibility.md#setup-downloads), then build the CLI from the checkout root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:cli
pnpm --silent latchmap doctor --format terminal
pnpm --silent latchmap doctor --example after --format terminal
```

Setup can download development dependencies. Run `pnpm --silent latchmap --version` after building. This checkout reports `1.2.0`. The [published 1.0.0 archive](CHANGELOG.md) includes Supabase but predates Orchard. Record the source revision and archive digest when comparing builds.

Run the built CLI with `pnpm --silent latchmap`. See [Contributing](CONTRIBUTING.md#run-the-right-checks) for the Linux workspace checks and the separate native Apple Silicon check. The [security policy](SECURITY.md) explains how to report vulnerabilities.

## License

Copyright Conner Alegre. LatchMap uses [Apache-2.0](LICENSE). The CLI also includes notices for bundled third-party code.
