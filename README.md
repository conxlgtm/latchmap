# LatchMap

LatchMap helps you find who could lose sign-in access when you retire a passkey algorithm. Compare policies against the same local inventory before changing production. The result separates continued sign-in, recovery, and cases where your evidence cannot tell you what will happen.

## Use with your coding agent

Give your agent the [LatchMap skill](skills/latchmap/SKILL.md) and this request:

```text
Read the LatchMap skill. Use the bundled synthetic Supabase example
and examples/cutoff.json. Compare direct sign-in before and after ES256
refusal at reference time 2027-02-01T23:59:59Z. Report definite and possible
direct losses, distinguish recovery from direct access, and name one
evidence check. Do not contact Supabase or use real account data.
```

Use Linux x64, the only verified CLI platform. Native Apple Silicon macOS verification is pending. Native Windows is unsupported.

- With an approved tarball, [install it offline](#quickstart) and [copy the synthetic files](#run-the-supabase-example) into the agent's workspace. Use `./node_modules/.bin/latchmap`. The installed skill is `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md`.
- With a source checkout, [build the CLI](#development). Tell the agent to use `pnpm --silent latchmap` in place of `latchmap` and use the checkout's `examples/cutoff.json`.

The agent's shell must not have read access to private inputs, full reports, account traces, or private diagnostics. For sensitive work, run LatchMap in a separate operator environment that the agent cannot read. Review the output and give the agent only an approved aggregate. A prompt cannot enforce this boundary.

## Quickstart

Install `@latchmap/cli` from an approved local tarball. It is not available from the registry yet. Use the Node.js version in [`.node-version`](.node-version) and its bundled npm. In a new private directory outside the checkout, replace the tarball path and run:

```sh
umask 077
npm install --offline --omit=dev --ignore-scripts --no-audit --no-fund /path/to/approved-cli.tgz
```

### Run the Supabase example

After installation succeeds, run these commands from the same directory. The `examples` directory must not exist.

```sh
./node_modules/.bin/latchmap examples --out examples
./node_modules/.bin/latchmap assess --example supabase --policy examples/cutoff.json \
  --reference-time 2027-02-01T23:59:59Z --format terminal
```

The [Supabase guide](docs/pilots/supabase.md) explains the result, including what the stored passkeys alone cannot tell you. For a separate example with an account trace, use the [twelve-account walkthrough](docs/first-assessment.md).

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

Setup can download development dependencies. Run the built CLI with `pnpm --silent latchmap`. Before submitting a change, run:

```sh
pnpm build
pnpm check
```

For CLI package changes, also run `pnpm test:compat:offline`. See [Contributing](CONTRIBUTING.md) and [the code of conduct](CODE_OF_CONDUCT.md). The [security policy](SECURITY.md) explains when private reporting is available.

## Scope

The CLI reads local files. It does not contact providers, send telemetry, or change accounts. An example algorithm is not a claim that it is broken. An assessment does not authorize a cutoff.

## License

Copyright Conner Alegre. LatchMap uses [Apache-2.0](LICENSE). The CLI also includes notices for bundled third-party code.
