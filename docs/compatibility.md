# Compatibility probes

What do you need to run an offline assessment or a compatibility probe? The CLI file adapter is observed on Linux x64. A successful probe establishes only the scope it tested.

## Setup downloads

Use the Node and pnpm versions in the root `package.json`. Use npm from that Node release. A separate npm shim can silently select another Node version.

| Task | Stage before going offline |
| --- | --- |
| Approved local CLI install | The pinned Node runtime with its bundled npm and the approved local tarball. The package bundles its runtime code and examples. No provider, browser, or PostgreSQL download is needed. |
| Source checkout | The checkout, pinned Node and pnpm, and the frozen workspace dependencies. `pnpm install --frozen-lockfile` can download packages unless they are cached. |
| Database and browser probes | Install PostgreSQL 17 for storage and lab probes. Stage the pinned browser and its system libraries for browser probes. The software authenticator comes from the workspace install. |
| Release verification | Stage the lane tools and inputs as described below. The dependency check contacts the public npm registry. |

## Windows shell

These docs use a Linux shell. To try the Linux x64 CLI from a Windows host, use an x64 Linux distribution in WSL, not PowerShell or `cmd.exe`. WSL is unchecked, and this does not establish native Windows support.

Open the distribution's shell. Keep the checkout, tarball, and private outputs on the Linux filesystem under your Linux home, not under `/mnt/c`. Install the pinned Linux tools there. Then use the same shell commands as on Linux. Use `Ctrl-C` in that shell to stop a foreground command. If file publication fails in WSL, use an observed Linux x64 environment. Do not bypass ownership, permission, or durability checks.

## Read results without color or a hosted viewer

Use `--no-color` for terminal reports, and read the state labels and reason IDs. For a saved result, `report --format json` provides the validated fields in text that a local editor or assistive tool can read. Do not use color as evidence of a pass.

Keep full results private in all three formats. Open the HTML file from disk. Use the browser's heading and table navigation, text search, or zoom. No script or network access is required. If the layout does not work with your reader, use the terminal or JSON form. See the [saved-report contract](file-contracts.md#saved-reports) for commands and privacy limits.

## Run the probes

Run these from the workspace root. For the offline probe, install `strace` before disconnecting the network.

```sh
pnpm install --frozen-lockfile
pnpm test:compat:offline
```

For the database and browser probes below, use disposable local state. Do not point any probe at a live provider or use a personal browser profile. Stage the PostgreSQL binaries and browser system libraries before running the probes. The Playwright install command needs network access unless the browser is already present.

```sh
pnpm test:db
pnpm --filter @latchmap/test-harness exec playwright install chromium
pnpm test:browser
```

The offline command builds and packs the private CLI. It installs the tarball in a fresh directory with an empty npm cache, scripts disabled and the registry offline. It validates a synthetic manifest and runs both assessments with Node network access denied. The Linux artifact test needs `strace`: it denies socket creation but allows file sync. Node's [permission model](https://nodejs.org/api/permissions.html#file-system-permissions) also disables `fsync`, so the CLI refuses to publish under that model rather than skip the flush.

The database probe needs a non-root Linux user and writable `/tmp`. Put PostgreSQL 17's `initdb` and `pg_ctl` on `PATH`, or set `PG17_BINDIR` to their directory. The probe creates its own cluster and private Unix socket. It does not connect to an existing server.

Run `pnpm test:lab:isolation` separately to check the [reference lab lifecycle and isolation](local-lab.md). It requires PostgreSQL 17's `postgres` and `initdb`. It does not run a browser ceremony.

Run `pnpm test:lab:privacy` with `strace` and PostgreSQL 17 in an isolated Linux environment. Keep the network restricted to loopback and do not mount a host name-service socket. The runner refuses live NSS socket paths. It reports counts and deletes its private syscall capture. The trace checks attempted destinations. It does not enforce network isolation.

For the strict write check, use a recent `setpriv` with Linux Landlock. Run `pnpm test:lab:privacy --write-boundary` in a disposable environment with a read-only root and workspace, private `/tmp` and `/dev/shm`, and a separate empty owner-only mount at `/privacy-fence-control`. The runner permits lab writes only to the disposable temporary mounts. A control checks that the kernel blocks creation in the separate writable mount.

