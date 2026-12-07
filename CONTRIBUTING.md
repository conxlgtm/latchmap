# Contributing to LatchMap

LatchMap is a private project. Ask the project owner for approval before sharing code, artifacts, or a branch outside the approved workspace. Do not submit work you lack permission to share.

## Prepare a change

1. Read the [development rules](AGENTS.md). For a change to scope, policy, or evidence, agree on the expected behavior with the maintainer first.
2. Use synthetic fixtures only. Do not include real account records, credentials, raw logs, or browser traces. Report security problems through the [private reporting process](SECURITY.md).
3. Keep the change focused. Update the relevant guide, example, and contract together when public behavior changes.
4. Include the tested revision, exact checks and results, and any checks you did not run. Distinguish an observed result from a model or assumption.

Use Node and pnpm from [`package.json`](package.json). For a focused policy example change, run these from the workspace root:

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run packages/policy/test/policy-examples.test.ts
```

For other changes, select checks for the affected behavior and callers. See [setup downloads and probe requirements](docs/compatibility.md#setup-downloads). Keep private evidence outside the checkout. Follow the [code of conduct](CODE_OF_CONDUCT.md) in all project work.

## Review and decision authority

Send the proposed change through the approved repository review process. Explain what changes, why, what the checks show, and what remains uncertain. The maintainer decides what to merge. Record decisions that change project scope, data handling, or supported claims with the relevant [decision owner](docs/decisions.md#independent-decisions). Ask the project owner to review unresolved process concerns.

The maintainer and release reviewer decide whether a tested package can ship. They cannot approve an organization's cutoff, account changes, or disclosure. An install, merge, or passed check does not authorize publication. Follow the [release verification requirements](docs/compatibility.md#release-verification) without bypassing a missing or failed check.

## License and notices

The root package remains private. The CLI package is marked `UNLICENSED`, and the project has not adopted a source license. These contribution rules do not grant a license, require a rights transfer, or authorize publication. Before release, the maintainer must confirm contributor rights, adopt a source license, review required dependency and asset notices, and approve the distribution name and package contents. See [open project decisions](docs/decisions.md#project-decisions) and [pinned components and notices](docs/compatibility.md#pinned-components).
