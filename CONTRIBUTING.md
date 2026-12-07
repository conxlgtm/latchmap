# Contributing to LatchMap

LatchMap is private. Get the project owner's approval before sharing code, artifacts, or branches outside the approved workspace. Submit only work you have permission to share.

## Prepare a change

1. Read the [development rules](AGENTS.md). Agree on expected behavior with the maintainer before changing scope, policy, or evidence.
2. Use synthetic fixtures only. Do not include real account records, credentials, raw logs, or browser traces. Follow the [security policy](SECURITY.md) before sharing vulnerability details.
3. Keep the change focused. Update the guide, example, and contract when public behavior changes.
4. Record the tested revision, exact checks, results, and omitted checks. Separate observations from models and assumptions.

Use Node and pnpm from [`package.json`](package.json). For a focused policy example change, run these from the workspace root:

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run packages/policy/test/policy-examples.test.ts
```

For other changes, select checks for the affected behavior and callers. See [setup downloads and probe requirements](docs/compatibility.md#setup-downloads). Keep private evidence outside the checkout. Follow the [code of conduct](CODE_OF_CONDUCT.md) in all project work.

## Review and decision authority

Use the approved repository review process. Explain the change, why it is needed, what the checks show, and what remains uncertain. The maintainer decides what to merge. Record changes to scope, data handling, or supported claims with the [decision owner](docs/decisions.md#independent-decisions). Ask the project owner to review unresolved process concerns.

The maintainer and release reviewer assess whether a tested package meets the release requirements. Only the project owner can authorize release. A release review cannot approve an organization's cutoff, account changes, or disclosure. An install, merge, or passed check does not authorize publication. Do not bypass a missing or failed [release check](docs/compatibility.md#release-verification).

## License and notices

The root package is private. The CLI is `UNLICENSED`, and LatchMap has no source license. These rules do not grant a license, require a rights transfer, or authorize publication. Before release, the maintainer must confirm contributor rights, adopt a source license, review dependency and asset notices, and approve the distribution name and contents. See [project decisions](docs/decisions.md#project-decisions) and [pinned components and notices](docs/compatibility.md#pinned-components).
