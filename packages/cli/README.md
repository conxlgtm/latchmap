# LatchMap

**Which passkey did your user sign in with?**

River has two passkeys. Yesterday’s sign-in succeeded. Could your records tell you which one was used?

**[Try the interactive example](https://conxlgtm.github.io/latchmap/#check)** · No install, account or upload required.

Doctor checks selected server code and PostgreSQL table definitions for the evidence your app could record. Already have sign-in records? [Rehearse a migration](#rehearse-a-migration).

## Quickstart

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

Use [Linux x64 or native Apple Silicon macOS](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/compatibility.md) with local storage. On macOS, use APFS with ownership enabled. Windows is unsupported and WSL is unverified. If setup is blocked, the browser example includes both results.

## Use my own files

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

[Check both files, diagnose errors and test each handler in CI](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/doctor.md#check-my-implementation). A passing check only describes recognized patterns. Runtime writes, history and recovery remain unverified. When finished, remove only the temporary files and directories you created.

## Rehearse a migration

LatchMap runs offline. Give it a local inventory, sign-in evidence, and a proposed policy. It counts confirmed and possible direct sign-in losses, checks recovery eligibility, and shows which records are missing.

[Compare two January 2028 passkey cutoffs](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/orchard.md) on eight synthetic accounts. Orchard requires LatchMap 1.1.0 or later. Check the installed version with `./node_modules/.bin/latchmap --version`.

In an empty trusted directory, run the seven-account Supabase example with Node.js 26.14.0 and npm.

```sh
npm install --prefix "$PWD" --ignore-scripts --no-audit --no-fund @latchmap/cli@1.2.0 &&
  ./node_modules/.bin/latchmap assess --example supabase \
    --policy node_modules/@latchmap/cli/dist/examples/cutoff.json \
    --format terminal
```

Four accounts lose direct sign-in. Two of those four have an eligible recovery method.

**No bulk contact list.** LatchMap reports counts and can [inspect one known account alias privately](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/first-assessment.md#inspect-one-synthetic-account). The names in the [interactive demo](https://conxlgtm.github.io/latchmap/#enriched) are synthetic.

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

For the migration exercise, ask the agent to follow the [bundled skill](https://github.com/conxlgtm/latchmap/blob/v1.2.0/skills/latchmap/SKILL.md#run-the-supabase-demo) with the same launcher and save the synthetic Supabase HTML report. The installed file is `node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md`. Run private assessments outside the agent’s reach and share only a reviewed aggregate. Agent transcripts can leave your machine.

The guides ship under `node_modules/@latchmap/cli/dist/docs` for offline reading. To print a report, see the [print options](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/file-contracts.md#view-or-share-the-html-report).

## Worked example

The synthetic Supabase example has seven accounts and nine passkeys. ES256 retirement is hypothetical.

| How the team builds its list | Accounts |
| --- | --- |
| Find accounts with only ES256 passkeys | B, C, E, G |
| Check who would lose direct sign-in | B, C, E, F |
| Verify F's replacement and check again | B, C, E |

The second row needs evidence beyond the export. G has another way to sign in. F has a replacement on file without a qualifying sign-in. One qualifying sign-in changes the result without adding a passkey.

With the enriched records, confirmed direct sign-in drops from six accounts to two. Of the four new losses, two have eligible recovery, one has no eligible path, and one has unknown recovery. This excludes the account that already had no eligible path. See the [first assessment](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/first-assessment.md) for the evidence behind those counts.

[Run all three evidence stages](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/pilots/supabase.md#read-the-example-first) with the copied examples. For your own hypothetical date, [isolate the refusal](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/policy.md#choose-a-hypothetical-cutoff).

## Could we answer this for our own users?

Start with the [minimum inventory fields](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/organization-export.md#map-what-you-can-support) and [Supabase mapping](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/pilots/supabase.md#export-from-an-authorized-copy). The Supabase helper reads an approved local copy for one pinned Auth version. It is not part of the installed CLI.

LatchMap reads local metadata. It does not contact providers or change account access. Keep real exports, full reports, traces, and diagnostics in an operator environment the agent's shell cannot read. Share only an approved aggregate. Running the CLI offline does not keep the agent's transcript local.

When running CI, [read the decision even after exit 0](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/file-contracts.md#why-can-a-check-pass-with-insufficient-evidence). A passing loss limit can leave recovery unresolved.

See the [file and result reference](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/file-contracts.md). Do not use an old report to answer a failed run. A report does not authorize a cutoff.

## Get help

Use [GitHub Issues](https://github.com/conxlgtm/latchmap/issues) for questions with synthetic examples. Use [private vulnerability reporting](https://github.com/conxlgtm/latchmap/security/advisories/new) for vulnerabilities. Do not post private records or vulnerability details in an issue.
