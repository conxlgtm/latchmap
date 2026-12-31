# Can this table tell two passkeys apart?

Suppose an account has passkeys P and Q. An event with the account, time and outcome looks the same whichever passkey the person used. A credential reference on that event gives the application a place to record the difference.

Start with the [two synthetic examples](doctor.md#try-the-offline-example). To try changing just one column, [select a trusted local launcher](doctor.md#use-my-own-files). In the same shell, run this synthetic example. No database is involved.

```sh
(
  set -eu
  umask 077
  dir=$(mktemp -d)
  dir=$(cd -P "$dir" && pwd -P)
  trap 'rm -f "$dir/login.sql" && rmdir "$dir"' EXIT
  cat > "$dir/login.sql" <<'SQL'
CREATE TABLE login_event (
  account_ref uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  outcome text NOT NULL
);
SQL
  "${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --source "db=$dir/login.sql" --format terminal --detail
)
```

Expect `event-link` to say **Not seen** (`not-seen` in JSON). The location points at the table. There is no credential column to point at. Add this line after `account_ref` in the example and run it again.

```sql
  credential_ref uuid NOT NULL,
```

Now `event-link` says **Found** (`present` in JSON). The location points at the new column. A CI check with `--require event-link` can catch its removal. It cannot tell you whether a successful sign-in writes the correct credential reference, whether the transaction commits or how long the event survives.

Before using your own files, make a private, owner-only copy that contains just the approved table declarations. Leave out records, exports, secrets and application settings. Doctor rejects recognizable data statements such as `COPY`, `SELECT` and `INSERT`. It also rejects `CREATE RULE` because rules can contain data commands. The parser cannot certify that a file contains no sensitive content.

## Which names and types does Doctor recognize?

Select plain PostgreSQL `CREATE TABLE` statements. Doctor uses [PostgreSQL identifier rules](https://www.postgresql.org/docs/current/sql-syntax-lexical.html) for the supported forms. Unquoted `Login_Event` matches `login_event`. Quoted `"Login_Event"` does not. Write `"userId"` with quotes to keep its case. Doctor keeps schema names separate and doesn't resolve a search path.

| Subject | Table names |
| --- | --- |
| Credential | `passkey`, `passkeys`, `webauthn_credentials` |
| Authentication event | `login_event`, `login_events`, `passkey_authentication_events`, `webauthn_assertions` |

| Role | Column names | Accepted types |
| --- | --- | --- |
| Account | `account_ref`, `account_id`, `user_id`, `"userId"` | Reference |
| Credential | `credential_ref`, `credential_id`, `"credentialID"` | Reference or `bytea` |
| Credential row on an event | `passkey_id` | Reference |
| Event time | `occurred_at`, `verified_at`, `event_at` | Timestamp |
| Outcome | `outcome` | Text or Boolean |
| Outcome flag | `success`, `verified` | Boolean |
| User verification (UV) result | `user_verified`, `uv_verified`, `"userVerified"` | Boolean |
| Relying party (RP) | `rp_ref`, `rp_id` | Reference |
| Environment | `environment_ref`, `environment_id` | Reference |
| Stored algorithm | `cose_alg`, `algorithm_id`, `cose_algorithm` | Integer |
| Counter | `counter`, `sign_count` | Integer |
| Activity marker | `last_used_at`, `updated_at` | Timestamp |

Doctor accepts these [PostgreSQL types](https://www.postgresql.org/docs/current/datatype.html).

- **Reference** accepts text, UUID or an integer.
- **Text** accepts `text`, `varchar` and `character varying`, including positive literal widths for varying strings.
- **Integer** accepts `smallint`, `integer`, `bigint`, `int`, `int2`, `int4` and `int8`.
- **Timestamp** accepts `timestamp` with or without a time zone and `timestamptz`, with optional precision from 0 to 6.
- **Boolean** accepts `boolean` and `bool`.

A column with a candidate name and an unsupported type, such as `user_verified text`, makes that check `unknown`. A custom table such as `CREATE TABLE activity (account_ref uuid, credential_ref uuid)` is outside this vocabulary. Review its mapping by hand. Don't rename production fields to pass a check.

## How should I read the result?

- **Credential binding** needs account and credential columns on one credential table. Check ownership, uniqueness and coverage independently. The algorithm field is a separate check. Verify its source and key parameters. A public key or an allowed algorithm list cannot replace that field.
- **Event link** needs the account, credential, time and outcome together on one event table. Verify any `passkey_id` join against the right credential row. A row ID and a WebAuthn credential ID can differ.
- **Event UV and scope** need the full link on the same table. If the reason is `missing-credential`, the event needs a credential reference. The UV or scope fields might already be there. UV also needs a Boolean result. Keep an unknown value distinct from false. Scope needs both RP and environment. Check what those values mean before joining records.
- **Weak markers** identify counters or activity timestamps on credential tables. Neither tells you which credential succeeded in a specific sign-in.

Doctor recognizes simple nullable columns, inline or table primary keys, simple inline references and a limited set of defaults. It doesn't run SQL. It can't infer the deployed schema from migration order. A relevant `ALTER`, `DROP`, rename, conditional definition, inherited table, `LIKE`, generated column or dynamic SQL can leave a result `unknown`. If one file declares `user_verified` and another drops it, the event link can still be clear while UV stays unknown. Use `--detail` to see both locations. They identify the statements, not which one took effect last. Doctor skips simple `BEGIN` and `COMMIT` delimiters and ordinary index declarations. A statement it cannot identify can affect any table in the selection. Select one final declaration when possible.

Doctor never combines columns from different tables. Different answers from separate tables make the check `unknown`. Incompatible definitions for one relation give `conflict`. An unselected event table leaves event checks `not-checked`.

After checking the structure, use two synthetic passkeys on one account and a second account as a control. Confirm that each committed sign-in maps to the intended account, credential, RP and environment. Test failures, retries and rollbacks separately. Keep raw credential IDs out of logs.
