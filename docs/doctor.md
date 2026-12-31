# Could you tell which passkey someone used?

A person has passkeys P and Q. Yesterday’s login record gives the account, time and outcome. Which passkey did they use? Both fit. Adding a credential column gives the service somewhere to put the answer. Only a separate observation can tell you which passkey it actually used.

## Try the offline example

Doctor is in this development build. The published 1.1.0 package predates it. Both builds still report 1.1.0. Check for `doctor --help` on the launcher you plan to use.

From the checkout with the pinned tools and dependencies installed, run the following. With no input, Doctor reads no project files.

```sh
pnpm build
pnpm --silent latchmap doctor --format terminal
pnpm --silent latchmap doctor --example after --format terminal --detail
```

Look for `event-link`. It changes from `not-seen` to `present`. The second schema has a credential field on the same row as the account, time and outcome. The second callback reads the credential identifier and user verification (UV) flag, then discards both values. No event was saved. The two examples use the same parsers as your files.

The rest of this guide uses `latchmap` for the trusted launcher. With a private install of this build, use its `node_modules/.bin/latchmap`. From the checkout root, you can define this function for the current shell instead.

```sh
LATCHMAP_MAIN="$PWD/packages/cli/dist/main.js"
latchmap() { node "$LATCHMAP_MAIN" "$@"; }
latchmap doctor --help
```

You can also open the checkout’s `demo/index.html` from disk. Its final test event is a separate illustration.

## Check my implementation

First make a sanitized, non-executable, owner-only copy of your **server** module named `auth.ts`. Work in a new private directory outside the project and outside your coding assistant’s reach. Leave the originals alone. Remove secrets, identifiers, user records and logs. Use neutral aliases such as `auth` and `db` because they appear in the report.

```sh
latchmap doctor --source auth=auth.ts --format terminal
```

A browser plugin or a file that just re-exports a function cannot show the verification path. Choose the file with the actual call. For example, a named import of the server plugin used directly in `betterAuth({ plugins: [passkey()] })` is supported. With `passkey({ ...options })` the hook stays unknown. See [server syntax and supported versions](doctor-js.md). `--profile better-auth` adds advice for that framework. It does not detect the installed version.

If you have a private copy of schema-only PostgreSQL declarations, add it. Do not pass a database export, migration containing data or live rows.

```sh
latchmap doctor --source auth=auth.ts --source db=auth.sql --format terminal --detail
```

A SQL file alone also works. Start with a [supported login or credential table](doctor-sql.md). A field on a different table cannot fill in missing information. Pick one application and one final schema for each run. A matching name across files does not prove that a handler writes to a table.

For [Supabase Auth or Keycloak](doctor-providers.md), pair `--profile` with `--settings` and a private summary of reviewed settings. Optionally include SQL. Use `null` for unknown values. These declarations cannot satisfy a source check. Never pass the provider configuration itself.

## Read a finding

`present` means the selected source contains the named pattern, or that an operator declared the setting. `not-seen` means the relevant construct was readable and lacked that pattern. `not-checked` means the input family or subject was missing. `unknown` flags an ambiguous or unsupported case. `conflict` flags incompatible declarations. Select a smaller scope or review the source manually when an answer is uncertain.

| Check | What to inspect |
| --- | --- |
| `server-passkey`, `auth-hook` | A server plugin or verifier call, then a Better Auth authentication hook. Registration and an empty function have different meanings. |
| `credential-use`, `uv-use` | Direct reads of the result fields. A read can happen without a successful login. |
| `credential-binding`, `algorithm-field` | Account and credential columns together, and a separate integer algorithm field. Check actual joins and algorithm provenance. |
| `event-link` | Account, credential, time and outcome in one event declaration. |
| `event-uv`, `event-scope` | A Boolean verification result, or both RP and environment, on that same linked event. |
| `weak-markers` | A counter or timestamp is informational. It cannot establish which passkey produced a particular assertion. |

Use `--format terminal --detail` for every check, location and follow-up. A location starts at line and column 1 and ends just past the matched text. Columns count UTF-16 units. A missing member points to the enclosing declaration. Doctor never executes the selected code, follows imports, loads application configuration, connects to a service or edits a file.

## Catch a regression in CI

