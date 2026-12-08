# Contributing to LatchMap

The LatchMap repository is private. Get the project owner's approval before sharing private code, artifacts, or branches outside the approved workspace. Submit only work you have permission to share.

## Prepare a change

1. Read the [development rules](AGENTS.md). Agree on expected behavior with the maintainer before changing scope, policy, or evidence.
2. Use synthetic fixtures only. Do not include real account records, credentials, raw logs, or browser traces. Follow the [security policy](SECURITY.md) before sharing vulnerability details.
3. Keep the change focused. Update the guide, example, and contract when public behavior changes.
4. Record the tested revision, exact checks, results, and omitted checks. Separate observations from models and assumptions.

## Run the right checks

Use Node and pnpm from [`package.json`](package.json). For a focused policy example change, run these from the workspace root:

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run packages/policy/test/policy-examples.test.ts
```

For a full workspace check, use Linux x64. Run `pnpm build` and `pnpm check` before submitting. For CLI package changes also run `pnpm test:compat:offline` on Linux x64 with `strace`.

On Apple Silicon, use focused tests for local development and the [native install check](docs/compatibility.md#run-the-probes) for an approved tarball. Use a Linux x64 runner or CI for the full workspace check. The generic install checker does not replace either platform's release check.

Keep private evidence outside the checkout. Follow the [code of conduct](CODE_OF_CONDUCT.md).

## Review and decision authority

Use the approved repository review process. Explain the change, why it is needed, what the checks show, and what remains uncertain. The maintainer decides what to merge. Record changes to scope, data handling, or supported claims with the [decision owner](docs/decisions.md#independent-decisions). Ask the project owner to review unresolved process concerns.

The release reviewer checks the exact candidate. The project owner reviews it personally and alone authorizes and carries out release. A release review cannot approve an organization's cutoff, account changes, or disclosure. An install, merge, or passed check does not authorize publication. Do not bypass a missing or failed [release check](docs/compatibility.md#release-verification).

## License and notices

Conner Alegre owns the source copyright. LatchMap uses [Apache-2.0](LICENSE). Retain applicable dependency and asset notices in distributions. See [project decisions](docs/decisions.md#project-decisions) and [pinned components and notices](docs/compatibility.md#pinned-components). The license does not authorize anyone to release on behalf of the project.
