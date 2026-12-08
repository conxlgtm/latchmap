# LatchMap

**Rehearse a passkey migration without changing production.**

LatchMap runs offline. Give it a local inventory, sign-in evidence, and a proposed policy. It counts confirmed and possible direct sign-in losses, checks recovery eligibility, and shows which records are missing.

## Quickstart

Use Node.js 26.14.0 on Linux x64 or native Apple Silicon macOS. On macOS, use local APFS with ownership enabled. Windows is unsupported.

In an empty directory, install LatchMap and run the bundled assessment:

```sh
npm install --ignore-scripts @latchmap/cli@1.0.0 &&
  ./node_modules/.bin/latchmap assess --example supabase \
    --policy node_modules/@latchmap/cli/dist/examples/cutoff.json \
    --format terminal
```

The sample reports four confirmed direct sign-in losses out of seven synthetic accounts. Two of those four have an eligible recovery method.

**No bulk contact list.** LatchMap reports counts and can [inspect one known account alias privately](./dist/docs/first-assessment.md#inspect-one-synthetic-account). The names in the demo are synthetic. The CLI does not export a list of affected accounts.

## Use with your coding agent

Start the agent in the install directory and give it this prompt:

```text
Read node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md.
Run the bundled Supabase demo with sample data only and save the HTML report.

If we retired ES256, how many accounts would lose direct sign-in?
How many of those could recover? What should we check before rollout?
Show the command and report path. If the run fails, tell me where it stopped.
```

To save HTML without an agent, follow the [bundled skill](./dist/skills/latchmap/SKILL.md#run-the-supabase-demo).

Open the HTML to review the assessment. See the [print options](./dist/docs/file-contracts.md#view-or-share-the-html-report) for a short PDF or the full technical report. Keep both private.

## Worked example

The synthetic Supabase example has seven accounts and nine passkeys. ES256 retirement is hypothetical.

| How the team builds its list | Accounts |
| --- | --- |
| Find accounts with only ES256 passkeys | B, C, E, G |
| Check who would lose direct sign-in | B, C, E, F |
| Verify F's replacement and check again | B, C, E |

The second row needs evidence beyond the export. G has another way to sign in. F has a replacement on file without a qualifying sign-in. One qualifying sign-in changes the result without adding a passkey.

With the enriched records, confirmed direct sign-in drops from six accounts to two. Of the four new losses, two have eligible recovery, one has no eligible path, and one has unknown recovery. This excludes the account that already had no eligible path. See the [first assessment](./dist/docs/first-assessment.md) for the counts and their evidence.

[Run all three evidence stages](./dist/docs/pilots/supabase.md#read-the-example-first) with the copied examples. For your own hypothetical date, [isolate the refusal](./dist/docs/policy.md#choose-a-hypothetical-cutoff).

## Could we answer this for our own users?

Start with the [minimum inventory fields](./dist/docs/organization-export.md#map-what-you-can-support), the [Supabase example mapping](./dist/docs/pilots/supabase.md#export-from-an-authorized-copy), and the [partial export guide](./dist/docs/organization-export.md#map-a-partial-provider-export). The Supabase helper reads an approved local copy for one pinned Auth version. It is not part of the installed CLI.

LatchMap reads local metadata. It does not contact providers or change account access. Keep real exports, full reports, traces, and diagnostics in an operator environment the agent's shell cannot read. Share only an approved aggregate. Running the CLI offline does not keep the agent's transcript local.

See the [file and result reference](./dist/docs/file-contracts.md). Do not use an old report to answer a failed run. A report does not authorize a cutoff.

## Get help

Use [GitHub Issues](https://github.com/conxlgtm/latchmap/issues) for questions with synthetic examples. Use [private vulnerability reporting](https://github.com/conxlgtm/latchmap/security/advisories/new) for vulnerabilities. Do not post private records or vulnerability details in an issue.
