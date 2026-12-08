# LatchMap

**Which accounts would lose access if you retired a passkey algorithm today?**

LatchMap compares two sign-in policies against a local inventory. It shows which accounts would need help, which have a recovery option, and what you still need to verify. You do not need a retirement date to start.

In the synthetic Supabase example, counting accounts with only ES256 passkeys gets the number right but sends the team to the wrong person.

## Try it with your coding agent

[See the result without installing anything](#worked-example).

Use Node.js **26.14.0** on [Linux x64 or native Apple Silicon macOS](docs/compatibility.md). On macOS, use local APFS with ownership enabled. Windows is unsupported.

In a clean sample workspace, [build from a Linux checkout](#development) or [install an approved tarball](#quickstart). Give your agent the [LatchMap skill](skills/latchmap/SKILL.md) and this request:

```text
Read the LatchMap skill. Run the bundled Supabase demo with sample data
only and save the HTML report.

If we retired ES256, how many accounts would lose direct sign-in?
How many have a recovery option? What should we check before rollout?
Show the command and report path. If the run fails, say where it stopped.
```

## Worked example

| How the team builds its list | Accounts |
| --- | --- |
| Find accounts with only ES256 passkeys | B, C, E, G |
| Check who would lose direct sign-in | B, C, E, F |
| Verify F’s replacement and check again | B, C, E |

G has another way to sign in. F has a replacement on file but no qualifying sign-in with it. A successful sign-in changes the list without adding a passkey. The second row uses evidence beyond the original export. ES256 is hypothetical.

The enriched sample has seven accounts. Confirmed direct sign-in drops from six to two. Of the four who lose it, two have a recovery route, one has no qualifying path, and one still needs more recovery evidence. A different account already lacked access.

Download [the standalone demo](demo/index.html) and open it in your browser to compare all three cases. It uses no scripts, accounts, or network requests while you explore.

## Quickstart

Use Node.js 26.14.0 and its bundled npm. From a new directory outside the checkout, install the approved tarball:

```sh
umask 077
npm install --offline --omit=dev --ignore-scripts --no-audit --no-fund /path/to/approved-cli.tgz
```

### Run the Supabase example

From the install directory, follow the recipe in `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md`. It writes the JSON and HTML reports to a new private directory. To run from a build instead, use the [source example](docs/pilots/supabase.md#read-the-example-first).

## Could we answer this for our own users?

Start with the [minimum inventory fields](docs/organization-export.md#map-what-you-can-support), the [example mapping](docs/organization-export.md#validate-a-private-copy), and the [partial export guide](docs/organization-export.md#map-a-partial-provider-export). The [source-only Supabase helper](docs/pilots/supabase.md#export-from-an-authorized-copy) reads an approved local copy at one pinned Auth version. It is not part of the installed CLI.

Keep private inputs, reports, traces, and diagnostics outside the agent’s access. Run the analysis separately and share only a reviewed aggregate.

See the [CLI and data reference](docs/file-contracts.md#start-here) for strategy comparisons, CI checks, and offline reports.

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
