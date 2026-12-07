# Local reference lab

Create and test a synthetic passkey on a loopback relying party from a source checkout. The LatchMap CLI does not include or start this lab.

## Start and inspect a run

Use a non-root Linux user with writable `/tmp`. Put PostgreSQL 17's `postgres` and `initdb` on `PATH`, or set `PG17_BINDIR` to their absolute directory. Use the Node and pnpm pins in `package.json`. See [setup downloads](compatibility.md#setup-downloads).

Use only synthetic data, a disposable browser profile, and a disposable authenticator. Do not use a production environment or supply a database URL or `PGHOST`. Do not expose the lab through a proxy, tunnel, container port mapping, or shared network.

From the workspace root:

```sh
pnpm install --frozen-lockfile &&
run=$(pnpm --silent lab init) &&
  printf 'Run directory: %s\n' "$run" &&
  pnpm --silent lab inspect "$run" &&
  pnpm --silent lab serve "$run" --port 0
```

`init` starts a private database with the current schema. `inspect` checks the database marker while PostgreSQL runs. `serve` checks the marker and schema before opening the HTTP port. Port 0 selects a free local port. The default is 36739.

Open the printed `http://localhost:PORT` in the disposable profile. Use `localhost`, not `127.0.0.1`, in the browser address. The opening page does not prompt for a passkey. If it does not load, check the printed address and whether `serve` is still running. `/healthz` checks database availability, not account or device readiness.

## First-enrollment authority

Leave `serve` running. In a second terminal at the workspace root, use the exact run directory printed above:

```sh
run='/path/printed/by/init'
pnpm --silent lab bootstrap "$run"
```

Open the printed owner-only file locally. Do not share its code. Open `/setup` at the printed address and enter the code in the form, never in the URL. The code works once and expires after five minutes. Reset removes the file with the run.

The run has one first-enrollment slot across profiles and ports. End the active session or wait for it to expire before redeeming another code. Moving the clock backward does not reopen a replaced slot. Redeeming a code does not prompt for a passkey or authorize sign-in, recovery, or changes to an existing passkey.

## Create and test a first passkey

