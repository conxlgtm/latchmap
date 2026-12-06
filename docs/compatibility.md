# Compatibility probes

Use the Node and pnpm versions in the root `package.json`, with the npm shipped in that Node release. A separate npm shim can silently select another Node version. Run these commands from the workspace root. Install the tools before disconnecting the network.

```sh
pnpm install --frozen-lockfile
pnpm test:compat:offline
pnpm test:db
pnpm --filter @latchmap/test-harness exec playwright install chromium
pnpm test:browser
```

The offline command builds and packs the private CLI. It installs the tarball into a new directory with an empty npm cache, scripts disabled and the registry offline. It runs the installed `latchmap --version`. This checks installation only. The twelve-account assessment is a later milestone.

The database probe needs a non-root Linux user and writable `/tmp`. Put PostgreSQL 17's `initdb` and `pg_ctl` on `PATH`, or set `PG17_BINDIR` to their directory. The probe creates its own cluster and private Unix socket. It does not connect to an existing server.

The browser probe needs the Chromium build pinned by Playwright, not a personal profile or the system browser. On hosts with a packaged Playwright browser, set `PLAYWRIGHT_BROWSERS_PATH` to that installation. Otherwise use the [Playwright installation instructions](https://playwright.dev/docs/browsers). The [software authenticator](https://github.com/Nikkei/nid-webauthn-emulator) runs a separate protocol test. Neither lane establishes support on physical hardware.

## Pinned components

| Component | Version | License and scope |
| --- | --- | --- |
| [Node.js](https://github.com/nodejs/node/blob/v26.14.0/LICENSE) | 26.14.0 | MIT with bundled notices. Runtime for all probes. |
| [SQLite](https://sqlite.org/copyright.html) | 3.54.1 | Public domain. The offline adapter uses Node's bundled binding. |
| [Zod](https://github.com/colinhacks/zod/blob/main/LICENSE) | 4.6.7 | MIT. Strict decoding and JSON Schema export. |
| [PostgreSQL](https://www.postgresql.org/about/licence/) | 17.12 | PostgreSQL License. Disposable storage probe only. |
| [pg](https://registry.npmjs.org/pg/8.23.1) and [pg types](https://registry.npmjs.org/@types%2fpg/8.23.1) | 8.23.1 | MIT. Lab client only. |
| [Playwright and Playwright Core](https://github.com/microsoft/playwright/blob/main/LICENSE) | 1.64.1 | Apache-2.0. Pins Chromium revision 1248 for the browser lane. |
| [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server) | server 14.1.0, browser 14.0.0 | MIT. WebAuthn options, ceremonies and verification. |
| [NID WebAuthn Emulator](https://registry.npmjs.org/nid-webauthn-emulator/0.2.18) | 0.2.18 | MIT. Software authenticator only. |

The lockfile pins the JavaScript dependency tree. These notices do not grant LatchMap publication rights. The [maintainer decisions](decisions.md#project-decisions) remain open.
