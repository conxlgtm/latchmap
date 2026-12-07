# Local reference lab

Use this lab only for disposable synthetic data. Do not expose it through a proxy, tunnel, container port mapping, or shared network. The assessment CLI does not start or contact the lab.

## Start and inspect a run

Use the pinned Node and pnpm versions. The lab needs a non-root Linux user, `/tmp`, and PostgreSQL 17. Put `postgres` and `initdb` on `PATH`, or set `PG17_BINDIR` to their absolute directory. Do not supply a database URL, `PGHOST`, or a production environment.

```sh
run=$(pnpm --silent lab init)
pnpm --silent lab inspect "$run"
pnpm --silent lab serve "$run" --port 0
```

`init` starts a private database, installs the current schema and returns its run directory. `inspect` checks the database marker when the database runs. `serve` checks the marker and schema before it opens the HTTP port. It prints the exact address. Port 0 selects a free local port. If omitted, the port is 36739.

Open the printed `http://localhost:PORT` address in a new disposable browser profile. Do not use a personal profile. The listener binds only to `127.0.0.1`. The relying party ID is `localhost`. The server accepts only the configured Host and origin. It does not use forwarded headers. A [trustworthy localhost context](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) is for this lab only. Do not replace `localhost` with its IP address in the browser address.

The opening page and `/healthz` do not start a passkey prompt. `/healthz` checks the active database and reports its availability. It does not check account or device readiness.

## First-enrollment authority

`pnpm --silent lab bootstrap "$run"` creates a new empty synthetic account. It prints the path of an owner-only code file, not the code. The code expires at five minutes and works once. Do not paste it in chat, put it in a URL, or use it with a personal profile. Reset removes the file with the named run.

Open `/setup` at the printed address. Enter the operator code in the form. Never include the code in the URL. The run has one first-enrollment slot across browser profiles and server ports. End that session or wait for expiry before redeeming another code. Moving the clock backward does not reopen a replaced slot. Redemption does not open a passkey prompt or authorize sign-in, recovery, or changes to an existing passkey.

The browser session uses a host-only `__Host-` cookie with `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`. Chromium accepts this cookie on `http://localhost`. A separate readable, secure cookie supplies the CSRF token. The lab also checks the stored CSRF digest and the exact origin, including the port. Cookies alone do not identify the port. Logout invalidates the session in PostgreSQL before it clears the cookies.

A challenge is valid for at most two minutes. It is bound to the active policy epoch, account, operation, session, purpose, origin and permitted options. An expired or spent challenge cannot be claimed again. Credential sessions have 15 minutes of idle time and one hour absolute. The lab limits authenticated challenge issue and claim attempts, including rejected attempts, to six per session and 12 per account in a one-minute window.

## Create and test a first passkey

1. Select **Set up your first passkey** from the empty account. Select **Continue to browser** only if you want to create it. **Do this later** does not start a browser prompt.
2. After creation, the passkey needs a sign-in test. Select **Test the new passkey** before the setup session expires. Only that passkey can satisfy the test.
3. Check **Ready to sign in** and the UTC proof time. Sign out. On the opening page, select **Sign in with a passkey**. Use the same disposable authenticator.

After an interruption, check the passkey list before you try again. Your device may have saved a passkey even when the lab did not save it. The lab does not remove device credentials. If you cannot sign in, ask the lab operator. There is no recovery override or automatic fallback.

Sign-in uses a discoverable passkey. The public options expose no account or passkey list. A short-lived cookie and the challenge bind the request to the browser and origin. The lab binds the claim to the stored owner and checks the returned user handle before it verifies the signature. It rechecks the scoped state before it grants a session. The run limits public sign-in options to 12 per minute. A credential status read extends an active credential session's idle time but never its absolute expiry.

The checked lab policy permits ES256 and RS256. Both are mechanics fixtures. The first enrollment accepts no attestation evidence beyond format `none`, and it makes no claim about hardware trust. Registration and assertion require user presence and verification. Zero-to-zero counters are valid. A non-increasing nonzero counter, a changed backup eligibility flag, or an impossible flag combination denies the attempt. These facts do not diagnose cloning or show access on another device.

## Replace a passkey in a controlled run

This flow needs the checked ordinary policy and evidence from separate test authenticators. The default server cannot claim that two passkeys can coexist. A device label or backup flag does not grant replacement authority.

1. Sign in with the original passkey. Select **Add a passkey** when the lab offers it.
2. Select the permitted test algorithm and **Continue to browser**, or select **Do this later**. The lab keeps the same account and excludes credentials it already knows.
3. Check the saved state. Canceling an open attempt does not remove a passkey from the device. If the reply did not arrive, check the list before trying to create another passkey.
4. Test the saved new passkey separately. The original cannot pass this test. A successful test leaves the original active.
5. Sign in with the new passkey to review retirement. **Keep old passkey** makes no change. The lab requires current policy, a recent test, a fresh sign-in and continued access. If proof expires, sign in with the original passkey to test the new one again. After you select **Retire this passkey**, sign in again with the new passkey.

The software lane uses ES256 and RS256 to test mechanics. It does not recommend either algorithm as an upgrade or prove that any physical device can preserve both passkeys.

## Exercise emergency distrust

Use a disposable synthetic run. `pnpm --silent lab distrust-es256 "$run" --confirm` applies the checked incident. It denies ES256 and credentials that depend on affected or unverified authority. Earlier sessions and unfinished operations cannot resume. A fresh sign-in with an independently enrolled, proved RS256 passkey still works. The incident freezes enrollment and does not authorize recovery or deletion.

