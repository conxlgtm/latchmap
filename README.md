# LatchMap

**Which accounts would lose direct sign-in if you stopped accepting ES256?**

In the seven-account Supabase example, a count of accounts with only ES256 passkeys flags four. Four do lose direct access, but they are not the same four. G can still sign in another way. F has a replacement on file but no verified sign-in with it. Follow up with F.

LatchMap compares two policies against the same local records. Try the hypothetical ES256 refusal without connecting to Supabase or changing anyone's access.

## Run the Supabase example

Use Linux x64 with the Node.js and pnpm versions in the [development instructions](#development). In the source checkout:

```sh
pnpm install --frozen-lockfile
pnpm build:cli
pnpm --silent latchmap assess --example supabase --policy examples/cutoff.json \
  --reference-time 2027-02-01T23:59:59Z --format terminal
```

The result includes:

```text
Accounts included: 7 of 7 on the roster.
Direct losses: 4 definite, 0 additional possible.
```

Confirmed direct sign-in drops from six accounts to two. Two accounts have an eligible recovery route but no direct path. One newly has no eligible method. Another loses direct access with recovery still unknown. Ask for recorded proof of the replacement and verify the missing recovery facts. A completed report does not authorize a cutoff.

See the [Supabase pilot](docs/pilots/supabase.md) for the same stored rows before and after evidence was added. Start the separate [twelve-account walkthrough](docs/first-assessment.md) to inspect an uncertain recovery in a private synthetic trace.

## Use LatchMap with a coding agent

Point your agent at the [LatchMap skill](skills/latchmap/SKILL.md). No plugin or skill installation is needed. In an npm install, point it at `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md` instead. Use an existing `latchmap` executable and tell the agent which local files it may read.

## Where to go next

- [Prepare a private inventory](docs/organization-export.md) or [interpret the account facts](docs/account-model.md). Start with the privacy instructions before you handle real records.
- [Find a command, field, or diagnostic](docs/file-contracts.md#start-here). See how to validate input, simulate a strategy, read an offline report, or check a CI gate.
- [Check assumptions, recovery, and rollback](docs/policy.md#assumption-worksheet) before you use an assessment in a decision.
- [Review platform support, downloads, and accessible output](docs/compatibility.md). Native macOS and Windows checks remain unchecked.

## Development

Use the Node.js version in [`.node-version`](.node-version) and the pnpm version in [`package.json`](package.json). After installing the dependencies in the quickstart, run:

```sh
pnpm build
pnpm check
```

The build compiles the synthetic fixture and private CLI. `pnpm check` checks formatting, lint, types, imports, runtime dependencies, and fast tests. The reserved-ID fixture test must pass. Run one test file with `pnpm exec vitest run <file>`. The fast checks need no browser, server database, or identity provider.

Run `pnpm test:compat:offline` to check SQLite, schema export, validation, and the bundled assessment from a fresh, offline CLI installation. The separate [compatibility probes](docs/compatibility.md) use a disposable PostgreSQL server and a synthetic authenticator.

Use the separate [local reference lab](docs/local-lab.md) to check the loopback server and its private database. The CLI does not start the lab.

Read the [contribution rules](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), and [private disclosure process](SECURITY.md) before you contribute.

See the [file contracts](docs/file-contracts.md) for the versioned manifest, receipt, and evidence formats. `pnpm check:schemas` checks the published schemas against their runtime decoders.

The [scoped account model](docs/account-model.md) shows how a missing account, an empty account, a stale assertion, and a registration without proof differ.

The [capability registry](docs/capabilities.md) records the narrow cases actually tested. Checking a local registry file does not test a device.

The [policy examples](docs/policy.md) distinguish a scheduled cutoff from an incident. They include the action decisions immediately before and after both boundaries.

## Scope and authority

Assessment reads local files. It must not call providers, open a listener, change an account, or send telemetry. The separate reference lab is for disposable synthetic identities only. No hosted dashboard, remote discovery, credential extraction, custom cryptography, recovery service, or production enforcement. An algorithm in an example is not a claim that it is broken. A report is not permission to change a policy.

The organization owns the cutoff, acceptable assurance, recovery, incident response, and any decision to share results. The project maintainer owns the release, not those decisions.

[Glossary and decision owners](docs/decisions.md) · [Trust boundaries](docs/boundaries.md) · [Phase 1 walkthroughs](docs/phase-1-review.md) · [Design review](docs/design.md) · [Progress](docs/progress.md) · [Development rules](AGENTS.md)
