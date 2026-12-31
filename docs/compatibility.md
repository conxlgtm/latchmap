# Compatibility probes

Can I try LatchMap without installing anything? [Try the interactive example](https://conxlgtm.github.io/latchmap/#check) to see which passkey a sign-in record can identify. For a local check without an inventory, start with [Doctor](doctor.md).

Run the CLI on Linux x64 or native Apple Silicon macOS. Use a supported local filesystem. On macOS, use local APFS with ownership enforced. Windows is unsupported. Check the release notes for the platforms verified for a specific archive.

## Setup downloads

Node.js 26.14.0 is the tested consumer version. Other Node versions are unverified. Use its bundled npm. The source build separately pins pnpm and Zig. If the install reports the wrong Node version, check which npm your shell runs.

| Task | Stage before going offline |
| --- | --- |
| Approved local CLI install | The pinned Node runtime with its bundled npm and the approved local tarball. The package bundles its runtime code and examples. No provider, browser, or PostgreSQL download is needed. |
| Source checkout | The checkout, pinned Node and pnpm, Zig 0.15.2, and the frozen workspace dependencies. `pnpm install --frozen-lockfile` can download packages unless they are cached. |
| Database and browser probes | Install PostgreSQL 17 for storage and lab probes. Stage the pinned browser and its system libraries for browser probes. The software authenticator comes from the workspace install. |
| Release verification | Stage the lane tools and inputs as described below. The dependency check contacts the public npm registry. |

Zig builds the packaged Apple Silicon module. The installed CLI does not need Zig. To stage the compiler from the checkout root:

```sh
sh tools/install-release-zig.sh "$HOME/.local/opt/latchmap-zig"
export PATH="$HOME/.local/opt/latchmap-zig:$PATH"
```

Use a new directory with an existing parent. Start with an official Node distribution that includes its C headers.

## Other platforms

Linux x64 in WSL is unverified. If you try it, use the distribution's own filesystem and shell, not `/mnt/c`, PowerShell, or `cmd.exe`. Do not bypass a filesystem safety check.

## Read results without color or a hosted viewer

Use `--no-color` for terminal reports. Read the state labels and reason IDs instead of relying on color. Use `report --format json` to read the validated fields in a local editor or assistive tool.

Open saved HTML from disk. Use heading and table navigation, text search, or zoom. The report needs no script or network access. If HTML does not work with your reader, use the terminal or JSON form. Keep full reports private in every format. See the [saved-report contract](file-contracts.md#saved-reports) for commands and privacy limits.

## Run the probes

On Linux x64, install `strace` and stage the dependencies before running the offline install check:

```sh
pnpm install --frozen-lockfile
pnpm test:compat:offline
```

On Apple Silicon, use the native check instead. From a clean checkout at `REVISION`, put the approved `release.tgz` in the owner-only `EVIDENCE` directory. Set `BATCH` and the approved `LATCHMAP_PACKAGE_SHA256` and `LATCHMAP_SEMANTIC_SHA256` digests described under [release verification](#release-verification):

```sh
node tools/release-run.ts run cli-darwin-arm64 "$REVISION" "$BATCH" "$EVIDENCE"
```

Use the native Node runtime and local APFS. Do not rerun with more permissions if the native check rejects a filesystem or Node permission mode. Run the full workspace and generic install checks on Linux x64.

For the source-only database and browser probes, use disposable local state. Do not use a live provider or personal browser profile. Install PostgreSQL 17 and the browser system libraries first. Playwright downloads Chromium unless its pinned build is already present.

```sh
pnpm test:db
pnpm --filter @latchmap/test-harness exec playwright install chromium
pnpm test:browser
```

The offline check builds a local CLI archive. Its results apply only to those bytes. Keep the archive private. It installs the tarball in a fresh directory with an empty npm cache, scripts disabled, and the registry offline. It validates a synthetic manifest and runs both assessments without Node network access. The Linux artifact check uses `strace` to deny socket creation while allowing file sync. Node's [permission model](https://nodejs.org/api/permissions.html#file-system-permissions) disables `fsync`, so the CLI refuses to write reports under that model instead of skipping the flush.

The native macOS probe denies network access. Read-only cases also run with writes denied by the OS. A separate probe checks that the native module refuses file operations under Node's permission mode, even with add-ons allowed. The CLI rejects APFS volumes that ignore ownership.

The database probe needs a non-root Linux user and writable `/tmp`. Place PostgreSQL 17's `initdb` and `pg_ctl` on `PATH`, or set `PG17_BINDIR` to their directory. The probe starts its own cluster and private Unix socket. It does not connect to an existing server.

Run `pnpm test:lab:isolation` separately to check the [reference lab lifecycle and isolation](local-lab.md). It requires PostgreSQL 17's `postgres` and `initdb`. It does not run a browser ceremony.

Run `pnpm test:lab:privacy` with `strace` and PostgreSQL 17 in an isolated Linux environment. Keep the network restricted to loopback and do not mount a host name-service socket. The runner refuses live NSS socket paths. It reports counts and deletes its private syscall capture. The trace checks attempted destinations. It does not enforce network isolation.

For the strict write check, use a recent `setpriv` with Linux Landlock. Run `pnpm test:lab:privacy --write-boundary` in a disposable environment with a read-only root and workspace, private `/tmp` and `/dev/shm`, and a separate empty owner-only mount at `/privacy-fence-control`. The runner permits lab writes only to the disposable temporary mounts. A control checks that the kernel blocks creation in the separate writable mount.

After `pnpm build`, run `node tools/check-cli-install.ts --write-boundary` in the same type of isolated environment. Allow execution from its private scratch so the installed launcher can run. The packaged command can write only to its test output and scratch directories. The normal CI probe reports the write fence as not run.

Use the pinned Chromium build, not the system browser. If you staged it elsewhere, set `PLAYWRIGHT_BROWSERS_PATH` to its installation. See the [Playwright installation instructions](https://playwright.dev/docs/browsers).

`pnpm test:browser` checks separate ES256 and RS256 ceremonies. It reads the COSE algorithm from the verified key, not the offered option. The Chromium virtual authenticator checks ES256. The [software authenticator](https://github.com/Nikkei/nid-webauthn-emulator) checks RS256 at the protocol level. These checks do not establish Chromium RS256 support, physical device support, migration, recovery, or survival across a restart. A missing required browser or PostgreSQL binary is a probe failure.

## Release verification

Use the [verification workflow](../.github/workflows/check.yml) and [required lane matrix](../tools/release-matrix.ts). The merge profile requires the Linux x64 workspace, pack, CLI install, and live PostgreSQL and Chromium smoke lanes. The scheduled profile also requires the native Apple Silicon macOS lane, strict write fences, the full lab, dependencies, docs, and a small performance run. That small run does not qualify a release.

Keep receipts outside the checkout. Use one batch ID, a clean checkout at the exact tested commit, and a private directory. Each lane keeps its first receipt and refuses to replace it. Keep downloaded receipts in their separate artifact directories. The verifier rejects file name collisions. Receipts retain the actual Vitest results, generated history ranges, fault controls, and observed lab race counts. A failed or skipped test, or a missing lane, blocks approval.

Use the same Node and pnpm pins on each host. Install the pinned Gitleaks and Linux `strace` with `tools/install-release-scanner.sh` and `tools/install-release-strace.sh`. The boundary receipts record the effective `strace` and `setpriv` versions. The dependency check contacts the public npm registry. The assessments and live lab checks do not contact it.

Build the lab image with `tools/release-lab.Dockerfile`. Pass the host UID and GID as `RUNNER_UID` and `RUNNER_GID`. Use `tools/release-lab-container.sh` with the pinned browser cache. The launcher uses a read-only checkout, disposable browser home, and no external network. Run `lab-full-1`, `lab-full-2`, and `lab-full-3` in order on the same revision. Stop at the first failure. Keep that receipt and investigate before starting a new batch.

The maintainer sets `LATCHMAP_SCALE_RUNNER` to the approved Linux runner label and `LATCHMAP_SCALE_VOLUME` to a dedicated SSD scratch directory. Use the protected scheduled workflow. Its launcher requires four CPUs, an 8 GiB cgroup with no swap, a separate SSD scratch mount with at least 20 GiB free, and only loopback. The receipt records the observed environment, not the scratch path. Receipt fields alone do not prove which runner produced them.

For a release, use the `candidate` profile. Set `REVISION` to the tested commit, `BATCH` to the receipt batch ID, and `EVIDENCE` to the private evidence directory. Set `BENCHMARK` to the exact full `runs.ndjson` dossier. Inspect the receipt index:

```sh
node tools/release-run.ts index receipts "$REVISION" "$BATCH" "$EVIDENCE"
```

The command prints a filename-sorted map of receipt hashes with a final newline. Record the SHA-256 of the complete output from the approved snapshot.

Before running the verifier, export these independently approved digests. Do not take them from an untrusted download.

| Environment variable | Approved bytes |
| --- | --- |
| `LATCHMAP_PACKAGE_SHA256` | CLI tarball |
| `LATCHMAP_SEMANTIC_SHA256` | Semantic output from the Linux parity run |
| `LATCHMAP_BENCHMARK_SHA256` | Full benchmark dossier |
| `LATCHMAP_RECEIPT_INDEX_SHA256` | Complete receipt index output |

```sh
node tools/release-run.ts verify candidate "$REVISION" "$BATCH" "$EVIDENCE" "$BENCHMARK"
```

If an approved verifier comes from a different checkout, set `LATCHMAP_EVIDENCE_SOURCE` to the absolute path of the clean checkout at `REVISION`. Only `run performance` and `verify candidate` use this setting. Record the verifier revision separately. Keep any first failure and the original measurements.

The verifier rejects altered receipts, stale evidence, a different revision, missing lanes, duplicate receipts, and changed artifact digests. Use only protected runs or maintainer-controlled runners. The protected scheduled workflow checks downloaded artifact hashes. Preserve candidate checks and maintainer sign-off. Keep failed receipts and private logs outside public artifacts.

A release requires the exact candidate to pass on native Apple Silicon. An install or help command alone does not count. Native Windows and physical authenticator support are outside this check. A fresh GPT-6.2 Astra Max technical review and the owner's personal review are required before release.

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

The npm package is `@latchmap/cli`. The owner handles registry access and publication separately. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and [provenance](https://docs.npmjs.com/generating-provenance-statements/). Keep candidate artifacts private. Even [staging a new npm name](https://docs.npmjs.com/staged-publishing/) can expose it.

## Scale and interruption checks

Finish the package, installed guide and native checks before starting the full benchmark. During repairs, run only the checks affected by the change. If a packed file changes, check the new archive even when the change is only documentation.

Rerun the full benchmark when the measured code, workload fixtures, tools, resource limits or reference environment change. Reuse a measurement across revisions only if the verifier proves those inputs match and records both revisions. The current verifier accepts a benchmark only from the exact frozen revision. Later ledger or contributor-only commits do not invalidate an unchanged frozen source and archive.

Use a clean checkout with the frozen dependencies and pinned Node. Use Linux x64 with four CPUs, an 8 GiB cgroup with no swap, and only loopback. Put the private run directory on a local SSD with at least 20 GiB free. For the full run, give the non-root runner a separate, empty, owner-only 2 MiB `tmpfs`. Install pinned `strace` to observe the physical disk-full error. The run directory must not exist.

```sh
python3 tools/scale-benchmark.py /approved-ssd/new-run \
  --revision TESTED_COMMIT --low-disk /private-small-tmpfs
```

Use `--smoke` in the same cgroup namespace for the 128-account check. It does not need the small `tmpfs` and makes no scale claim.

The runner creates synthetic fixtures before timing. It runs generated, resolved cohort, and indexed stream simulations through the same scheduler. The mixed workload also evaluates the original snapshot and publishes JSON and HTML. The report separates the modeled timeline from the assessment. The resolved cohort and stream reuse the same baseline traits. Only the verifier derives the expected rows again.

`runs.ndjson` records each attempt, including refusals. Timing starts before Node starts and ends after file and directory sync. The runner uses the operating system's peak RSS for Node, including native allocations. It samples the cgroup file cache and the logical size of scratch files every 50 ms. It checks for child processes. An event is a charged scheduler observation, turn, or transition, not necessarily a user action.

Each full workload has one warmup and three timed runs. Compare forecast digests, assessment payload digests and HTML bytes. The saved assessment's runtime receipt can vary. Use a result only after a successful exit and verified output digests. A refused limit, handled interrupt before publication or failed parent directory sync leaves no published result. After an abrupt stop, do not count files without a successful receipt. Retry in a new directory. Keep receipts and the first failure outside the checkout.

Keep each B3 warmup's `published/assessment.json` in its original run directory next to `runs.ndjson`. When the package version differs from the reference, the verifier checks the saved file against its recorded hash and the tested version. It substitutes only the reference version when comparing historical payload digests. It does not change the saved report.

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

The lockfile pins the JavaScript dependency tree. The CLI includes the Apache-2.0 license for LatchMap, plus `dist/bom.cdx.json` and `dist/THIRD-PARTY-NOTICES.txt` for bundled code. See the [maintainer decisions](decisions.md#project-decisions) and [contribution rules](../CONTRIBUTING.md).