Keep the run's private controller files outside database backups. If a database restore loses the checked incident, the lab refuses to serve. Leave its trusted anchor in place. Run `pnpm --silent lab reconcile-incident "$run"` on the same running database, then start `serve` again. Reconciliation reapplies the trusted distrust. It cannot clear it. If the anchor is missing or does not match the run, do not recreate it from the database.

If an account has no independently trusted credential, it cannot sign in during this incident. This does not establish recovery eligibility. The lab has no support recovery command.

## Stop or reset the run

1. Press Ctrl-C in the terminal running `serve`. This closes the HTTP port.
2. Run `pnpm --silent lab stop-db "$run"` to stop the database.
3. Run `pnpm --silent lab inspect "$run"` to check that PostgreSQL stopped.
4. Close the disposable browser. Remove only the profile you created for this run.

Use `pnpm --silent lab start-db "$run"` if you want to continue the same run. Use `pnpm --silent lab reset "$run" --confirm` to remove the run. Reset checks the database marker even if PostgreSQL stopped. It stops PostgreSQL before it removes any data. Do not use reset on a directory that the lab did not create.

Each run has its own private socket and data directory. PostgreSQL has no TCP listener. The application uses a restricted database role. Its connection does not load the separate controller credential. The lab does not isolate other processes that run as the same OS user. Keep both files private.

If init or shutdown fails, do not assume the database stopped. Use `inspect` on the exact run directory you created. On a marker mismatch, unexpected file, or unresolved lifecycle lock, the lab leaves the files in place. Do not remove a process ID, socket, or lock to force reset. Never delete another run or a directory that may contain a running database.

## Upgrade the schema

Stop `serve` before an upgrade. Start only the database for the named run, then run `pnpm --silent lab migrate "$run"`. The controller checks the run marker before it applies missing migrations. Upgrades preserve existing data. An unknown or changed migration record is an error, not a request to reset. If a commit result is unconfirmed, inspect by rerunning `migrate` on the same run. It reads the committed migration records first.

Runs created before the separate incident anchor cannot serve under this version. Inspect or stop those runs without altering their evidence. Create a new disposable run for the incident drill.

The lab keeps policy history and the active epoch separately from accounts, credentials, operations, challenges, sessions and events. Credentials and digests use `bytea`. Events contain scoped references, state changes and reason codes, not keys, challenges or session tokens.

Storage decisions lock the policy row, then the account. Bootstrap redemption takes its run-wide lock between those two. Other locks follow this order: operations, challenges, sessions and credentials, with IDs in ascending order within each table. Policy updates take an exclusive policy lock. Storage samples the decision time after the locks and commits before browser interaction. A reservation does not authorize enrollment or retirement.

An exclusive expiry ends an open reservation. A stored pending credential still needs proof and may need fresh authority after expiry. A known serialization or deadlock error allows a bounded database retry. An unconfirmed commit does not: read the operation by its scoped idempotency key in a new transaction. Treat an unavailable reading as unresolved.

## Verify isolation

Run `pnpm test:lab:isolation` from the workspace root. It creates its own disposable run. It checks HTTP origin and Host rules, database permissions and marker checks, and the stop, restart, and reset commands. It does not test a passkey or use your browser profile.

Run `pnpm test:lab:storage` for migration, constraints, binary round-trips, concurrent reservations and commit reconciliation on the same PostgreSQL version. It uses only synthetic rows in disposable runs.

Run `pnpm test:lab:authority` for bootstrap, session and challenge checks on PostgreSQL and the live loopback HTTP boundary. It uses an injected clock. The test does not verify a passkey signature.

Run `pnpm test:lab:webauthn` with the pinned Playwright Chromium installed. The command uses fresh disposable runs for the real-browser and software-authenticator lanes. It checks consent, separate proof, restart, sign-in, sign-out and protocol refusals. It does not test a physical device.

Run `pnpm test:lab:replacement` for the signed software lane. It checks the old-only hold, consent, cancel, a discarded response, wrong-key refusal, proof expiry, retest and explicit retirement on disposable PostgreSQL. The controlled preflight verifies both paths and does not save its probe key to the relying party.

Run `pnpm test:lab:replacement-ui` with the pinned Chromium. It uses two virtual authenticators to replace ES256 with RS256. It checks the stored algorithms, separate proof, explicit retirement and sign-in after restart. After a lost reply, only the saved result for that test confirms success. The pair tests the process, not a security upgrade.

Run `pnpm test:lab:incident` on PostgreSQL 17. It uses signed software credentials. The drill checks interrupted enrollment, dependent proof, session refusal, independent sign-in, and recovery of trusted incident history after a stale database restore.

Run `pnpm test:lab:rotation` for the Chromium credential rotation control. Both keys use ES256. Only the selected old credential stops working. The lab does not retire the algorithm.

Run `pnpm test:lab:fault-races` for the PostgreSQL schedules and 50 concurrent completion trials. Each trial uses a fresh synthetic account. The runner checks post-restart state and allowed sign-in.

Run `pnpm test:lab:fault-ui` for browser interruptions and saved status after restart. It distinguishes an unregistered device key, a pending row and a proved replacement. The runner does not test physical synchronization or overwrite.

Run `pnpm test:lab:reconcile` to compare seven synthetic lab observations with fixed simulations. Use `--out NEW_DIRECTORY` to keep the reconciliation tables, companion assessment, combined HTML and gate result in a new private directory. Without it, the runner checks and removes its scratch reports.

The report shows the modeled and observed policy, time and environment separately. Disabled-algorithm refusal and device loss compare outcomes only. Their lab and model event sequences differ.

The altered control changes the pending count in a copy. The combined HTML must show the changed field. The companion assessment uses separate records and a foreign environment sample that must remain unmatched. Replay rows are not verifier samples and cannot satisfy an observed device gate.