After `pnpm build`, run `node tools/check-cli-install.ts --write-boundary` in the same type of isolated environment. Allow execution from its private scratch so the installed launcher can run. The packaged command can write only to its test output and scratch directories. The normal CI probe reports the write fence as not run.

The browser probe needs the Chromium build pinned by Playwright, not a personal profile or the system browser. On hosts with a packaged Playwright browser, set `PLAYWRIGHT_BROWSERS_PATH` to that installation. Otherwise use the [Playwright installation instructions](https://playwright.dev/docs/browsers). The [software authenticator](https://github.com/Nikkei/nid-webauthn-emulator) runs a separate protocol test. Neither lane establishes support on physical hardware.

## Release verification

The maintainer owns the [verification workflow](../.github/workflows/check.yml) and its [required checks](../tools/release-matrix.ts). Proposed merges require the Linux x64 fast gate, the offline test package, and a real PostgreSQL and Chromium smoke run. The weekly job also checks native installs, the strict write fence, the failure matrix, dependencies, and a small performance run. The small run does not qualify a release.

Keep receipts outside the checkout. Use one batch ID, a clean checkout at the exact tested commit, and a private directory. Each lane keeps its first receipt and refuses to replace it. Keep downloaded receipts in their separate artifact directories. The verifier rejects file name collisions. Receipts retain the actual Vitest results, generated history ranges, fault controls, and observed lab race counts. A failed or skipped test, or a missing lane, blocks approval.

Use the same Node and pnpm pins on each host. Install the pinned Gitleaks and Linux `strace` with `tools/install-release-scanner.sh` and `tools/install-release-strace.sh`. The boundary receipts record the effective `strace` and `setpriv` versions. The dependency check contacts the public npm registry. The assessments and live lab checks do not contact it.

Build the lab image with `tools/release-lab.Dockerfile`, passing the host UID and GID as `RUNNER_UID` and `RUNNER_GID`. Use `tools/release-lab-container.sh` for a read-only checkout, a disposable browser home, and no external network. Pass the pinned Playwright browser cache. Run `lab-full-1`, `lab-full-2`, and `lab-full-3` in order on the same revision. Stop at the first failure. Keep that receipt and investigate before starting a new batch.

The maintainer sets `LATCHMAP_SCALE_RUNNER` to the approved Linux runner label and `LATCHMAP_SCALE_VOLUME` to a dedicated SSD scratch directory. Use the protected scheduled workflow. Its launcher requires four CPUs, an 8 GiB cgroup with no swap, a separate SSD scratch mount with at least 20 GiB free, and only loopback. The receipt records the observed environment, not the scratch path. Receipt fields alone do not prove which runner produced them.

For a release, use the `candidate` profile and the exact full `runs.ndjson` dossier. Take the digests from the approved package, Linux parity run, benchmark dossier, and receipt index. To inspect the index for review, run:

```sh
node tools/release-run.ts index receipts "$REVISION" "$BATCH" "$EVIDENCE"
```

This command prints a filename-sorted map of receipt hashes and a final newline. Record the SHA-256 of the complete output from the approved snapshot. Set `LATCHMAP_RECEIPT_INDEX_SHA256` to that independently approved digest, not a value from an untrusted download.

```sh
node tools/release-run.ts verify candidate "$REVISION" "$BATCH" "$EVIDENCE" "$BENCHMARK"
```

Set `LATCHMAP_PACKAGE_SHA256`, `LATCHMAP_SEMANTIC_SHA256`, and `LATCHMAP_BENCHMARK_SHA256` to the other approved digests. The candidate verifier rejects receipt byte changes, stale evidence, another revision, missing lanes, duplicate receipts, and changed artifact digests. The protected scheduled workflow checks downloaded artifact hashes. Use only protected runs or maintainer-controlled runners. Preserve candidate checks and maintainer sign-off. Keep failed receipts and private logs outside public artifacts.

Native macOS and Windows remain required for a candidate. The current file adapter supports Linux x64. A job that installs the package or prints help without a complete assessment does not establish native support. No result here establishes physical device support.

### Keep the exact CLI build

Run the `pack` lane from a clean checkout after `pnpm install --frozen-lockfile --ignore-scripts`. Keep the `release.tgz` and `pack.receipt.json` in the private evidence directory. The receipt links the tested source revision and lockfile to the tarball digest. It is an unsigned build record, not a registry attestation.

After the pack check passes, extract the bill of materials and record the exact bytes:

```sh
(
  cd "$EVIDENCE" || exit
  umask 077
  set -C
  tar -xOf release.tgz package/dist/bom.cdx.json > bom.cdx.json &&
    sha256sum release.tgz bom.cdx.json pack.receipt.json > SHA256SUMS &&
    sha256sum -c SHA256SUMS
)
```

Use a second clean build to compare the tarballs and the listed members. Match the producer's build umask because file modes affect the archive hash. Keep the first tarball for release. The CycloneDX record lists npm components observed in the bundle. The Node runtime, tools used only for development, and source-only lab are not product components. The pack check verifies the installed dependency tree and runs npm offline with lifecycle scripts disabled.

Before publishing, confirm the name, rights, license, maintainer MFA, and repository settings. Bind [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) to the exact repository, workflow, and protected release environment. Only the publishing job needs OIDC write permission. Recheck [npm provenance](https://docs.npmjs.com/generating-provenance-statements/) before release. Keep rehearsal artifacts local: [staging a new npm name](https://docs.npmjs.com/staged-publishing/) can create a public placeholder. No registry action belongs in a rehearsal.

## Scale and interruption checks

Use a clean checkout with the frozen dependencies and pinned Node. Use Linux x64 with four CPUs, an 8 GiB cgroup with no swap, and only loopback. Put the private run directory on a local SSD with at least 20 GiB free. For the full run, give the non-root runner a separate, empty, owner-only 2 MiB `tmpfs`. Install pinned `strace` to observe the physical disk-full error. The run directory must not exist.

```sh
python3 tools/scale-benchmark.py /approved-ssd/new-run \
  --revision TESTED_COMMIT --low-disk /private-small-tmpfs
```

Use `--smoke` in the same cgroup namespace for the 128-account check. It does not need the small `tmpfs` and makes no scale claim.

The runner creates synthetic fixtures before timing. It runs generated, resolved cohort, and indexed stream simulations through the same scheduler. The mixed workload also evaluates the original snapshot and publishes JSON and HTML. The report separates the modeled timeline from the assessment. The resolved cohort and stream reuse the same baseline traits. Only the verifier derives the expected rows again.

`runs.ndjson` records each attempt, including refusals. Timing starts before Node starts and ends after file and directory sync. The runner uses the operating system's peak RSS for Node, including native allocations. It samples the cgroup file cache and the logical size of scratch files every 50 ms. It checks for child processes. An event is a charged scheduler observation, turn, or transition, not necessarily a user action.

Each full workload has one warmup and three timed runs. Compare forecast digests, assessment payload digests and HTML bytes. The saved assessment's runtime receipt can vary. Use a result only after a successful exit and verified output digests. A refused limit, handled interrupt before publication or failed parent directory sync leaves no published result. After an abrupt stop, do not count files without a successful receipt. Retry in a new directory. Keep receipts and the first failure outside the checkout.

## Pinned components

| Component | Version | License and scope |
| --- | --- | --- |
| [Node.js](https://github.com/nodejs/node/blob/v26.14.0/LICENSE) | 26.14.0 | MIT with bundled notices. Runtime for all probes. |
| [SQLite](https://sqlite.org/copyright.html) | 3.54.1 | Public domain. The offline adapter uses Node's bundled binding. |
| [Zod](https://github.com/colinhacks/zod/blob/main/LICENSE) | 4.6.7 | MIT. Strict decoding and JSON Schema export. |
| [YAML](https://github.com/eemeli/yaml/blob/v2.9.1/LICENSE) | 2.9.1 | ISC. Bundled AST parser for restricted scenario input only. |
| [PostgreSQL](https://www.postgresql.org/about/licence/) | 17.12 | PostgreSQL License. Disposable storage probe only. |
| [pg](https://registry.npmjs.org/pg/8.23.1) and [pg types](https://registry.npmjs.org/@types%2fpg/8.23.1) | 8.23.1 | MIT. Lab client only. |
| [Playwright and Playwright Core](https://github.com/microsoft/playwright/blob/main/LICENSE) | 1.64.1 | Apache-2.0. Pins Chromium revision 1248 for the browser lane. |
| Chrome for Testing, lab only | 156.0.8078.4 | Separate from Playwright. The binary's `ABOUT` points to `chrome://credits` for third-party notices and `chrome://terms` for its terms. See the [versioned Chromium source license](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.4/LICENSE). No browser ships with the CLI. |
| [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server) | server 14.1.0, browser 14.0.0 | MIT. WebAuthn options, ceremonies and verification. |
| [NID WebAuthn Emulator](https://registry.npmjs.org/nid-webauthn-emulator/0.2.18) | 0.2.18 | MIT. Software authenticator only. |

The lockfile pins the JavaScript dependency tree. The CLI includes `dist/bom.cdx.json` and `dist/THIRD-PARTY-NOTICES.txt` for bundled code. These notices do not grant LatchMap publication rights. See the [maintainer decisions](decisions.md#project-decisions) and [contribution rules](../CONTRIBUTING.md).

## Phase 3 observations

Tested `ffda939de8495a86e63abeedf17610fa9b2a13a1` in a clean checkout on Linux 7.3.5 x64 with Node 26.14.0, pnpm 10.34.9, and npm 11.21.3. A frozen install and `pnpm check` passed (16 tests, no skips). The SHA-256 of `pnpm-lock.yaml` was `69d682aef399301af82cbf4dd36d1033b37284e378da2d7b5b979bddeb1fb232`.

| Probe | Expected and observed result | Limit |
| --- | --- | --- |
| Offline stream and SQLite | 130 synthetic UTF-8 records across chunk boundaries. Two scopes retained 129 distinct IDs and rejected one duplicate. A separate constraint error did not count as a duplicate. Streaming and insertion took 2.80 ms. | One small local run, not a scale benchmark. The scratch transaction needs no durable commit. |
| Schema export | Zod emitted a closed draft 2020-12 object in 1.26 ms. The required fields, enum, and string length matched the expected schema. Zod accepted the valid example and refused five invalid cases. | This checks export. Independent validation of public files belongs to Phase 4. |
| Clean CLI install | The installed command printed `0.0.0`. Tarball SHA-256: `123ca9cd886d458b274b9ad7a7f76314a1b322a77123d48c3f82a99ce8d00525`. | Local, private package; no public installation or release. |
| PostgreSQL storage | PostgreSQL 17.12 returned exact `bytea` values of 0, 4, and 513 octets, including NUL and high bytes. TCP was disabled. | Storage observation only. |
| Chromium virtual authenticator | Chrome for Testing 156.0.8078.4 created an ES256 key (COSE `-7`, P-256). SimpleWebAuthn verified registration and a fresh assertion. Both required user verification. | Disposable profile and CTAP2 virtual authenticator, not a physical device. |
| NID software authenticator | Its RSA key registered as RS256 (COSE `-257`). The server verified a fresh assertion using that key. Both ceremonies required user verification. | Software protocol observation, not Chromium support for RS256. |
| ML-DSA-44 | The server library reported runtime support for Web Crypto verification. | No ML-DSA key, signature, browser ceremony, or hardware observation. |

`pnpm test:browser` runs both conventional algorithms. It reads the COSE algorithm from each verified key, rather than reporting the offered option. These are separate successful ceremonies; they do not prove migration, recovery, or survival across a restart. A missing browser or PostgreSQL binary made its required probe exit 1.

The first install attempt used a system npm shim running Node 22.23.5. It correctly refused the CLI's engine requirement. Using [the npm bundled with Node 26.14.0](https://github.com/nodejs/node/blob/v26.14.0/deps/npm/package.json) resolved it without relaxing the engine constraint.
