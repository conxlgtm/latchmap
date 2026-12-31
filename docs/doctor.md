# Which passkey did your user sign in with?

River has passkeys P and Q. Yesterday’s sign-in succeeded. A record of the account, time and outcome fits either passkey. [Try the interactive example](https://conxlgtm.github.io/latchmap/#check) to see what would settle the question. It works without Node, a checkout or an account.

## Try the offline example

Use Node.js 26.14.0 with its bundled npm in a clean directory outside your project. npm may download and cache the CLI. Doctor runs locally and opens no project files for this synthetic example.

```sh
npx --yes --ignore-scripts @latchmap/cli@1.2.0 doctor --format terminal
```

Look for **Credential reference on the login event**. It says **Not seen**. Now try the updated schema.

```sh
npx --yes --ignore-scripts @latchmap/cli@1.2.0 doctor --example after --format terminal
```

**Found** means the schema has a place for the answer. Yesterday’s record still has no value. The updated handler reads the credential ID and user verification (UV) flag, then discards both. The browser’s sign-in with Q is a separate test event. Runtime writes remain unverified.

## Use my own files

Choose one server file that verifies a sign-in or one PostgreSQL definition for login events. If you can’t inspect either, install below and [practice with the bundled copies](#compare-the-same-checks-on-both-examples).

Use Linux x64 or native Apple Silicon macOS with local APFS ownership enabled. Native Windows is unsupported and WSL is unverified. If you can’t install the CLI, use the [browser exercise](https://conxlgtm.github.io/latchmap/#check) and see [compatibility](https://github.com/conxlgtm/latchmap/blob/v1.2.0/docs/compatibility.md).

In a trusted POSIX shell, install once for this session. This keeps npm away from your project and your private file paths. For **offline setup**, add `--offline` after `--ignore-scripts` and replace `@latchmap/cli@1.2.0` in the install line with the quoted absolute path of your approved archive.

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

If any step fails, **stop**. Keep the temporary installation for this session. Use the quoted launcher below in the same shell. If you see `INVALID_ARGUMENTS`, check `"$LATCHMAP_CLI" --version` and `"$LATCHMAP_CLI" doctor --help`. The 1.1.0 package has no Doctor command. When finished, remove only the disposable copies and installation you created.

## Check my implementation

Work from an approved, sanitized copy in a separate owner-only folder outside the project and your coding assistant’s reach. Keep results there too. Leave the original alone. Exclude secrets, real identifiers, assertions, sessions, user records, logs, configuration files and database dumps. Use neutral aliases like `auth` and `db` because they appear in results.

From that folder **choose one** of these commands. Pass private paths only to your installed launcher.

**Server code.** With a copy named `auth.ts`, look for a verifier call and which fields it reads. The event table stays unchecked.

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source auth=auth.ts --format terminal
```

If Doctor finds no server call, select the module that actually verifies a sign-in. A browser plugin, namespace import or wrapper can hide that call. Compare the [direct named import](doctor-js.md#simplewebauthn) or review it manually. For [Better Auth](doctor-js.md#better-auth), `--profile better-auth` adds guidance. Dynamic configuration can still leave the hook unknown.

**Schema only.** With a copy named `auth.sql`, look for fields that can link a completed sign-in to a specific credential. No server code was checked. Start with a [supported table](doctor-sql.md).

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source db=auth.sql --format terminal
```

**Both files.** Select one application and its final schema. You can see the source locations side by side. A matching name cannot tell you whether this handler writes to that table.

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source auth=auth.ts --source db=auth.sql --format terminal --detail
```

For `DOCTOR_PRIVATE`, a link, ownership or ACL error, check the [filesystem requirements](file-contracts.md#command-line-files). Use a fresh physical directory (0700) and owner-only, non-executable regular copies (0600) without links or ACL grants. Do not relax permissions on the originals.

For [Supabase Auth or Keycloak](doctor-providers.md), use a private summary of reviewed settings and optional SQL. Use `null` for unknown values. Operator declarations cannot satisfy a source check.

## Read a finding

The terminal shows **Found** for a source pattern and **Declared** for an operator setting. Both map to `present` in JSON. **Not seen** (`not-seen`) means the pattern or a prerequisite is missing. **Not checked** (`not-checked`) means the input family or subject was missing. **Unknown** flags an ambiguous or unsupported case. **Conflict** flags incompatible declarations. Use `--detail` with terminal output to see the check IDs, reasons and locations.

| Check | What to inspect |
| --- | --- |
| `server-passkey`, `auth-hook` | A server plugin or verifier call, then a Better Auth authentication hook. Registration and an empty function have different meanings. |
| `credential-use`, `uv-use` | Direct reads of the result fields. A read can happen without a successful login. |
| `credential-binding`, `algorithm-field` | Account and credential columns together, and a separate integer algorithm field. Check actual joins and algorithm provenance. |
| `event-link` | Account, credential, time and outcome in one event declaration. |
| `event-uv`, `event-scope` | A Boolean verification result, or both RP and environment, on that same linked event. |
| `weak-markers` | A counter or timestamp is informational. It cannot establish which passkey produced a particular assertion. |

Line and column numbers start at 1. The end position is just past the matched text. Columns count UTF-16 units. A missing member points to the enclosing declaration. Doctor never executes the selected code, follows imports, loads application configuration, connects to a service or edits a file.

## Compare the same checks on both examples

No private files needed. This exercise copies the bundled examples and selects each pair just as you would select your own files. Both runs require a linked event and its UV field.

```sh
(
  set -eu
  umask 077
  : "${LATCHMAP_CLI:?Select the trusted installed launcher}"
  work=$(mktemp -d)
  cd -P "$work"
  "$LATCHMAP_CLI" examples --out "$PWD/examples"
  for stage in before after
  do
    cp "examples/doctor/$stage.sql.txt" "$stage.sql"
    cp "examples/doctor/$stage.ts.txt" "$stage.ts"
    rc=0
    "$LATCHMAP_CLI" doctor --source "auth=$stage.ts" --source "db=$stage.sql" \
      --require event-link --require event-uv --format terminal || rc=$?
    case "$stage" in
      before) test "$rc" -eq 1 ;;
      after) test "$rc" -eq 0 ;;
    esac
  done
)
```

The first run exits 1. Both unmet requirements point to the missing credential reference. The second exits 0, even though the handler still saves neither value. The script stops on an unexpected exit. For automation, also check these JSON fields with `--format json`. Both results must say `runtime: "unverified"`.

| Example | `gate.status` | `gate.unmet` | Reasons for `event-link` and `event-uv`, in order |
| --- | --- | --- | --- |
| Before | `failed` | `["event-link","event-uv"]` | Both `missing-credential` |
| After | `passed` | `[]` | `event-columns`, `uv-column` |

## Catch a regression in CI

Use one job per verification handler and a separate job for the final SQL schema. Set `LATCHMAP_CLI` in each job to the absolute path of the trusted installation. Use only approved, sanitized fixtures. Keep diagnostics and results in the private job workspace.

For example, save the [direct verifier example](doctor-js.md#simplewebauthn) as `primary.ts` and the following unsupported namespace form as `secondary.ts`. Treat both as inert text. Use owner-only copies.

```ts
import * as webauthn from "@simplewebauthn/server";
const v = await webauthn.verifyAuthenticationResponse(options);
```

This loop demonstrates two separate handler checks. It fails on the second. A single call selecting both files can pass because only the first contributed recognized reads.

```sh
(
  set -eu
  : "${LATCHMAP_CLI:?Select the trusted installed launcher}"
  for handler in primary secondary
  do
    "$LATCHMAP_CLI" doctor --source "$handler=$handler.ts" \
      --require credential-use --require uv-use --format json >/dev/null || exit $?
  done
)
```

For the schema job, use a fresh private directory containing `auth.sql`. Save the report only there. Check the exit status before reading the new file.

```sh
(
  set -eu
  "${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source db=auth.sql \
    --require event-link --require event-uv --format json --out schema.json || exit $?
  node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const report = JSON.parse(readFileSync("schema.json", "utf8"));
assert.deepEqual(report.gate, {
  required: ["event-link", "event-uv"], status: "passed", unmet: []
});
assert.equal(report.runtime, "unverified");
JS
)
```

Apply the same status and gate checks to each handler with its own required IDs. A missing input, command error or stale report must fail the job. Use `--require` once per structural ID from the table except `weak-markers`. Only `present` meets a requirement. You need at least one selected source. No checks are required by default.

**What did the selection miss?** A file with no reported location can contain unsupported syntax or a diagnostic without a span. To detect this in JSON, compare the aliases you supplied with the union of `checks[].locations[].alias`. A location can point to a conflict. Even with a location in every file, one of two handlers in the same file can still go unrecognized. Inspect each path manually and [test actual sign-ins](#verify-what-actually-happened).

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

1. In an isolated fixture, give one synthetic account passkeys P and Q and a second account a different passkey. Sign in with P, then with Q. Check the exact credential, owner, relying party (RP), environment, time, verifier outcome and UV flag. Use approved internal references. Never log whole assertions, credentials, tokens or sessions.
2. Compare a failed assertion, verified assertion followed by failed session creation, and successful retry. Inspect the record after commit. Verify that rollback and retry cannot look like two completed sign-ins.
3. Advance the fixture clock across the retention boundary. Check what can still be read, when recording began and which history is missing. A new field cannot fill in the past.
4. Reconcile a roster including dormant accounts and people with no passkeys. Check independent alternatives and recovery separately. Availability, eligibility and completed recovery answer different questions.
5. Map authorized observations using the [export guide](organization-export.md). In the [worked example for F](pilots/supabase.md#map-one-successful-sign-in-for-f), a verified assertion, UV, phishing resistance and reachability together reduce modeled direct losses from four to three without changing the nine stored passkeys. G already has another sign-in method.

When you have verified sign-ins, [see who could lose direct access](https://conxlgtm.github.io/latchmap/#enriched) or run the [first assessment](first-assessment.md). Doctor cannot export affected users or approve a cutoff. For an authorized alias, see [private account inspection](first-assessment.md#inspect-one-synthetic-account).