1. Select **Set up your first passkey**. Select **Continue to browser** only if you want to create it. **Do this later** does not start a prompt.
2. Select **Test the new passkey** before the setup session expires. Only the new passkey can pass this test.
3. Check for **Ready to sign in** and the UTC proof time. Sign out, then select **Sign in with a passkey** on the opening page. Use the same disposable authenticator.
4. [Stop or reset the run](#stop-or-reset-the-run) when finished.

After an interruption, check the saved passkey list before retrying. The authenticator may save a passkey even if the lab does not. The lab cannot remove keys from your authenticator. If you cannot sign in, ask the lab operator to check saved state. There is no recovery override or automatic fallback.

See [protocol limits](#protocol-limits) for browser, session, and credential behavior. Use the following drills only on disposable runs.

## Replace a passkey in a controlled run

This drill needs the checked ordinary policy and evidence from separate test authenticators. The default server cannot establish that two passkeys coexist. A device label or backup flag does not grant replacement authority.

1. Sign in with the original passkey. Select **Add a passkey** when the lab offers it.
2. Select the permitted test algorithm and **Continue to browser**, or select **Do this later**. The lab keeps the same account and excludes credentials it already knows.
3. Check the saved state. Canceling an open attempt does not remove a passkey from the device. If the reply did not arrive, check the list before trying to create another passkey.
4. Test the saved new passkey separately. The original cannot pass this test. A successful test leaves the original active.
5. Sign in with the new passkey to review retirement. **Keep old passkey** makes no change. The lab requires current policy, a recent test, a fresh sign-in and continued access. If proof expires, sign in with the original passkey to test the new one again. After you select **Retire this passkey**, sign in again with the new passkey.

The software lane uses ES256 and RS256 to test the process. It neither recommends an upgrade nor proves that a physical device preserves both keys.

## Exercise emergency distrust

This drill is irreversible in the named run. Use only a disposable synthetic run. To check independent sign-in, start with a proved RS256 passkey that does not depend on affected authority.

```sh
pnpm --silent lab distrust-es256 "$run" --confirm
```

The incident denies ES256 and credentials that depend on affected or unverified authority. Earlier sessions and unfinished operations cannot resume. Fresh sign-in with the independently enrolled, proved RS256 passkey still works. The incident freezes enrollment and does not authorize recovery or deletion.

Keep the run's private controller files outside database backups. If a stale restore loses the checked incident, the lab refuses to serve. Leave the trusted anchor in place. With the same restored database running and `serve` stopped, run:

```sh
pnpm --silent lab reconcile-incident "$run"
pnpm --silent lab serve "$run" --port 0
```

Reconciliation reapplies trusted distrust. It cannot clear it. If the anchor is missing or does not match the run, stop. Do not recreate it from the database. See [recovery and rollback decisions](policy.md#recovery-and-rollback).

If an account has no independently trusted credential, it cannot sign in during this incident. This does not establish recovery eligibility. The lab has no support recovery command.

## Stop or reset the run

1. Press Ctrl-C in the terminal running `serve`. This closes the HTTP port.
2. Run `pnpm --silent lab stop-db "$run"` to stop the database.
3. Run `pnpm --silent lab inspect "$run"` to check that PostgreSQL stopped.
4. Close the disposable browser. Remove only the profile you created for this run.

Use `pnpm --silent lab start-db "$run"` to continue the same run.

Only reset a named run that you created and no longer need. `pnpm --silent lab reset "$run" --confirm` checks the database marker even if PostgreSQL stopped. It stops PostgreSQL before removing the run. Profile removal does not prove removal of a device credential.

Each run has a private socket and data directory. PostgreSQL has no TCP listener. The application uses a restricted role without the separate controller credential. Keep both credential files private. The lab does not isolate other processes running as the same OS user.

If init or shutdown fails, do not assume the database stopped. Run `inspect` on the exact run directory you created. A marker mismatch, unexpected file, or unresolved lifecycle lock leaves the files in place. Do not remove a process ID, socket, or lock to force reset. Never delete another run or a directory that may contain a running database.

## Upgrade the schema

Stop `serve` before an upgrade. Start only the database for the named run, then run `pnpm --silent lab migrate "$run"`. The controller checks the marker before applying missing migrations. Upgrades preserve existing data.

An unknown or changed migration record is an error. Do not reset the run to fix it. If you cannot confirm the commit, rerun `migrate` on the same run. It reads the committed migration records first.

A run without the separate incident anchor cannot serve. Inspect or stop it without changing its evidence. Create a fresh run for the incident drill.

## Verify isolation

Run checks from the workspace root. They create disposable runs with synthetic data. See [probe requirements](compatibility.md#run-the-probes) for PostgreSQL and Chromium setup.

| Command | What it checks |
| --- | --- |
| `pnpm test:lab:isolation` | HTTP origin and Host rules, database permissions, markers, stop, restart, and reset. No browser ceremony. |
| `pnpm test:lab:storage` | Migrations, constraints, binary round-trips, concurrent reservations, and commit reconciliation. |
| `pnpm test:lab:authority` | Bootstrap, sessions, and challenges with an injected clock and live loopback HTTP. No signature verification. |
| `pnpm test:lab:webauthn` | Consent, separate proof, restart, sign-in, sign-out, and refusals in pinned Chromium and a software authenticator. No physical device. |
| `pnpm test:lab:replacement` | Old-only hold, consent, cancel, lost reply, wrong-key refusal, proof expiry, retest, and explicit retirement. Signed software preflight does not save its probe key to the relying party. |
| `pnpm test:lab:replacement-ui` | Two Chromium virtual authenticators, ES256 to RS256, separate proof, explicit retirement, and sign-in after restart. Only the saved test result confirms success after a lost reply. |
| `pnpm test:lab:incident` | Signed software checks for interrupted enrollment, dependent proof, session refusal, independent sign-in, and stale-restore reconciliation. |
| `pnpm test:lab:rotation` | Chromium rotation with two ES256 keys. Only the selected old credential stops working. |
| `pnpm test:lab:fault-races` | PostgreSQL schedules and 50 concurrent completion trials, each with a fresh synthetic account. Checks state and sign-in after restart. |
| `pnpm test:lab:fault-ui` | Browser interruptions and saved status after restart. Separates a device-only key, a pending row, and a proved replacement. No physical sync or overwrite. |
| `pnpm test:lab:reconcile` | Seven lab observations compared with fixed simulations. This does not supply verifier samples or satisfy a device gate. |

Add `--out NEW_DIRECTORY` to the reconciliation command to keep its tables, companion assessment, combined HTML, and gate result in a new private directory. Without it, the runner checks and removes its scratch reports. The report separates modeled and observed policy, time, and environment. Disabled-algorithm refusal and device loss compare outcomes only because their event sequences differ. See [capability evidence](capabilities.md) for observation scope.

## Protocol limits

The listener binds to `127.0.0.1` and uses relying party ID `localhost`. It accepts only the configured Host and exact origin, including the port. It ignores forwarded headers. The [trustworthy localhost context](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) is for the lab.

Chromium accepts the host-only `__Host-` session cookie on `http://localhost`. It uses `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`. A separate readable secure cookie supplies the CSRF token. The lab checks the stored CSRF digest and exact origin because cookies do not identify ports. Logout invalidates the session in PostgreSQL before clearing the cookies.

| Limit | Behavior |
| --- | --- |
| Challenge | Valid for at most two minutes. Bound to policy epoch, account, operation, session, purpose, origin, and permitted options. Spent and expired challenges cannot be claimed again. |
| Credential session | 15 minutes idle and one hour absolute. Reading credential status extends an active session's idle time, never its absolute expiry. |
| Authenticated challenge issue and claim | Six attempts per session and 12 per account in one minute, including rejected attempts. |
| Public sign-in options | 12 per run per minute. The options expose no account or passkey list. |

Sign-in uses a discoverable passkey. A short-lived cookie and the challenge bind the request to the browser and origin. The lab binds the claim to the stored owner, checks the returned user handle before verifying the signature, and checks scoped state before granting a session.

ES256 and RS256 are test fixtures. First enrollment accepts only attestation format `none` and makes no hardware trust claim. Registration and assertion require user presence and verification. Zero-to-zero counters are valid. A non-increasing nonzero counter, changed backup eligibility, or an impossible flag combination denies the attempt. These checks do not diagnose cloning or show access on another device.

## Storage behavior

The lab stores policy history and the active epoch separately from accounts, credentials, operations, challenges, sessions, and events. Credentials and digests use `bytea`. Events contain scoped references, state changes, and reason codes, not keys, challenges, or session tokens.

Storage locks the policy row, then the account, then operations, challenges, sessions, and credentials. Bootstrap takes a run-wide lock between policy and account. Locks within a table follow ascending ID order. Policy updates take an exclusive policy lock. Storage samples the decision time after locking and commits before browser interaction.

A reservation does not authorize enrollment or retirement. An open reservation ends at its exclusive expiry. A stored pending credential still needs proof and may need fresh authority. A known serialization or deadlock error permits a bounded retry. If a commit result is unconfirmed, read the operation by its scoped idempotency key in a new transaction instead. If the read is unavailable, the result remains unresolved.