Use only approved, sanitized fixtures in CI. Keep full output in the private job workspace and share only the exit status. The following exercise uses the trusted installed launcher from **this build** and its bundled synthetic copies. It expects the first check to fail for a specific reason. A missing executable or malformed input will stop the job.

```sh
(
  set -eu
  umask 077
  work=$(mktemp -d)
  work=$(cd -P "$work" && pwd -P)
  latchmap examples --out "$work/examples"
  ex="$work/examples/doctor"
  cp "$ex/before.sql.txt" "$work/before.sql"
  cp "$ex/after.sql.txt" "$work/after.sql"
  cp "$ex/after.ts.txt" "$work/auth.ts"
  rc=0
  latchmap doctor --source "db=$work/before.sql" --require event-link \
    --out "$work/before.json" || rc=$?
  test "$rc" -eq 1
  latchmap doctor --source "db=$work/after.sql" --source "auth=$work/auth.ts" \
    --require event-link --require event-uv --out "$work/review.json"
  test -s "$work/review.json"
)
```

For a real regression check, keep the requirements fixed and run the second command against each new approved revision. No checks are required by default. Repeat `--require` once per desired structural ID from the table except `weak-markers`. A required pattern passes only when present. Missing inputs for that pattern, unresolved code and conflicts fail it. You need at least one source. Examples and settings alone cannot be gated.

| Exit | Meaning |
| --- | --- |
| 0 | Finished. Only explicit requirements affect the gate. Runtime is still unverified. |
| 1 | Finished with unmet requirements. Read `gate.unmet` and the corresponding checks. |
| 2 | Invalid invocation, input or file selection. Check the sanitized diagnostic. |
| 3 | Resource or system error. There is no partial success. |
| 130 | Interrupted. |

Pipes and `--out NEW_PATH` default to JSON. A terminal defaults to text. Use `--no-color` with terminal format. Output files are private and never overwrite. See the [result schema](../schemas/v1/doctor-result.schema.json) and [settings schema](../schemas/v1/doctor-settings.schema.json). Results always include the ten source checks, any separate provider checks, five follow-ups and a gate. They omit source names, content, hashes and wall-clock times. Retain your own approved revision and tool identity if you need to reproduce a run. A Doctor result is neither an inventory nor a saved assessment.

### Selection limits

Use up to 64 distinct source files. Split `ALIAS=PATH` at the first equals sign. Aliases accept 1–96 ASCII letters, digits, underscores or hyphens. Select `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` or `.sql`. Use regular files without links or traversal and at most 32 path components. Each source is limited to 2 MiB and settings to 16 KiB. The combined limit is 16 MiB. An owner-only [limits file](file-contracts.md) can lower `maxInputBytes` per file, `maxInventoryBytes` across files, `maxDepth` for JSON and `maxOutputBytes` for the report.

Each file permits 1,024 parser results. JS and TS allow 100,000 nodes and depth 256. SQL allows 100,000 tokens and depth 128. A run permits 4,096 observations and 1,024 SQL changes. Narrow the selection if you reach a limit.

## Verify what actually happened

1. In an isolated fixture, give one synthetic account P and Q and a second account a different passkey. Sign in with Q. Check the exact credential, owner, relying party (RP), environment, time, verifier outcome and UV flag. Use approved internal references. Never log whole assertions, credentials, tokens or sessions.
2. Compare a failed assertion, verified assertion followed by failed session creation, and successful retry. Inspect the record after commit. Verify that rollback and retry cannot look like two completed sign-ins.
3. Advance the fixture clock across the retention boundary. Check what can still be read, when recording began and which history is missing. A new field cannot fill in the past.
4. Reconcile a roster including dormant accounts and people with no passkeys. Check independent alternatives and recovery separately. Availability, eligibility and completed recovery answer different questions.
5. Map authorized observations using the [export guide](organization-export.md). In the [worked example for F](pilots/supabase.md#map-one-successful-sign-in-for-f), a verified assertion, UV, phishing resistance and reachability together reduce modeled direct losses from four to three without changing the nine stored passkeys. G already has another sign-in method.

Run `latchmap validate --input inventory.json` and then `latchmap assess --inventory inventory.json --policy policy.json` only with prepared private inputs. For a known authorized alias, see [private account inspection](first-assessment.md#inspect-one-synthetic-account). For a complete synthetic rehearsal, start with the [first assessment](first-assessment.md).
