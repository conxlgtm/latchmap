# LatchMap

LatchMap compares passkey policies against the same local inventory. Before changing production, find who could lose sign-in, who could recover, and where your evidence is incomplete.

In the [synthetic Supabase example](docs/pilots/supabase.md), refusing ES256 cuts confirmed direct sign-in from six accounts to two. Counting accounts with only ES256 passkeys predicts four losses too, but flags the wrong people. One has another way in. A different account has a replacement on file but no qualifying sign-in with it.

## Use with your coding agent

Use the pinned [Node.js version](.node-version) on [Linux x64 or native Apple Silicon macOS](docs/compatibility.md). Give your agent the [LatchMap skill](skills/latchmap/SKILL.md) and this request:

```text
Read the LatchMap skill and run the synthetic Supabase example.
If we stopped accepting ES256, how many accounts would lose sign-in?
How many could recover, and what should we verify before rollout?
Use only sample data. Show the command you ran. If it fails, report
the error instead of using the documented example counts.
```

- With an approved tarball, [install it offline](#quickstart) and [copy the synthetic files](#run-the-supabase-example) into the agent's workspace. Use `./node_modules/.bin/latchmap`. The installed skill is `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md`.
- On Linux x64, [build from source](#development) and point the agent to the [source demo](docs/pilots/supabase.md#read-the-example-first).

The agent's shell must not have read access to private inputs, full reports, account traces, or private diagnostics. For sensitive work, run LatchMap in a separate operator environment that the agent cannot read. Review the output and give the agent only an approved aggregate. A prompt cannot enforce this boundary.

## Quickstart

Use the Node.js version in [`.node-version`](.node-version) and its bundled npm. Install the approved `@latchmap/cli` tarball in a new private directory outside the checkout:

```sh
umask 077
npm install --offline --omit=dev --ignore-scripts --no-audit --no-fund /path/to/approved-cli.tgz
```

### Run the Supabase example

Copy the bundled inputs, run the assessment, then save the result as HTML. Start in the install directory, with no existing `examples`, `assessment.json`, or `assessment.html`.

```sh
./node_modules/.bin/latchmap examples --out examples &&
  ./node_modules/.bin/latchmap assess --example supabase --policy examples/cutoff.json \
    --reference-time 2027-02-01T23:59:59Z --format json --bundle --out assessment.json &&
  ./node_modules/.bin/latchmap report --input assessment.json --format html --out assessment.html
```

Open `assessment.html` locally. Of the four who lose direct sign-in, two have a recovery route, one has no qualifying path, and one needs more recovery evidence. A seventh account already lacked direct access. This example does not recommend retiring ES256.

For your own records, start with the [Supabase export guide](docs/pilots/supabase.md#export-from-an-authorized-copy) for the supported Auth version, or [map another export](docs/organization-export.md#map-a-partial-provider-export). If access is unresolved, check the roster and collect dated sign-in proof and evidence for alternative methods or recovery. A stored passkey or last-use timestamp does not prove access.

## Where to go next

- [Prepare a private inventory](docs/organization-export.md) and [read the account outcomes](docs/account-model.md).
- [Find a command, field, or diagnostic](docs/file-contracts.md#start-here). See how to validate input, simulate a strategy, read an offline report, or check a CI gate.
- [Check assumptions, recovery, and rollback](docs/policy.md#assumption-worksheet) before you use an assessment in a decision.
- [Check platform support and accessible output](docs/compatibility.md), or try the separate [synthetic reference lab](docs/local-lab.md).

## Development

Use the pinned Node.js and pnpm versions in [`package.json`](package.json). Set up the [pinned build tools](docs/compatibility.md#setup-downloads), then build the CLI from the checkout root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:cli
```

Setup can download development dependencies. Run the built CLI with `pnpm --silent latchmap`. See [Contributing](CONTRIBUTING.md#run-the-right-checks) for the Linux workspace checks and the separate native Apple Silicon check. The [security policy](SECURITY.md) explains how to report vulnerabilities.

## Scope

The CLI reads local files. It does not contact providers, send telemetry, or change accounts. An example algorithm is not a claim that it is broken. An assessment does not authorize a cutoff.

## License

Copyright Conner Alegre. LatchMap uses [Apache-2.0](LICENSE). The CLI also includes notices for bundled third-party code.
