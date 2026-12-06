# Local reference lab

Use this lab only for disposable synthetic data. Do not expose it through a proxy, tunnel, container port mapping, or shared network. The assessment CLI does not start or contact the lab.

## Start and inspect a run

Use the pinned Node and pnpm versions. The lab needs a non-root Linux user, `/tmp`, and PostgreSQL 17. Put `postgres` and `initdb` on `PATH`, or set `PG17_BINDIR` to their absolute directory. Do not supply a database URL, `PGHOST`, or a production environment.

```sh
run=$(pnpm --silent lab init)
pnpm --silent lab inspect "$run"
pnpm --silent lab serve "$run" --port 0
```

`init` starts a private database and returns its run directory. `inspect` checks the database marker when the database runs. `serve` verifies the marker before it opens the HTTP port. It prints the exact address. Port 0 selects a free local port. If omitted, the port is 36739.

Open the printed `http://localhost:PORT` address in a new disposable browser profile. Do not use a personal profile. The listener binds only to `127.0.0.1`. The relying party ID is `localhost`. The server accepts only the configured Host and origin. It does not use forwarded headers. A [trustworthy localhost context](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) is for this lab only. Do not replace `localhost` with its IP address in the browser address.

The opening page and `/healthz` do not start a passkey prompt. `/healthz` checks the active database and reports its availability, not account or device readiness. The Modern Web Guidance passkey guide and [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) describe the origin and RP ID boundary. The lab does not use conditional creation without consent.

## Stop or reset the run

1. Press Ctrl-C in the terminal running `serve`. This closes the HTTP port.
2. Run `pnpm --silent lab stop-db "$run"` to stop the database.
3. Run `pnpm --silent lab inspect "$run"` to check that PostgreSQL stopped.
4. Close the disposable browser. Remove only the profile you created for this run.

Use `pnpm --silent lab start-db "$run"` if you want to continue the same run. Use `pnpm --silent lab reset "$run" --confirm` to remove the run. Reset checks the database marker even if PostgreSQL stopped. It stops PostgreSQL before it removes any data. Do not use reset on a directory that the lab did not create.

Each run has its own private socket and data directory. PostgreSQL has no TCP listener. The application uses a restricted database role. Its connection does not load the separate controller credential. The lab does not isolate other processes that run as the same OS user. Keep both files private.

If init or shutdown fails, do not assume the database stopped. Use `inspect` on the exact run directory you created. On a marker mismatch, unexpected file, or unresolved lifecycle lock, the lab leaves the files in place. Do not remove a process ID, socket, or lock to force reset. Never delete another run or a directory that may contain a running database.

## Verify isolation

Run `pnpm test:lab:isolation` from the workspace root. It creates its own disposable run. It checks HTTP origin and Host rules, database permissions and marker checks, and the stop, restart, and reset commands. It does not test a passkey or use your browser profile.
