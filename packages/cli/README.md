# LatchMap

**Rehearse a passkey migration without changing production.**

LatchMap runs offline. Give it a local inventory, sign-in evidence, and a proposed policy. It counts confirmed and possible direct sign-in losses, checks recovery eligibility, and shows which records are missing.

## Try it with your coding agent

Use the exact tested runtime, Node.js 26.14.0, with its bundled npm. The CLI targets Linux x64 and native Apple Silicon macOS. On macOS, use local APFS with ownership enforced and no ACL grants at private boundaries. Windows is unsupported.

### Install from an approved local tarball

Set `TARBALL` to the absolute path of your approved 1.0.0 tarball. Run this in a POSIX shell with a supported local filesystem:

```sh
TARBALL='/path/to/approved-cli.tgz'
umask 077
install_dir=$(mktemp -d) &&
  cd -P "$install_dir" &&
  npm install --offline --omit=dev --ignore-scripts --no-audit --no-fund "$TARBALL" &&
  ./node_modules/.bin/latchmap --version
```

No clone, global install, database, or provider credentials are needed. Use the registry instead only if you confirm that `@latchmap/cli@1.0.0` is available there. In that case, run these commands in a fresh empty directory:

```sh
npm install --omit=dev --ignore-scripts --no-audit --no-fund @latchmap/cli@1.0.0 &&
  ./node_modules/.bin/latchmap --version
```

### Run the synthetic example

Start the agent in the install directory. Give it this prompt:

```text
Read node_modules/@latchmap/cli/dist/skills/latchmap/SKILL.md.
Run the bundled Supabase demo with sample data only and save the HTML report.

If we retired ES256, how many accounts would lose direct sign-in?
How many of those could recover? What should we check before rollout?
Show the command and report path. If the run fails, tell me where it stopped.
```

Without an agent, run the exact commands in the [bundled skill](./dist/skills/latchmap/SKILL.md#run-the-supabase-demo).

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

The guides above ship with the CLI. When the repository is public, use [GitHub Issues](https://github.com/conxlgtm/latchmap/issues) for questions with synthetic examples. Use [private vulnerability reporting](https://github.com/conxlgtm/latchmap/security/advisories/new) once it is enabled. Do not post private records or vulnerability details in an issue.
