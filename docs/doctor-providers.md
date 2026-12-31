# Can my sign-in records tell two passkeys apart?

A Supabase login can name a passkey row even when the transaction later fails. Check where your record comes from before you count it as a completed sign-in.

## Try a synthetic settings check

Start with the [two synthetic examples](doctor.md#try-the-offline-example). To check declared settings, [select a trusted local launcher](doctor.md#use-my-own-files). In the same shell, run this example. It creates a private summary for one synthetic Supabase Auth server.

```sh
(
  set -eu
  umask 077
  scratch=$(mktemp -d)
  cd -P "$scratch"
  cat > supabase.json <<'JSON'
{
  "kind": "doctor-settings",
  "schemaVersion": "1.0",
  "profile": "supabase",
  "version": "2.198.0",
  "postgresAudit": true,
  "externalAudit": null,
  "loginReference": "credential-row",
  "outcomeStage": "pre-commit",
  "eventUv": null
}
JSON
  "${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --profile supabase --settings supabase.json --format terminal --detail
)
```

The summary declares Postgres storage and a link to a credential row. The selected record precedes commit. It cannot establish completion, and the user verification (UV) result is unknown. Test a failed token issuance before you count these events.

## Prepare your own summary

Start a new owner-only file in a private directory outside the checkout and outside your coding agent's reach. Use approved settings you already have. Never supply an application config, realm export, audit row, identifier or secret. Doctor reads only the selected files and makes no connection to a provider.

Use the exact keys shown for one profile. Enter `null` for an unknown setting. Use the **server** version as three numbers separated by dots, each with one to six digits and no leading zeros. Use `null` if the version is unknown or a custom build cannot be matched to a release. A client SDK dependency cannot establish the server version.

| Server reviewed on 31 December 2026 | Synthetic cases | What the declaration cannot establish |
| --- | --- | --- |
| [Supabase Auth 2.198.0](https://github.com/supabase/auth/tree/387e91f37e00b64b9060352988066bbb685f6e45) | Postgres and external stores, row references, attempts, rollback and completion labels | That a link resolves, an event survived commit or a client received a session |
| [Keycloak 26.8.4](https://github.com/keycloak/keycloak/tree/25276dfef2cd63ca74882346ba44a4d90cf31488) | LOGIN selection, expiration, listeners and two WebAuthn policies | Delivery, actual history or the UV flag of any assertion |

Other versions produce four `unknown` findings with reason `unverified-version`. Keep the declared version accurate. Do not change it to make a check pass. Review one flow and one record source at a time.

The JSON result puts these declarations in `providerChecks`. Add `--source db=auth.sql` only for a separate, approved, owner-only copy of schema declarations. The SQL checks remain independent. Settings cannot satisfy `--require`, prove that instrumentation runs or supply evidence for an assessment.

## Supabase Auth

| Field | How to fill it in |
| --- | --- |
| `postgresAudit` | Use the Boolean value of **Write audit logs to the database**. In a self-hosted deployment, check whether Postgres audit writes are disabled. |
| `externalAudit` | Record whether a separate external audit destination is configured. Delivery and retention need separate tests. |
| `loginReference` | Use `credential-row` for a database row ID or `none` for a record with no link. `webauthn-id` conflicts with the native login reference in this version. |
| `outcomeStage` | Use `attempt` if only the attempt is known, `pre-commit` for an event emitted before commit, or `committed-success` for a record whose meaning is successful completion after commit. |
| `eventUv` | Use a Boolean to say whether the event has a field for the verifier's UV result. A preference or a registration field does not count. |

Supabase describes [passkeys](https://supabase.com/docs/guides/auth/passkeys) as experimental and a [login audit action](https://supabase.com/docs/guides/auth/audit-logs) as an attempt. In the reviewed [passkey login path](https://github.com/supabase/auth/blob/387e91f37e00b64b9060352988066bbb685f6e45/internal/api/passkey_authentication.go#L143-L205), the server verifies the assertion and looks up the credential. It uses the row UUID from [webauthn_credentials.id](https://github.com/supabase/auth/blob/387e91f37e00b64b9060352988066bbb685f6e45/internal/models/webauthn_credential.go#L48-L78) as `traits.passkey_id`. The binary WebAuthn ID lives in `credential_id`. The call does not pass a UV result in those login traits.

The [audit writer](https://github.com/supabase/auth/blob/387e91f37e00b64b9060352988066bbb685f6e45/internal/models/audit_log_entry.go#L125-L190) emits a log before the optional Postgres insert. Token issuance comes later in the transaction. An external record can outlive a rollback. A committed Postgres row has different semantics. Neither tells you that the client received a session.

**Test the join.** In a disposable local fixture, give one account passkeys P and Q and a second account its own passkey. Use Q, interrupt token issuance after verification, then retry successfully. Check which records remain in each store and whether each reference resolves to exactly one credential on the correct account, relying party and environment. Repeat with P. Keep only approved aliases in test output. Never log raw credentials, tokens or session objects.

The [Supabase export pilot](pilots/supabase.md) uses a separate source-only helper for roster and storage metadata. It does not turn these settings into successful assertions. See the four observations for F before adding verified facts to [an inventory](organization-export.md).

## Keycloak

Save this synthetic example as `keycloak.json` in a fresh private directory with owner-only permissions.

```json
{
  "kind": "doctor-settings",
  "schemaVersion": "1.0",
  "profile": "keycloak",
  "version": "26.8.4",
  "eventsEnabled": true,
  "loginEvents": "default",
  "eventsExpiration": 604800,
  "externalListener": null,
  "flow": "passwordless",
  "uvStandard": "required",
  "uvPasswordless": "preferred"
}
```

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" doctor --profile keycloak --settings keycloak.json --format terminal --detail
```

Here LOGIN is selected for storage and the configured expiration is seven days. The passwordless flow prefers UV. Change only `flow` to `second-factor` and rerun. The selected policy now requires UV. Neither run observes an assertion.

Use the [user event settings](https://www.keycloak.org/docs/latest/server_admin/#auditing-user-events) and [realm field names](https://github.com/keycloak/keycloak/blob/26.8.4/core/src/main/java/org/keycloak/representations/idm/RealmRepresentation.java#L136-L196) to fill in the summary.

| Field | How to fill it in |
| --- | --- |
| `eventsEnabled` | Use **Save events** for user events. Admin events have separate settings. |
| `loginEvents` | For a confirmed empty `enabledEventTypes` list, use `default`. For an explicit list, use `included` if it contains LOGIN or `excluded` otherwise. An unseen list is `null`. |
| `eventsExpiration` | Enter whole seconds from 0 through 2147483647. If the value is out of range, use `null` instead of rounding or capping it. |
| `externalListener` | Say whether an external listener is configured. Leave it unknown if you cannot tell what the listed listeners do. |
| `flow` | Identify the applicable WebAuthn execution as `second-factor` or `passwordless`. If both are possible, check them separately. |
| `uvStandard` | Use `webAuthnPolicyUserVerificationRequirement` for the standard flow. Acceptable values are `required`, `preferred` and `discouraged`. |
| `uvPasswordless` | Use the same three options for `webAuthnPolicyPasswordlessUserVerificationRequirement`. |

The [event builder](https://github.com/keycloak/keycloak/blob/26.8.4/server-spi-private/src/main/java/org/keycloak/events/EventBuilder.java#L284-L298) sends to listeners independently of store selection. [LOGIN is saved by default](https://github.com/keycloak/keycloak/blob/26.8.4/server-spi-private/src/main/java/org/keycloak/events/EventType.java#L29) when storage is enabled and the selection is empty. The [JPA expiration job](https://github.com/keycloak/keycloak/blob/26.8.4/model/jpa/src/main/java/org/keycloak/events/jpa/JpaEventStoreProvider.java#L90-L105) selects positive intervals. Zero gives no reliable history window. A configured interval cannot establish that LOGIN events exist.

The [passwordless authenticator](https://github.com/keycloak/keycloak/blob/26.8.4/services/src/main/java/org/keycloak/authentication/authenticators/browser/WebAuthnPasswordlessAuthenticator.java#L55-L57) selects its own policy. The [verification detail](https://github.com/keycloak/keycloak/blob/26.8.4/services/src/main/java/org/keycloak/authentication/authenticators/browser/WebAuthnAuthenticator.java#L235-L287) reports whether the policy required a UV check. It does not expose the raw UV flag for every assertion. A failed path can also carry a credential ID.

**Test the event.** The [upstream login test](https://github.com/keycloak/keycloak/blob/26.8.4/tests/webauthn/src/test/java/org/keycloak/tests/webauthn/WebAuthnRegisterAndLoginTest.java#L124-L174) follows one credential from registration to login. In your own isolated fixture, compare P and Q, a failed assertion and a successful retry. Verify that a saved LOGIN identifies the right credential and outcome. Check listener delivery separately. Advance the fixture clock across the expiration boundary and compare actual coverage with the planning window. A new setting cannot restore missing history.
