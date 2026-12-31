# LatchMap

**Could your sign-in records tell two passkeys apart?**

This development package includes [Doctor](dist/docs/doctor.md). The public npm version 1.1.0 predates Doctor. Confirm the selected local build with `./node_modules/.bin/latchmap doctor --help`. With that build installed, try the following synthetic exercise.

```sh
./node_modules/.bin/latchmap doctor --format terminal
./node_modules/.bin/latchmap doctor --example after --format terminal
```

The updated handler reads two fields but saves nothing. The schema has room for the answer. Test a completed sign-in separately. For your own server, follow the [private copy instructions](dist/docs/doctor.md#check-my-implementation).

## Rehearse a passkey migration

LatchMap runs offline. Give it a local inventory, sign-in evidence, and a proposed policy. It counts confirmed and possible direct sign-in losses, checks recovery eligibility, and shows which records are missing.

[Compare two January 2028 passkey cutoffs](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/orchard.md) on eight synthetic accounts. Orchard requires LatchMap 1.1.0. Check the installed version with `./node_modules/.bin/latchmap --version`.

## Quickstart

Use Node.js 26.14.0 on Linux x64 or native Apple Silicon macOS. On macOS, use local APFS with ownership enabled. Windows is unsupported.

In an empty directory, install LatchMap and run the bundled assessment:

```sh
npm install --prefix "$PWD" --ignore-scripts @latchmap/cli@1.1.0 &&
  ./node_modules/.bin/latchmap assess --example supabase \
    --policy node_modules/@latchmap/cli/dist/examples/cutoff.json \
    --format terminal
```

The sample reports four confirmed direct sign-in losses out of seven synthetic accounts. Two of those four have an eligible recovery method.

**No bulk contact list.** LatchMap reports counts and can [inspect one known account alias privately](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/first-assessment.md#inspect-one-synthetic-account). The names in the [interactive demo](https://conxlgtm.github.io/latchmap/) are synthetic.

## Use with your coding agent

Start the agent in the install directory and give it this prompt:

```text
Read node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md.
Use this local CLI to run the bundled Supabase demo offline. Use only
synthetic data. If we refused ES256, how many accounts would lose
direct sign-in and how many of those have eligible recovery? Show me
the command and HTML report path. If the run fails, say where it stopped.
```

To save HTML without an agent, run the demo recipe in the same `SKILL.md`. To install the skill for reuse in Codex, see [Use with your coding agent](https://github.com/conxlgtm/latchmap#use-with-your-coding-agent).

The guides ship under `node_modules/@latchmap/cli/dist/docs` for offline reading. To print a report, see the [print options](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/file-contracts.md#view-or-share-the-html-report).

## Worked example

The synthetic Supabase example has seven accounts and nine passkeys. ES256 retirement is hypothetical.

| How the team builds its list | Accounts |
| --- | --- |
| Find accounts with only ES256 passkeys | B, C, E, G |
| Check who would lose direct sign-in | B, C, E, F |
| Verify F's replacement and check again | B, C, E |

The second row needs evidence beyond the export. G has another way to sign in. F has a replacement on file without a qualifying sign-in. One qualifying sign-in changes the result without adding a passkey.

With the enriched records, confirmed direct sign-in drops from six accounts to two. Of the four new losses, two have eligible recovery, one has no eligible path, and one has unknown recovery. This excludes the account that already had no eligible path. See the [first assessment](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/first-assessment.md) for the evidence behind those counts.

[Run all three evidence stages](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/pilots/supabase.md#read-the-example-first) with the copied examples. For your own hypothetical date, [isolate the refusal](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/policy.md#choose-a-hypothetical-cutoff).

## Could we answer this for our own users?

Start with the [minimum inventory fields](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/organization-export.md#map-what-you-can-support) and [Supabase mapping](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/pilots/supabase.md#export-from-an-authorized-copy). The Supabase helper reads an approved local copy for one pinned Auth version. It is not part of the installed CLI.

LatchMap reads local metadata. It does not contact providers or change account access. Keep real exports, full reports, traces, and diagnostics in an operator environment the agent's shell cannot read. Share only an approved aggregate. Running the CLI offline does not keep the agent's transcript local.

When running CI, [read the decision even after exit 0](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/file-contracts.md#why-can-a-check-pass-with-insufficient-evidence). A passing loss limit can leave recovery unresolved.

See the [file and result reference](https://github.com/conxlgtm/latchmap/blob/v1.1.0/docs/file-contracts.md). Do not use an old report to answer a failed run. A report does not authorize a cutoff.

## Get help

Use [GitHub Issues](https://github.com/conxlgtm/latchmap/issues) for questions with synthetic examples. Use [private vulnerability reporting](https://github.com/conxlgtm/latchmap/security/advisories/new) for vulnerabilities. Do not post private records or vulnerability details in an issue.
