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

The opening page and `/healthz` do not start a passkey prompt. `/healthz` checks the active database and reports its availability, not account or device readiness. The Modern Web Guidance passkey guide and [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) describe the origin and RP ID boundary. The lab does not use conditional creation without consent.

## First-enrollment authority

`pnpm --silent lab bootstrap "$run"` creates a new empty synthetic account. It prints the path of an owner-only code file, not the code. The code expires at five minutes and works once. Do not paste it in chat, put it in a URL, or use it with a personal profile. Reset removes the file with the named run.

The lab client redeems the code with a same-origin JSON request. The run has one first-enrollment slot across browser profiles and server ports. End that session or wait for expiry before redeeming another code. Moving the clock backward does not reopen a replaced slot. The policy must match the checked local baseline. Redemption does not authorize sign-in, recovery, or changes to an existing credential. It does not open a passkey prompt.

The browser session uses a host-only `__Host-` cookie with `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`. Chromium accepts this cookie on `http://localhost`. Use a separate profile per run. Cookie scope does not include the port, but stored operations and sessions require their original origin, including the port. State-changing requests also require the corresponding CSRF token. Logout invalidates the session in PostgreSQL before it clears the cookie.

A challenge is valid for at most two minutes. It is bound to the active policy epoch, account, operation, session, purpose, origin and permitted options. An expired or spent challenge cannot be claimed again. Credential sessions have 15 minutes of idle time and one hour absolute. The lab limits authenticated challenge issue and claim attempts, including rejected attempts, to six per session and 12 per account in a one-minute window.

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

The lab keeps policy history and the active epoch separately from accounts, credentials, operations, challenges, sessions and events. Credentials and digests use `bytea`. Events contain scoped references, state changes and reason codes, not keys, challenges or session tokens.

Storage decisions lock the policy row, then the account. Bootstrap redemption takes its run-wide lock between those two. Other locks follow this order: operations, challenges, sessions and credentials, with IDs in ascending order within each table. Policy updates take an exclusive policy lock. Storage samples the decision time after the locks and commits before browser interaction. A reservation does not authorize enrollment or retirement.

An exclusive expiry ends an open reservation. A stored pending credential still needs proof and may need fresh authority after expiry. A known serialization or deadlock error allows a bounded database retry. An unconfirmed commit does not: read the operation by its scoped idempotency key in a new transaction. Treat an unavailable reading as unresolved.

## Verify isolation

Run `pnpm test:lab:isolation` from the workspace root. It creates its own disposable run. It checks HTTP origin and Host rules, database permissions and marker checks, and the stop, restart, and reset commands. It does not test a passkey or use your browser profile.

Run `pnpm test:lab:storage` for migration, constraints, binary round-trips, concurrent reservations and commit reconciliation on the same PostgreSQL version. It uses only synthetic rows in disposable runs.

Run `pnpm test:lab:authority` for bootstrap, session and challenge checks on PostgreSQL and the live loopback HTTP boundary. The injected clock changes only for this test. The test does not verify a passkey signature.
