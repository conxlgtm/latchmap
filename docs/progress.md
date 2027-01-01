# Phase evidence

An empty or pending row makes no claim. Record a completed gate only after it passes. Keep the tested commit separate from the later edit that records it. Link a short receipt with the fixture and toolchain, commands or review method, expected and observed results, limitations, and next phase.

| Phase | Status | Owner and reviewer | Tested commit | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Complete; owner removed the formal reader check | Implementing assistant; tabletop reviewers: LetterReader and StateReviewer (AI) | `132183df6ae515511e41bc900bedc192b1500746` | [Three walkthroughs](phase-1-review.md) · [Owner decision](design.md#report-screenshots) |
| 2 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP02Astra`) | `cd1b5ac4036350540184d156a46c648695348753` | [Original checks](#workspace-checks) · [Review fixes](#phase-2-review-fixes) |
| 3 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP03Astra`) | `ffda939de8495a86e63abeedf17610fa9b2a13a1` | [Compatibility matrix and reproduction](https://github.com/conxlgtm/latchmap/blob/402e5b8c8dd7f74c813729c6b971e2754df538f9/docs/compatibility.md#phase-3-observations) |
| 4 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP04Astra`) | `37afee11729b371b880394e3cf868c7445e6914f` | [File contracts](file-contracts.md) · [Conformance](#phase-4-conformance) |
| 5 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP05Astra`) | `c83ee812307306c90ffb73e02490300ae86d0305` | [CLI and filesystem checks](#phase-5-cli-and-filesystem) |
| 6 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP06Astra`) | `3a5821c9b8f525cf7122f6b123379e2195a8ed2f` | [Account facts](account-model.md) · [Model verification](#phase-6-account-model) |
| 7 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra (`CloseP07Astra`) | `911d5b8da1c919a7b34f604d26abe117649a79f4` | [Registry and decision cases](capabilities.md) · [Verification](#phase-7-scoped-capabilities) |
| 8 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `968b234b576aa9b75e2efe3ae45ac074bbde3748` | [Policy decision cases](policy.md) · [Verification](#phase-8-policy-and-incident-history) |
| 9 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `03434e503d7af2350e981affbb12ac1ff11c7aba` | [Transition checks](#phase-9-guarded-replacement) |
| 10 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `33be37507ce285434ccd302d1fc7843499cc3966` | [Paired cutoff checks](#phase-10-cutoff-classification) |
| 11 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra Max | `87967b5853659d9bf2fcfaf173a4f0060eaa7042` | [Offline assessment checks](#phase-11-first-assessment-command) |
| 11A | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `92a1672dc11eb9e05efb17f7e72cf8631f7bd988` | [Pilot scope](#phase-11a-supabase-auth-pilot) |
| 12 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `66852bc2b88b115e6f248489e1db95cf6fe74d5e` | [Scenario and generation checks](#phase-12-scenario-files-and-synthetic-generation) |
| 13 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `c3257ac8c2a3fb39ceb4ab7dd8f1350110513276` | [Draw and replay checks](#phase-13-indexed-draws) |
| 14 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `090eb29ac5af03481a839a714e3113a340094bcf` | [Virtual-time checks](#phase-14-ordinary-replacement-in-virtual-time) |
| 15 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `1eea1098c116363b3d4b36979a4975f9510deedd` | [Strategy comparisons](#phase-15-strategy-and-incident-comparisons) |
| 15A | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `d40e966cd6476a78290aebecb184542a4663e498` | [Clean consumer trials](#phase-15a-coding-agent-use) |
| 16 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `f426a2a1351c86aff20973d0e5563d70a6da0ffd` | [Faults and recovery workload](#phase-16-operational-faults-and-recovery) |
| 17 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `42632d29974f1db3f5a80d8bfb351b30f396106d` | [Time series](#phase-17-time-series-and-goal-attainment) |
| 18 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `24406f88b7df3dca53f9cb99d9763394a8704e13` | [Joint cohorts and bounds](#phase-18-cohort-totals-and-allocations) |
| 19 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `f99e377937b670cb21ede575995cb0687c08af7a` | [Sensitivity and paired runs](#phase-19-sensitivity-and-paired-runs) |
| 20 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra Max | `76ce4437fd2263e77883613249485921d75fb0c6` | [Oracle, scale smoke and consumer trial](#phase-20-independent-simulator-oracle) |
| 21 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `4a5211ac54e8c4da9898fc4e91929565be349e9e` | [Inventory import conformance](#phase-21-json-and-line-inventories) |
| 22 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `6b5898a88d456fececd6b532395936428ab1f592` | [CSV import parity](#phase-22-relational-csv-import) |
| 23 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `6150bda961a783aefb66d704e436f3511166df42` | [Indexed import integrity](#phase-23-private-scratch-and-integrity) |
| 24 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `be9243e891885f1388696724d7e335355d1b8b01` | [Partial provider workflow](#phase-24-partial-provider-workflow) |
| 25 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `8d9e8277a246b64adfac11509e83d69eb1a6967b` | [Compiled audit](#phase-25-compiled-audit) |
| 26 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `e2d3ce17a8c8dedad32c02e7f650a4efa619e80c` | [Readiness rules](#phase-26-readiness-rules) |
| 27 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `cf46898e744394dbb86f6778b12087df2964501a` | [Size and transport](#phase-27-size-and-transport) |
| 28 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `95af9f3d514eff215fae55250ac21c79c7de4c99` | [Selected source inspection](#phase-28-selected-source-inspection) |
| 29 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `5baa82c1a771ee80f0cda0d445c7e33fe56a0e33` | [Integrated evidence](#phase-29-integrated-evidence) |
| 30 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `f209f3dd4dbfa065ef0b2331452a905a1597f9cc` | [Saved results](#phase-30-saved-results) |
| 31 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `5eb58fd0f2353a22ebe11f44bd3d7b659e7142c2` | [Offline HTML](#phase-31-offline-html) |
| 32 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra Max | `cfae9da1ad10fbdb485667a7f59f5bbe29f62083` | [Comparison and CI gates](#phase-32-comparison-and-ci-gates) |
| 33 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `8234aa2aafbd671408908d7eaa783dcd6645e27a` | [Local lab isolation](#phase-33-local-lab-isolation) |
| 34 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `e963b15c54ace62bda4f143f66c8b323c66d1d3d` | [PostgreSQL storage](#phase-34-postgresql-storage) |
| 35 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `750971a6f307426004de46d6164a280cba01b461` | [Lab authority](#phase-35-lab-authority) |
| 36 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `253af9a2aa99b625e93e2e4d89d2a316f65bf55f` | [Conventional WebAuthn](#phase-36-conventional-webauthn) |
| 37 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `e97a33e42516b4c5b7aaa84664c8db05c5ca8898` | [Ordinary replacement](#phase-37-ordinary-replacement) |
| 38 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `02e8bbf9d26b14ca37382cdb686765919be4da43` | [Emergency distrust](#phase-38-emergency-distrust) |
| 39 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `ee27bc05d4d617f8648a913a343dbddf10fc8be8` | [Browser rotation control](#phase-39-browser-rotation-control) |
| 40 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `6f2a718c4df504904692b5af3594b23756f12e32` | [Browser algorithm change](#phase-40-browser-algorithm-change) |
| 41 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `3207b8559891342d10fc11bc29ff901cd01b209d` | [Durable fault boundaries](#phase-41-durable-fault-boundaries) |
| 42 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Astra Max | `d55e18588acd0a4b94b2fbb1c3c095f3b325c58e` | [Lab reconciliation](#phase-42-lab-reconciliation) |
| 43 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `3e43edcb88118d3dc11a8d23ceef2f9798097306` | [Privacy checks](#phase-43-privacy-and-untrusted-inputs) |
| 44 | Complete | Implementing assistant; independent reviewer: GPT-6.2 Sol Max | `7fb1092441aac76ae4d7d66ea48bcac0907577a7` | [Scale evidence](#phase-44-scale-and-interruption) · [Run procedure](compatibility.md#scale-and-interruption-checks) |
| 45 | Local verification complete | Implementing assistant; prior independent reviewer: GPT-6.2 Sol Max | `32f346ebb91c2874a3cebadfb490583714711320` | [Engineering candidate](#licensed-engineering-candidate) · Protected workflow linted locally. |
| 46 | Complete | Implementing assistant; prior independent reviewer: GPT-6.2 Sol Max | `32f346ebb91c2874a3cebadfb490583714711320` | [Engineering candidate](#licensed-engineering-candidate) · Source and installed guides passed. |
| 47 | Complete | Implementing assistant; prior independent reviewer: GPT-6.2 Sol Max | `32f346ebb91c2874a3cebadfb490583714711320` | [Engineering candidate](#licensed-engineering-candidate) · Exact Linux x64 and Apple Silicon installs passed. |
| 48 | Deferred | | | Recommended post-release user feedback. No independent human rehearsal is claimed. |
| 49 | Exact candidate passed | Implementing assistant; independent reviewer: GPT-6.2 Astra Max | `f2d5cb05e3915872554862a9f2f42cb20d198a37` | [Frozen archive](#launch-polish-and-feature-freeze) · All 13 exact receipts passed. |
| 50 | Publication verified | Maintainer | `f2d5cb05e3915872554862a9f2f42cb20d198a37` | [Public tag and matching npm archive](#published-cli-100) |
| 51 | Public install and latest tag verified | Maintainer | `f2d5cb05e3915872554862a9f2f42cb20d198a37` | [Linux install and limits of verification](#published-cli-100) |
| 52 | Maintenance handoff unconfirmed | Maintainer | | [Open launch records](#published-cli-100) |

## Passkey answers in the live demo

After publication we reproduced a problem in the [interactive example](https://conxlgtm.github.io/latchmap/). Choosing **Can’t tell** on the first step selected that answer on the next two steps. At `5e6c87f72ad54dea9638783f39b7abef4bd07d3e` each step has its own choices. Changing steps clears the previous answer, including on a return visit. With scripts disabled, a step can remember its own answer but cannot apply it to another record. The fix is confined to the demo. The 1.2.0 tag and npm package are unchanged.

The new regression check found one checked answer instead of zero on the second step of the published file. Chromium 156 passed all nine answer combinations and the keyboard checks on the revised file, from disk and over loopback, with scripts on and off.

## Published CLI 1.2.0

On 1 January 2027 we published [LatchMap Doctor 1.2.0](https://github.com/conxlgtm/latchmap/releases/tag/v1.2.0) from [`47d11da5c837d0816f1d708f0bf24925da58fed8`](https://github.com/conxlgtm/latchmap/commit/47d11da5c837d0816f1d708f0bf24925da58fed8). The [annotated tag](https://github.com/conxlgtm/latchmap/tree/v1.2.0) points to that commit. Two clean builds produced identical 97-file archives. The [public npm download](https://www.npmjs.com/package/@latchmap/cli/v/1.2.0) matched the reviewed archive byte for byte. Its SHA-256 is `529edd47b3c69de84415cbd0e633d43a489e27d8c66b6caacf968c26af0c8fc6`.

The [Linux check](https://github.com/conxlgtm/latchmap/actions/runs/53040444135/job/164238313156) passed after we fixed the demo layout on narrow screens. With Node 26.14.0, npm 11.21.3 and pnpm 10.34.9 on Linux x64, the workspace suite passed 1,679 tests. The extended run passed 1,688 tests including 10,000 generated histories. Each of three consecutive lab runs passed 14 checks.

The first million-account warmup exceeded the 1,200-second limit. We kept that failure and repeated the checks on the same revision with the same limits. All eight benchmark plans finished. The three timed million-account runs took 935, 934 and 955 seconds. We could not isolate the cause of the first timeout.

Twelve of the 13 release checks passed. The standard verifier reported the missing native Apple Silicon receipt. The owner waived that check and its place before the benchmark for 1.2.0 only. Native Apple Silicon remains unverified. Independent review found two errors in the release instructions. We corrected the order of the public checks and made the release notes check read the file used for publication. We verified both fixes before publication.

The registry initially returned 404 for the new version. After it became available, clean installs of both the pinned version and `latest` reported 1.2.0. The two independent suites passed 29 and 23 calls on the installed CLI with network access blocked. We checked the CI example, installed guides, skill and migration commands. We also checked 16 links against nine tagged files.

The [Pages workflow](https://github.com/conxlgtm/latchmap/actions/runs/53196707342) deployed the [interactive example](https://conxlgtm.github.io/latchmap/) from the release commit. The served HTML matched the Git file. We checked the three sign-in examples and the F and G migration cases at phone and desktop widths. Both copied commands worked in empty directories. Manual selection worked when the browser refused clipboard access.

## Doctor 1.2.0 development checks

On 31 December 2026 we checked [the first two Doctor examples](doctor.md) and the migration exercises on Linux x64. We used Node 26.14.0, npm 11.21.3, pnpm 10.34.9 and Zig 0.15.2.

At `0d07db8c7f72cf3258489d7535b48ad62ef863bb`, a table with user verification and scope fields but no credential reference prompted readers to check fields they already had. An ambiguous change pointed only to the first declaration. A combined check passed without mentioning the unsupported second handler. Six checks in the first run reproduced those problems.

Doctor now points to the missing reference, shows the number of distinct locations and names selected files with no reported location. The combined check still passes on the recognized reads. Checking each handler separately catches the unsupported one. Both examples leave runtime writes unverified.

- The focused run passed 391 tests. At `f5b7720d39c8b082a2d1fde9f0836c6e05816b69`, the extended run passed 1,688 tests in 101 files, including 10,000 generated histories. Three consecutive PostgreSQL 17.12 and Chromium 156.0.8078.4 runs passed 14 checks each. Each run saw 50 overlapping registration pairs and no duplicate effects.
- Independent GPT-6.2 Sol Max review found that the example commands failed when a parent of the temporary directory had a mapped owner. It also found that the demo test expected a browser binary missing from CI. We reproduced both failures. The corrected examples run inside the private directory, and the demo test uses the full Chromium build that CI installs.
- A second review verified those changes at `35400d179b32788c13a75338afae512345cdd6a6` and found the same path problem in the private assessment recipe. The revised recipe keeps the original input paths and writes from inside a new private directory. We checked absolute, relative and mixed paths with spaces. Missing inputs failed without leaving a result.
- At `032c4b0f821b09a73a07f6fc047baaef02d2dcfc`, `pnpm check` passed 1,679 tests in 101 files. Two clean builds produced identical 97-file archives. The Linux install, strict write restrictions and installed guide checks passed. Both independent suites passed on the build and on the installed executable, with 29 and 23 calls per launcher. A private registry served the archive to the pinned npm commands with empty caches. The older 1.0.0 and 1.1.0 packages ran the Supabase example and stopped at the Doctor version check.
- Two follow-up reviews found cases where the shell changed a relative input path. At `8a4b756179619173d25d2f7d8f6b3630c306bc0c`, the usual directory link worked, but Bash could still leave two leading slashes. At `5ce5d27ab5e89ef30d4b00c6cb1151c948317538`, the installed recipe checks the physical working directory before it builds an absolute path. We tested ten cases in each of `sh` and `zsh`, including starting at the filesystem root. Both shells still rejected explicit links to files or directories. Only the bundled skill changed in the archive. A fresh review confirmed the correction. Both builds matched, and the 1,679 workspace tests, strict install and both independent suites passed again.
- Chromium passed from disk and over loopback, with and without JavaScript. We checked both clipboard commands, manual selection, keyboard use, phone and desktop layouts and 200% zoom. Firefox 157 and Linux WebKit 27.2 passed shorter navigation checks. These were automated runs. We did not test Safari on a physical device.
- The [Linux job](https://github.com/conxlgtm/latchmap/actions/runs/53038973900/job/164233453415) passed merge verification but failed the demo check. With wider fonts at 390 × 844, the migration explanations reached pixel 848. The verified event also moved the Doctor button down 15 pixels. At `0fae5642839ef1ad4e9fd72ae05431d47fd595c6`, the explanations fit within 825 pixels and the button stayed in place for all nine combinations of stage and answer. The extra phone check failed on the old page. The corrected page passed in Chromium from disk and over loopback, with and without JavaScript. All 1,679 tests in `pnpm check` passed.

These results cover development builds. See [Published CLI 1.2.0](#published-cli-120) for the final checks and platform limits.

## Doctor development build

On 31 December 2026 we tested the local [Doctor](doctor.md) changes on top of `e77d4c24c6ac88f784b17d97fdd71df707e2eb82`. The SHA-256 of the 49-file manifest was `70c46f07a692d7a858b8d143f9b31650cab1a0a33fe41726a17eaaf52b60af10`. We ran `sha256sum` on each changed or new file in byte order by relative path, then hashed the output. This excludes this ledger and an unrelated local ignore file change.

The synthetic login table lacked a credential reference. Requiring `event-link` and `event-uv` returned 1. Adding the reference and Boolean field to the same event changed the exit to 0. Both reports left runtime evidence unverified. Reading the two fields in a callback did not establish a write or change any assessment.

Two independent GPT-6.2 Sol Max reviews found nine issues. We fixed illegal await handling, writes through brackets, data commands in SQL rules, parser limits on malformed files and the scope of a UV column change. We also fixed the temporary paths in two guides, called out missing login tables in the summary, described the field without implying a join and required private limits files for Doctor. Regression tests also cover empty app configurations, unfinished expressions and unidentified SQL statements.

After these fixes, Linux x64 with Node 26.14.0, npm 11.21.3, pnpm 10.34.9 and Zig 0.15.2 passed the following checks.

- `pnpm check` passed 1,664 tests in 101 files. The focused run passed 376 tests, including the existing source audit, Supabase and Orchard cases.
- `pnpm test:compat:offline` and a separate `node tools/check-cli-install.ts --write-boundary` run checked the same 97-file archive. All 24 privacy cases passed with the write restriction active. The external checker passed all 29 invocations against both the build and a fresh offline install.
- `node packages/test-harness/test/run-demo.ts` passed in Chromium 156.0.8078.4 from disk with and without scripts and on loopback. We checked both examples, all three migration states, keyboard navigation, touch input and 200% zoom.

This is a local development check. It does not cover native macOS, a live provider, physical authenticators, a release benchmark or an independent human trial. The published 1.1.0 CLI predates Doctor.

## Published CLI 1.1.0

On 31 December 2026 we tested `933a7b856ec890050f09d3d13ebd81bc30e3090d` on Linux x64 with Node 26.14.0 and pnpm 10.34.9. The [v1.1.0 tag](https://github.com/conxlgtm/latchmap/tree/v1.1.0) points to that commit. GitHub published [LatchMap 1.1.0](https://github.com/conxlgtm/latchmap/releases/tag/v1.1.0) at 18:02 UTC and marked it latest. We checked 14 versioned links in the release notes, npm README and skill against the seven tagged files and their headings.

The new install check first failed because the archive lacked Rolldown's third-party notices. We included the upstream file and compared the packaged notices with the installed dependencies. The first dependency audit then flagged the linter's dependency tree at `d9fa31b`. We stopped that batch, kept the failure and updated three transitive dependencies in the lockfile. The audit passed at `93c5eec` and on the current revision.

GPT-6.2 Astra Max flagged the failed audit and a separate setup issue. In an empty subdirectory, npm 11.21.3 changed the parent project's manifest. The new test in `tools/check-cli-install.ts` reproduced that change. Both quickstarts and the skill now use `--prefix "$PWD"`. We ran all three recipes offline inside a disposable project with spaces in its path. The parent manifest and dependency directory stayed unchanged. No parent lockfile appeared. We kept the previous receipts and started a new batch for the changed guides.

Review of `ef4395d` found that the private assessment ignored `LATCHMAP_CLI`. A synthetic trial ran a different executable on `PATH`. The corrected recipe used the selected launcher in a path with spaces. It stopped when that launcher was missing and used the approved fallback only when no launcher was set. Review also found that a staged Mac receipt could overwrite the returned file after its checksum passed. The private helper now rejects duplicates and hashes the final input. Tests confirmed it rejected both a duplicate and a wrong checksum.

- Two clean checkouts used `pnpm install --offline --frozen-lockfile --ignore-scripts` and produced identical archives. The CycloneDX 1.6 schema check passed. All 12 versioned guide targets matched the local files and headings.
- The [release runner](compatibility.md#release-verification) recorded 1,481 passing tests in `pnpm check` and 1,490 in the full run, including 10,000 histories. There were no failures, skips or retries. The Linux install, strict pack and installed guide checks passed.
- In the offline install, Orchard lost one direct sign-in under ES256 refusal and five under the wider policy. A limit of five passed with insufficient evidence, a limit of four blocked the change, and an invalid gate returned exit 2. The standalone Supabase example ran with both 1.0.0 and 1.1.0. The first standalone browser launch lacked a system library. In the pinned browser environment the demo passed offline with and without scripts and over loopback.
- The first install probe saw `unsafe-directory` instead of `INVALID_JSON`. In the isolated shell, the owner of `/home` mapped to UID 65534. The host saw UID 0 and rejected the same malformed row with `INVALID_JSON`. The host passed all 20 privacy cases and the release container passed the strict checks. The merge verifier rejected extra lanes and passed on the four required receipts. The separate 128-account smoke run passed in the reference environment.
- All three consecutive PostgreSQL and Chromium runs passed 14 checks each. Each run recorded 50 overlapping registration pairs with no duplicate effects.

Eleven of the 13 candidate checks passed. A second technical review of `93c5eec` found no additional blocker and noted where the Mac runner prints the receipt path. The new instructions identify both the path and checksum. The earlier Mac kits are obsolete. GPT-6.2 Astra Max cleared the Mac kit at `933a7b8` and identified a nested receipt directory the Linux helper could skip. The helper now stops if that entry exists. Tests covered a nested receipt, a dangling link, a duplicate at the top level and a checksum mismatch. We kept the raw receipts private.

On 31 December 2026 the owner authorized npm publication of this exact archive as a one-time exception for 1.1.0. Native Apple Silicon and the full benchmark remain **unverified**. The 13-check candidate verifier has no passing result. The normal release requirements still apply to future versions. The npm dry run matched the tested tarball and all 85 entries.

The [npm registry](https://www.npmjs.com/package/@latchmap/cli/v/1.1.0) recorded publication at 17:56 UTC and set `latest` to 1.1.0. The tarball initially returned HTTP 404. At 17:58 UTC it downloaded successfully and matched the tested archive byte for byte (SHA-256 `c6f1e2dbe90c1cfac45dabf562e95b20e89f46b13f1ba686ce96b47e0c90e982`). The registry SHA-512 integrity value matched. A fresh Linux x64 install of `@latchmap/cli@latest` with an empty cache and no login reported 1.1.0. All example checksums passed. The Supabase example gave four confirmed losses. Orchard gave one and five.

## Published CLI 1.0.0

The [GitHub release](https://github.com/conxlgtm/latchmap/releases/tag/v1.0.0) and [npm package](https://www.npmjs.com/package/@latchmap/cli/v/1.0.0) shipped on 8 December 2026. Earlier candidate notes describe the checks at that time. Use this record for the published bytes.

- On 31 December 2026 UTC, the public [tag](https://api.github.com/repos/conxlgtm/latchmap/git/refs/tags/v1.0.0) pointed to `f2d5cb05e3915872554862a9f2f42cb20d198a37`. The [registry](https://registry.npmjs.org/@latchmap%2fcli) listed 1.0.0 as `latest`. The [81-file tarball](https://registry.npmjs.org/@latchmap/cli/-/cli-1.0.0.tgz) matched npm’s SHA-512 integrity value and the [frozen archive](#launch-polish-and-feature-freeze) SHA-256 `c4cf7119e94d20c98e4e076ec4f1b216929c929c15f4cd303049da7709e2f574`. This comparison identifies the bytes. It does not verify a signature or attestation.
- A fresh Linux x64 install of the downloaded archive with Node.js 26.14.0, an empty npm cache, `--offline` and `--ignore-scripts` reported 1.0.0. The Supabase quickstart returned four confirmed losses out of seven. The archive predates Orchard. Earlier local builds also printed 1.0.0, so use the digest when identifying an old report or archive.
- The [public demo](https://conxlgtm.github.io/latchmap/) matched the HTML at [public main on that date](https://github.com/conxlgtm/latchmap/blob/fe08432b92957cfc9d0418c861f89333a03480e8/demo/index.html). That check preceded the [demo update](#who-loses-direct-sign-in). The [security page](https://github.com/conxlgtm/latchmap/security) offered private reporting and the form required sign-in. No report was submitted.
- These checks cannot establish the original promotion sequence, a full public install matrix, the first-day and seven-day reviews or assignment of maintenance duties. Those records remain unconfirmed. Future packages need [their own checks](compatibility.md#release-verification).

## Reading a passing check

Tested the local changes on `e963ff1573b3ccc972616111a614489904df6b7e` on Linux x64 with Node.js 26.14.0, pnpm 10.34.9 and TypeScript 6.0.3. The SHA-256 of `git diff --binary -- . ':!.gitignore' ':!docs/progress.md'` was `64affe67428c64888659f17d8876c3973b5c9504c1f0d39870229a31068a0c81`. This excludes the pre-existing ignore rules and this ledger.

- The [twelve-account check](file-contracts.md#why-can-a-check-pass-with-insufficient-evidence) first printed “Requested checks”. The regression in `compare-check.test.ts` now checks the warning on screen and in saved terminal and HTML reports. Four confirmed losses plus one possible loss met the limit of five on both CLI versions. Both returned 0 with partial evidence and `insufficient-evidence`. The roster condition passed at 12/12. A separate zero-unknown limit failed with two unresolved accounts. The two versions produced identical assessment and check payloads apart from the version and dependent digests.
- GPT-6.2 Sol Max found three issues. Closing stderr made the example script return 1 after saving a pass. The reminder now runs separately and the same test returned 0 with an identical private result. The lab diagnostic pointed to a missing development tag. The new regression in `command.test.ts` failed before the fix and the installed CLI now names the build checkout and exits 2. The changelog now describes schema compatibility and the effect of provenance on digests.
- Ran the built and installed Orchard and twelve-account recipes. Calling Node directly fixed a permission error in the checkout. Orchard gave one and five losses. The installed CI script returned 0 at five, 1 at four and 2 for an invalid gate with no check file. Both versions ran the Supabase skill with four losses out of seven. Synthetic COSE records confirmed the [source helper’s mapping limits](pilots/supabase.md#export-from-an-authorized-copy).
- `pnpm install --frozen-lockfile --ignore-scripts --offline` passed. No dependency, lockfile, compiler setting or type exception changed. `pnpm test:compat:offline` built with `tsconfig.build.json` and installed the same 85 files as a separate offline pack of `1.1.0-dev.0` (SHA-256 `e0588ae853a17403d71500a21bdd4549543c360fa8e7b7d71cb192e04af71d17`). Two initial isolation setups failed before the probe due to a missing mount point and an older Node on the isolated path. With a private control mount and the pinned runtime, `node tools/check-cli-install.ts --write-boundary --tarball "$archive"` passed all 20 packed privacy cases with no unexpected network calls or writes outside allowed paths.
- After review fixes, `pnpm check` passed strict type checking with `tsconfig.json`, lint, formatting, Markdown, 27 schemas, import checks and 1,481 tests in 96 files. These Linux checks do not qualify a release. Native Apple Silicon, scale, release notice review and an independent human rehearsal of the [decision worksheet](organization-export.md#what-should-we-record-before-a-cutoff) remain outside this run.

## Who loses direct sign-in?

On 31 December 2026, [GitHub Pages](https://github.com/conxlgtm/latchmap/actions/runs/52926181056) published the [interactive demo](https://conxlgtm.github.io/latchmap/) from `200675a3fcab0a8edff4c9b0afce332444b834c3`. The HTML matched the tested digest below. At 390 × 844 the live page showed four confirmed losses with sign-in evidence, three with proof for F and all seven unresolved with the export alone. None of the three views scrolled sideways. The [README screenshot](../demo/interactive-demo.png) captures the live sign-in evidence view at 1152 × 724 CSS pixels with the scrollbar hidden. The workflow publishes only the HTML.

The screenshot and README changes passed `pnpm build` and `pnpm check` on Linux x64 with 1,481 tests. The browser check below passed again offline and over loopback after using the project shell for Chromium’s shared libraries. The public phone check used a resized browser, not a physical phone.

The [offline demo](../demo/index.html) compares the seven synthetic Supabase accounts. With sign-in evidence, inventory flags B, C, E and G. The assessment finds B, C, E and F. Proof for F’s existing RS256 passkey leaves three confirmed losses. The export alone leaves all seven outcomes unknown. None of these selections changes the nine stored passkeys.

Tested the uncommitted files on `03789caa5900cd64e7fd310781d5c70f8db03ff5` with Node.js 26.14.0 and pnpm 10.34.9 on Linux x64. The existing `.gitignore` diff stayed unchanged (SHA-256 `49b49e8e69a4c0a9d0fea1c586d77227bf6f7c0565d1260920a5e49d63027b02`).

| Tested file | SHA-256 |
| --- | --- |
| [Demo](../demo/index.html) | `e12ebb7cfa0853dd59745fedd9de0f10c4cbc79b4fc03bb6df3b0b5292cf51f4` |
| [Browser check](../packages/test-harness/test/run-demo.ts) | `57bc20163ae51f4da16ded2e34aa1e8b344630764b1ae231c11d57c296ba4207` |

- Run `node packages/test-harness/test/run-demo.ts` with the workspace Playwright browser. Chromium 156 checked the rendered sets, totals, possible losses and all 21 account rows against the [independent oracle](../examples/supabase-oracle.json). Only the staged HTML loaded, both offline and under a loopback `/latchmap/` path. No request failed and the page logged no errors.
- At 1280 × 720 the previous F row started below the screen at about 955 pixels. Both explanations now fit at 1280 × 720, 1366 × 768 and 390 × 844. Reversing the proof kept the selector, markers and explanation headings in place. Checks covered narrow screens down to 320 pixels, touch emulation, keyboard focus, the accessibility tree, reduced motion, forced colors, bookmarks, reload and history. The radios and disclosures also work without scripts. Automatic selection from a bookmark uses JavaScript.
- The first browser check read no marker results because it passed an unevaluated function as text. The corrected check reads computed styles. A separate test with doubled text exposed tablet overflow and split phone labels. The layout now uses the available width in font units. The browser check repeats the doubled-text cases.
- `pnpm build`, `pnpm exec vitest run packages/cli/test/supabase-assessment.test.ts` (5 tests), `pnpm check` (1,480 tests in 96 files and 27 schemas) and `git diff --check` passed. The five documentation links match the previous page and the local headings. The CLI, fixtures, oracle and publication workflow are unchanged.

GPT-6.2 Sol Max independently checked the earlier version (HTML digest starting `e1fd1edc`, browser check `a2cb7b4a`). The reviewer confirmed the three outcomes and found three presentation issues. The circle key now precedes the diagram on phones. F’s inventory outline stays the same when the evidence changes. With scripts off, a bookmark names the option to select if it differs from the current selection. A separate partial-scroll test caught the bookmark offset moving the page on focus. Only the targeted label now gets that offset. The browser check covers all four fixes.

Firefox 157 also passed the scenario and interaction checks in a temporary run. Playwright reported the loopback documents but did not emit file navigation requests in Firefox. That run allowed an empty request log only for local files. WebKit lacked required system libraries, including `libjpeg.so.8`. No physical phone, screen reader, customer data or live deployment was involved.

## Orchard sign-in rehearsal

Tested local source `b6f05c1c2e5665b1f7db317dd1eaa2c4d0944b39` against `fe08432` on Linux x64 with Node.js 26.14.0, pnpm 10.34.9 and Zig 0.15.2. A pre-existing local edit to `.gitignore` stayed outside the change. The [walkthrough](orchard.md) records the dated source mapping and its limits.

- The unchanged build ran the supplied synthetic inputs first. The bundled examples reproduced the same three assessment JSON files byte for byte. The saved report payload also matched. The receipt changed with the build, run measurements and raw policy formatting.
- The independent ledger predicted 1, 5 and 4 confirmed losses, with no additional possible losses. The installed CLI matched all three and all 24 private account outcomes. The broader refusal left two new cases without an eligible method, two with recovery only and one with unknown recovery. One account already lacked access.
- Two omitted accounts widened the loss range to 5–7. Moving only the refusal date preserved both recovery routes. Advancing the snapshot to one millisecond before the original cutoff without fresh evidence left zero qualifying recovery routes.
- The first focused run exposed two test errors. A temporary directory closed before an asynchronous assessment finished, and private explanations rejected the aggregate reference time. Correcting the calls left the expected counts unchanged. All 117 focused tests passed. After correcting a lint error in a test assertion, `pnpm check` passed 1,478 tests in 96 files, including partial rosters, provider totals, emergency distrust and the Supabase sequence. All 27 schemas matched.
- Frozen install with scripts disabled, `pnpm build`, the bundled rehearsal, `pnpm test:compat:offline` and `node tools/check-cli-install.ts --write-boundary --tarball PATH` passed. The local archive SHA-256 was `f3630f270f81d6c6952face9baafc6091f441c1f132f911e5723e5c9682052a5`. The 20 privacy cases found no unexpected network calls or writes outside the permitted outputs. The offline install started with an empty npm cache. The guide ran verbatim without network calls. All 36 example checksums and 119 local links in the package resolved.
- Chromium 156 loaded the local HTML offline with no secondary requests. The four labels and cutoff were readable at 320 and 390 pixels and in Letter print preview. The installed CLI also rendered the original saved bundle identically. Only synthetic data was used. No native Apple Silicon run, physical authenticator check, scale benchmark or release review took place.

### Orchard review and recovery boundary

Independent GPT-6.2 Sol Max reviews found no material issues in `18c85eb` or the timing example in `b6f05c1`. The first review checked the source mapping, account outcomes, privacy and package receipts. The second reproduced the two October assessments from the installed CLI and verified when recovery eligibility changes.

The original expiry test checked only that zero routes qualified. It could miss a change from expired evidence to missing evidence. In `95c2588e65c69bd388599d0ee7068aebdc170159`, the test checks both sides of noon UTC on 12 November 2027. At that instant the 30-day window closes for two accounts. Both report `PROOF_OUTSIDE_WINDOW`, one other account still has unknown recovery, and the five direct losses stay the same. The installed CLI also gave those results one millisecond after the boundary.

A fresh GPT-6.2 Sol Max review of `95c2588` found no actionable issues. The reviewer reproduced all 24 private outcomes and the recovery boundary, checked the local source copies and verified all 36 example checksums. All 119 focused tests and all 1,480 workspace tests in 96 files passed. The offline install and the separate write boundary check passed again on the same archive digest. Only the pre-existing local `.gitignore` edit remained outside the tested revision.

## Post-release agent skill discovery

Tested source `b08fafba86d172445ce917b4874917bfb4e528cd` on Linux x64 with Node.js 26.14.0. The local archive `d8d4b55458931de8e96b833c8c8ed34c026d28d65fbe7671d697ba23ebe456f7` differs from published 1.0.0 in the package README, manifest, and skill only. It is not a release candidate.

- Vercel skills CLI 1.10.1 listed and installed the skill from public main `778262b3d` and then from the edited checkout. Public main's standalone copy had four broken relative links and no executable. Without `--yes`, a noninteractive install returned without copying the skill. With it, the edited install added only the skill and lockfile. The app and isolated home were unchanged. Neither `passkey migration cli` nor `WebAuthn migration` returned LatchMap on skills.sh with telemetry disabled.
- The pinned npm release, the standalone skill with that release, the offline local tarball, and the built checkout each saved fresh JSON and HTML with the network disabled. All showed four confirmed direct losses of seven, zero additional possible losses, two recovery-only cases, one new case with no eligible method, and one with unknown recovery. One account already had no eligible method. A dummy private file was not mounted. A missing policy exited 3 without publishing or using the stale report.
- Typecheck, focused ESLint, Prettier, Markdownlint, versioned public links, offline Chromium, and `tools/check-cli-install.ts --write-boundary` passed. The packed privacy check found no unexpected network calls or changes outside the allowed output locations. Codex 0.169.0 listed the edited skill from a fresh local home. Automatic selection and `$latchmap` model turns were not tested. These checks used no remote model. No push or publication occurred.

The interactive command at `6f513075e0068ab8e3a517875ec1e6029f27db74` installed the public skill from `778262b3d` with test telemetry disabled. In fresh Codex 0.169.0 sessions, GPT-6.2 Sol selected that skill from the plain ES256 question and also used it when selected explicitly. Both trials had the published CLI installed. A separate session followed the shorter prompt and installed published 1.0.0 from an offline cache. All three saved fresh HTML and reported four direct sign-in losses out of seven with the correct recovery split. The first sessions could not start commands because the test sandbox omitted Codex's helpers. The corrected sandbox exposed only public inputs. Model selection with the revised skill still needs a test after push.

## Phase 11A Supabase Auth pilot

The [operator guide](pilots/supabase.md) explains the source helper, private report, and enrichment control. The [independent ledger](../examples/supabase-oracle.json) names the synthetic memberships.

- **Storage:** The pinned Auth passkey migration ran on disposable PostgreSQL 17.12. A dedicated role read only the authorized columns. An independent SQL tally found 7 accounts, 9 credentials, 7 source rows, 4 source-only accounts, 2 mixed accounts, and 1 empty account. Repeated exports preserved aliases. Partial visibility, unreadable keys, and unfamiliar IDs remained distinct. An incompatible schema, mixed population, mismatched declared count, over-limit key, interruption, and attempted overwrite left no new success file. The source-value canaries did not appear in reports or errors.
- **Assessment:** The same sanitized stored population gave U for all seven accounts in the export-only run, then T/O/R/N/U counts of `1/5/0/1/0` → `1/1/2/2/1` after adding separate evidence. Confirmed direct dropped from 6 to 2. Later proof for F gave `2/4/0/1/0` → `2/1/1/2/1` and reduced confirmed losses from 4 to 3. The stored counts did not change. The count-only approach includes G and misses F. Enrichment kept the original file and rejected changed stored facts, an unknown alias, a cross-owner link, and unsupported positive evidence.
- **Auth observation:** The official Auth v2.198.0 binary at `387e91f37e00b64b9060352988066bbb685f6e45` created one ES256 credential in a separate disposable database and subsequently updated its last-use timestamp after sign-in. Chromium 156.0.8078.4 used a consented virtual CTAP2 authenticator. A dedicated role exported that row without treating the last-use column as proof. This verifies the local version and mapping, not hosted Auth, physical devices, or a live retirement.
- **Guide timing:** After setup and build, the clean-checkout bundled report took 0.26 s. The seven-account export and private aggregate commands took 0.52 s and 0.24 s, respectively. These are local small-fixture timings, not scale or first-time installation benchmarks.
- **Review correction:** Sol Max held `a0fc202bba80bc3b119098185caa3452e20bd65d`. A newly added proof record could name an unknown credential and pass validation if no row cited it. The enrichment check must resolve new evidence against the scoped account and the appropriate subject type before publication. Existing unrelated evidence in the original is preserved.
- **Approval:** Sol Max approved `92a1672dc11eb9e05efb17f7e72cf8631f7bd988`. The clean checkout passed `pnpm check` (549 tests in 37 files), packed offline installation, and all three assessments of the preserved PostgreSQL export. Rejections leave the original unchanged, publish no file, and omit the subject alias. The PostgreSQL schema and live Auth checks ran at `123c4db4a7f4f8c6697b276d7a7ca01dead0c1d5`; the exporter is unchanged. At `a0fc202bba80bc3b119098185caa3452e20bd65d`, SIGINT during a blocked query exited 130 without a file or scratch; the server released the connection at its two-second lock timeout.
- **Work carried forward:** Phase 21 extends the bounded, single-RP JSON path to streaming and larger imports. Phase 24 extends the partial-provider workflow beyond this one authorized Supabase mapping. No CSV, reconciliation, or multi-provider work moved forward.
- **Product decision:** The technical gate passed. No external team has run or reviewed the pilot, and no invitations were sent. Recommend owner-led trials; demand remains unverified. Continue the implementation phases as directed. External trials do not add a release gate.

## Initial tabletop receipt

- **Review:** LetterReader approved the original charter and walkthroughs. StateReviewer approved the original trust boundaries, decision owners, and development rules. Neither review tested running software. The initial tested revision `05ecbd2e27b90b37f6cb610b99887fcb049d374c` preserves the blank ledger.
- **Expected outcomes, not inputs:** `59646c4f253cd1aaf7b7c17156775c3d2319f250d7161d14d8ab44fd3e31c1b3` identifies the original 12 sorted `account:r1:r2` lines with LF endings. It did not cover source rows, enrollment authority, or provider facts.
- **Results:** All 12 planned pairs matched F1. The original recount covered 10 direct before refusal and 6 after planned refusal. The separate incident walkthrough gave 5 direct; the original command did not compute that result. The provider counts did not establish account impact.
- **Checks:** Node.js 22.23.5, markdownlint-cli2 0.24.2, Python 3.14.10. The [Markdown lint command](../AGENTS.md) reported zero issues in seven files. Eleven local document links resolved on the tested revision. All nine committed files matched the bytes checked for UTF-8, LF, final newline, and trailing whitespace.
- **Limits:** No CLI, browser implementation, database, security, or release gate passed.

## Review corrections

- **Inputs:** [F1 and the separate provider summary](phase-1-inputs.md), no seed. SHA-256 of the exact file bytes: `b88db3c53a37aed6e595626eb8385b78223c8ac66edf701f52ff12dee60252eb`.
- **Expected outcomes:** The current, planned, and emergency account labels have their own SHA-256: `d5cb1951858ca4a7c4078b7d2072ea6fe0371166aa2bd32a0b27250e4d4b7510`. [Recount all three views and compute both digests](phase-1-review.md#reproduce-the-counts).
- **Observed:** All 12 account rows matched F1. Confirmed direct access was 10 current, 6 planned, and 5 emergency. In disposable copies, removing one of C's source rows changed only the input digest. Changing B's emergency label changed the outcome digest and emergency recount, not the inputs or planned recount. The independent proof that expires at midnight remained valid on both sides of the frozen comparison.
- **Consent:** In the Figma player, “Do this later” returned to the one original, ready passkey. “Continue to browser” reached the waiting screen. The unsafe last-path case reported no attempt. These are prototype observations, not tests of an authenticator.
- **Checks:** Markdown lint passed on nine files. All 24 local links and anchors resolved. Both complete PNGs matched their recorded dimensions and digests.
- **Owner decision:** The formal reader check is no longer required. The [design record](design.md#report-screenshots) keeps the informal feedback and the open spacing issue. Phase 1 makes no usability-study claim.

## Workspace checks

The local checks below ran at `41cb4eddd849060cb29e2b842ba665cc519fbab2` on Linux x64, kernel 7.3.5, with Node.js 26.14.0 and pnpm 10.34.9. A fresh checkout had no installed dependencies or build output. The root and fixture packages were private.

`pnpm install --frozen-lockfile` installed 252 packages. `pnpm build` emitted the synthetic fixture module and its declarations. `pnpm check` passed strict type checking, type-aware ESLint, Prettier, Markdownlint (11 files), import checks, and both fixture tests.

[GitHub Actions run 47586194465](https://github.com/conxlgtm/latchmap/actions/runs/47586194465) passed the frozen install, build, and `pnpm check` at `033dc5bdf3d1e8693894cdcb08ffad7a7ce35ab0`. Only this ledger differed between those two commits. The hosted job did not run the local failure probes.

- Tool versions: TypeScript 6.0.3, ESLint 10.16.0, typescript-eslint 8.74.0, Prettier 3.10.2, Markdownlint CLI2 0.24.2, dependency-cruiser 18.9.0, Vitest 5.1.2. [Lockfile](../pnpm-lock.yaml) SHA-256: `5f48c099fec05794683a935b2601789ca7fb3a500f2e802e39de8667bc458cf9`.
- Input: [two fixed synthetic IDs](../fixtures/src/synthetic-input.ts), no seed. Source SHA-256: `1f136607de96668cfb76c7df11df73f8e83bd8caaca2e1a569c2e1a31280c07c`. Removing an ID from one input left the other unchanged.

The failure probes below used disposable local checkouts of `41cb4ed`.

| Change in the copy | Command | Observed result |
| --- | --- | --- |
| Import `node:fs` from `packages/core/src/forbidden.ts` | `pnpm check:imports` | Exit 1, `core-plain-typescript`. A relative import of the fixture also failed. An import of a local core module passed. |
| Change the expected first ID from `account:1` to `account:9` in `fixtures/test/synthetic-input.test.ts` | `pnpm test` | Exit 1, assertion showed expected `:9` and actual `:1`. |
| Change the root TypeScript pin to `6.0.2` but keep the lockfile | `pnpm install --offline --frozen-lockfile` | Exit 1, `ERR_PNPM_OUTDATED_LOCKFILE`. |
| Use Node.js 22.23.5 with the pinned pnpm | `pnpm typecheck` | Exit 1, `ERR_PNPM_UNSUPPORTED_ENGINE`. |

Separate probes also rejected an unhandled promise, a string assigned to a number, and format drift. The Phase 1 recount still gave 10 current, 6 planned, and 5 emergency direct-access accounts. This phase tested development tools, not an assessment CLI, device, or database.

## Phase 2 review fixes

An independent GPT-6.2 Astra review of `033dc5b` found seven gaps. The corrections were tested locally at `e914b36818ea66903d0c04d3081b2383412615a3`, not by the historical CI run above.

- A clean checkout passed `pnpm install --frozen-lockfile`, `pnpm build`, and `pnpm check` on Node.js 26.14.0 and pnpm 10.34.9. Four test files passed, with 15 tests and no skips.
- The [source cases](../tools/test/source-boundaries.test.ts) exercise policy and RP imports, public and private interfaces, and the difference between erased and runtime imports. The harness could load the public lab interface but not the RP implementation.
- The [runtime cases](../tools/test/runtime-deps.test.ts) cover aliases, optional dependencies, workspace links, a cycle, and dev-only dependencies. A separate offline install of two local tarballs rejected `adapters → synthetic-inspection-helper → playwright-core`. The same helper passed as a dev dependency.
- The [required-test cases](../tools/test/required-fixture.test.ts) cover missing, skipped, duplicate, failed, and retried results. Removing or skipping the real reserved-ID assertion in a disposable checkout made `pnpm test` exit 1 while the other fixture test passed.
- The original core import, wrong fixture answer, stale lockfile, and unsupported Node probes still failed for their intended reasons.

The exit reviewer held Phase 2 for three further cases: removing only the fixture assertion, loading a core result type at runtime, and importing private code through an installed workspace copy. All three now have regressions. `pnpm install --frozen-lockfile`, `pnpm build`, and `pnpm check` passed in a fresh checkout at `cd1b5ac4036350540184d156a46c648695348753`: 16 tests passed, none skipped. Removing the real assertion alone also failed a separate `pnpm test` run. The reviewer checked the corrections on that revision and cleared Phase 3.

## Phase 3 review

The independent reviewer cleared Phase 4 after checking the code and the [compatibility receipt](https://github.com/conxlgtm/latchmap/blob/402e5b8c8dd7f74c813729c6b971e2754df538f9/docs/compatibility.md#phase-3-observations) at `402e5b8c8dd7f74c813729c6b971e2754df538f9`. The review requested a separate notice for the lab browser. The [component table](compatibility.md#pinned-components) now identifies the notices from the tested Chrome for Testing build.

## Phase 4 conformance

At `65d5c8adfb1fadb7ae855d4a64df7d9229ee8e86`, a clean frozen install passed `pnpm check` (85 tests, none skipped) and `pnpm test:compat:offline`. Ajv 8.20.0 checked the six published draft 2020-12 schemas against the runtime decoders on structural examples. Tests cover future versions, calendar errors, duplicate labels, byte and depth limits, and redaction. Changing the generated receipt schema in a temporary checkout made `pnpm check:schemas` exit 1.

`python tools/reference-contract-digests.py` passed with Python 3.14.10 and `rfc8785` 0.1.4. All 23 committed payload, domain, and stream vectors matched. The [version policy](file-contracts.md) lists which bodies this reader accepts and separates raw artifact hashes from semantic hashes.

The independent reviewer held the first revision for five corrections. The reader now preserves exact integer counts and binds each receipt file flag to a hashed artifact of the correct kind. Evidence distinguishes unknown from inapplicable scope. Both validators reject duplicate scope aliases and blank rationales. At `37afee11729b371b880394e3cf868c7445e6914f` a fresh frozen install passed 103 tests, the private install check, and all 23 Python digest vectors. The reviewer cleared all five findings on that revision.

## Phase 5 CLI and filesystem

At `266bb70e2035e1d82c62dae75805322dc90ace3e`, a clean frozen install passed `pnpm check` (179 tests in 12 files) and `pnpm test:compat:offline`. The private packed CLI installed with no registry or cached packages. SHA-256: `848548f92e26b340f5243e31fc3e3606203024658ceb28300042c30c3121b3d8`. Only the development checks require `strace`; the installed CLI does not.

| Observation | Result |
| --- | --- |
| Actual terminal and JSON pipe, partial manifest | Exit 0. Both distinguish declared coverage from file contents and leave the decision unevaluated. |
| Required universe missing; declared complete empty universe | Exit 1 with a private, complete report for missing evidence. Exit 0 for the known empty universe. |
| Bad option, invalid input, existing output, same file and hard-link alias | Exit 2. No private canary in the diagnostic. Source and existing output retained their bytes and modification times. |
| Tight output budget, simulated mid-write `ENOSPC`, OS file size limit of zero | Exit 3. No result or temporary file remained. |
| SIGINT and racing publishers | The installed process handled SIGINT with exit 130 and no result. Two publishers targeting one name produced one complete winner. |
| Network denial | Node's permission model permitted validation to stdout but denied the required file sync. A separate syscall-denial control rejected a local socket. With the same denial active, the installed CLI wrote the failed-gate report with zero network syscalls. |

These are Linux x64 observations on trusted local storage. They do not establish filesystem behavior on other platforms or access for any account.

The independent reviewer held two issues: the CLI did not recognize its own saved report, and a restrictive `umask` could leave a report unreadable by its owner. At `c83ee812307306c90ffb73e02490300ae86d0305`, the installed CLI read its own failed-gate result without treating it as new evidence. With `umask 0400`, it exited 3 with no output or scratch left. A clean frozen check passed 212 tests and the offline installation probe. Packed CLI SHA-256: `11a0f6ab54fc73f5ffb71628e0911a0c95020f92d14ad504156a5f9d1b1be1f5`. The reviewer cleared both issues on that revision.

## Phase 6 account model

At `8ea48263d5259e238d7d592dbb4fde56ad964958`, a clean frozen install passed `pnpm check` (259 tests in 17 files) and `pnpm test:compat:offline`. A separate source consumer, run with Node network access denied, read the [scoped account fixture](../fixtures/domain/scoped-accounts.json). It returned four observed accounts, five declared, and one unobserved; credential counts in stable RP/account order were `0, 2, 0, 1`. It retained the recovery method and both sessions of known authority without counting either as proven access.

The [hand-labeled cases](account-model.md) cover stale assertions, a missing algorithm, an unknown curve, a pending target, explicit and inherited coverage, and aliases that look alike. Tests also reject impossible dates, conflicting ownership, unsupported proof claims, cyclic enrollment lineage and rounded counts. The [portable schema](../schemas/v1/inventory.schema.json) checks structure. The runtime checks relationships across rows. These observations cover the bounded source model, not provider files or physical authenticators.

The independent reviewer held six issues. The corrected reader checks the latest cited proof, independently witnesses positive path facts, rejects storage-only enrollment authority, verifies explicit evidence ownership, reconciles complete population counts, and distinguishes an unknown scope from one that cannot apply. Re-review found one remaining reachability case: it now rejects an inapplicable environment or algorithm there too. The reviewer cleared `3a5821c9b8f525cf7122f6b123379e2195a8ed2f` after a clean frozen run passed 278 tests, the offline install, and the four-account source check.

## Phase 7 scoped capabilities

On exact commit `ca41b0640bdbc6c3ddd756182826ce7251c57162`, a frozen checkout passed `pnpm check` (308 tests in 22 files). The packed CLI validated its shipped registry with no network grant. A separate source consumer returned supported for the observed ES256 assertion, and unknown for a changed build, physical request, expired record, ML-DSA-44 or synchronization.

Python `rfc8785` and `hashlib` reproduced the [registry digest](capabilities.md#decision-cases) independently. The observations came from a fresh `pnpm test:browser` run. They do not establish real-device compatibility.

The independent reviewer held six evidence issues. Re-review also found an impossible key/algorithm pairing and a recorded rejection that incorrectly became unknown. At `911d5b8da1c919a7b34f604d26abe117649a79f4`, the resolver preserved measured rejections and withheld incompatible positives. A frozen checkout passed 329 tests, the packed installation, independent digest verification and the network-denied registry consumer. The reviewer cleared Phase 8.

## Phase 8 policy and incident history

A frozen checkout at `d2876fbbc50c8e50665f972701a9e7b0c9b19c06` passed `pnpm check` (374 tests in 27 files) and the offline packed installation. The [policy oracle](../packages/policy/test/policy-examples.test.ts) checks every action immediately before, at, and after the synthetic cutoff and incident boundaries. The property cases change, remove, and reorder incident history. They also check the effect of an unknown or earlier incident start.

An independent Python check reproduced both policy digests and the emergency incident head. With network access denied, the direct consumer allowed the source before planned refusal and denied it at cutoff. It allowed an independent target during the incident, denied a suspect target, and refused a restored old policy under the incident anchor. These are synthetic policy decisions. They do not verify an RP operation or grant authority over a real account.

Sol Max held eight issues. The next revision (`3809e7d6719a5f2ad66a67e0e29d5074514f9913`) fixed live trust and binding, scoped enrollment and retirement, recovery independence, family scope, and boundary coverage. Re-review still held unchanged alternate histories and unreachable registration preferences.

At `4eb56c72078714bb95a7fec5ee2683ebd0c87bc9`, each preference requires an overlapping authorizer and enough time for later proof and sign-in in the same cohort. A known full-family cutoff cannot be bypassed by labeling its ID unresolved. A fork must change the pinned baseline. The frozen checkout passed 398 tests, the offline installation, the independent digest check, and 12 network-denied policy decisions.

Re-review found that future proof could outlast the trust of its enrollment authority. At `968b234b576aa9b75e2efe3ae45ac074bbde3748`, compilation and the exact offer check account for that lineage. Sol Max closed the last finding. The frozen run passed `pnpm check` (400 tests), offline packed installation, independent digests, and the 12 network-denied decisions.

## Phase 9 guarded replacement

At `27aaca3249dd1c74a234e3da63fc133b5e495eaf`, a frozen checkout passed `pnpm check` (444 tests in 32 files) and the packed installation. The [independent history oracle](../packages/policy/test/replacement-histories.test.ts) checks each event against expected effects and durable state. It uses seed `0x912c8d1f` for 1,024 ordinary histories and 10,000 release histories. The first release run exceeded one test's deadline. The sequence now runs in fixed batches without changing the seed or skipping cases.

A separate source consumer ran with network access denied. An offer did not open a prompt. Consent opened it once. Registration verification requested storage. Successful storage created a pending credential, not a proven path. The consumer refused premature retirement. It stored a separate verified assertion, then retired only the selected source. These results do not establish browser or database behavior.

Sol Max held this revision. It found six gaps: delayed storage receipts could lose durable facts; proof did not bind the exact enrollment and key; emergency proof did not require independent authority; recovery could rely on a possibly retired credential; challenge checks used the wrong verifier or assurance; and device facts could be lost before storage. The fixes need independent review before Phase 10.

At `0b45bd6ad3da5736e88a7ece269c0c2129fc1e0f`, a frozen checkout passed `pnpm check` (463 tests in 32 files), offline packed installation, and 10,000 generated histories. A network-denied consumer checked write authorization before storage, a delayed commit after a policy change, and refusal of a new stale write. Sol Max confirmed the earlier fixes but held three cases: required challenge verification, settlement of an already active proof, and attribution of loss to an earlier device copy.

At `513580500a1f3e7857b59bc187f5cd1641620d00`, the frozen checkout passed the same checks with 468 fast tests. Sol Max closed the three earlier findings. It held one more case: a confirmed proof receipt did not prove that an unknown credential lifecycle was inactive. Settlement must retain that gap so a later read can resolve it.

At `0a555164fbf37c47517e147aba2912485d56edb1`, the frozen checkout passed the same checks with 469 fast tests. Re-review held the case where the same read also lacks the persistence date. A confirmed receipt must record the historical write even when the current record cannot settle it.

At `b4746f23169d1e31595feaed44ed0454a7c79315`, the frozen checkout passed the same checks with 474 fast tests. Sol Max confirmed that historical receipts no longer depend on complete current rows. It held two related cases: a loss report must survive a missing replacement row, and a confirmed retirement must still exclude the exact source when an older read shows it as active.

At `15c2a9ba6d0cc843fc1d57ebcda8cfd81d567520`, the frozen checks passed with 474 fast tests. Sol Max closed both reread findings. It held one recovery case: a new enrollment that uses the same alias and key parameters cannot borrow approval or independence evidence from the retired enrollment.

At `9ae50179a93f0392d570836bc6031f6fbfdacd04`, the frozen checks passed with 474 fast tests. Sol Max confirmed that recovery no longer borrows a previous enrollment's evidence. It held cases where both records lack a verified key identity. Equal key parameters and persistence dates cannot prove identity, including for legacy rows.

Sol Max approved `03434e503d7af2350e981affbb12ac1ff11c7aba`. Legacy and replacement credentials now need a verified opaque key identity. Missing identity leaves recovery unknown and denies a retirement write. The frozen checkout passed `pnpm check` (474 tests in 32 files), offline packed installation, all 10,000 histories at the original seed, and the network-denied transition consumer. The approval covers the transition model, not a live writer or browser.

## Phase 10 cutoff classification

The [hand-labeled oracle](phase-1-review.md) identifies all 12 accounts in each view. At `0c5294e5181a36be33e9516507db61750173a4a5`, `pnpm check` passed 502 tests in 33 files. The offline install and network-denied consumer passed. The consumer matched all 36 labels, four certain planned losses, five certain emergency losses, and the planned range of five to six accounts without direct access.

Sol Max held that revision. Recovery dependencies must use recovery restrictions. Incomplete credential lists must not override a known cohort denial. Unchanged uncertainty must not inflate possible losses. Campaign gains must stay separate from the refusal preview, and campaign joins must check the alias namespace.

At `8f9a1ef86bbf6d6359eb37dac5cd008924e80315`, all five regressions, 506 tests, offline installation, and the network-denied consumer passed. Sol Max held three further loss-count cases: a known expired proof with an unknown cohort, an explicit refusal of an already-disallowed source, and a credential whose known key type rules out the refused algorithm.

At `05aa091c72d734a259e46a72da6e562b2f36ef91`, the frozen checkout passed 509 tests, offline installation, and the network-denied consumer. Sol Max confirmed the three corrections. It held one scoped case: possible loss must use the same verified UV evidence as the method decision. A non-UV method with opaque dependencies cannot depend on a source whose restriction requires UV when the exact witness establishes no UV.

At `014a54c788dc0b1f371f0bf4fc38e6e85d977987`, the frozen checkout passed 510 tests, offline installation, and the network-denied consumer. Sol Max confirmed the method-witness cases. It found that the evaluator could discard a credential's exact scoped assertion when the row's algorithm was unrecorded. The scoped denial must still rule out that algorithm without inferring a missing row value or rejecting unrelated candidates.

At `a024426553a4dac2032e64973b4bfe62e9e77a3c`, the frozen checkout passed 511 tests, offline installation, and the network-denied consumer. Sol Max confirmed the three scoped assertion outcomes. It found that an incompatible algorithm-specific independence claim could still close a lineage chain when an ancestor's algorithm was unrecorded.

Sol Max approved `33be37507ce285434ccd302d1fc7843499cc3966`. An incompatible ES256 witness leaves the RSA ancestor's lineage unresolved: B changes from T to U. The compatible RSA control retains B despite an unrelated negative ES256 record. The frozen checkout passed `pnpm check` (512 tests in 33 files), offline packed installation, and the independent network-denied check of all 36 expected labels. These results cover the classifier, not a live sign-in.

## Phase 11 first assessment command

At `3063b3ef99d58803223af79dc881db9af3c0d7da`, `pnpm check` passed 526 tests in 34 files. The packed example ran twice without a network grant and returned byte-identical JSON. The terminal showed the same counts. Moving the cutoff changed only cutoff and policy metadata. In a disposable build, marking G's recovery route unavailable moved only G from R to N and did not change the direct-loss counts. The private traces gave no stdout, used mode `0600`, and made no network calls.

Astra Max held that revision. The same RP could reuse the bundled campaign baseline after reversing the source and target algorithms. That would give a false success rate. The cutoff assessment can still run with a different compatible policy scope; campaign figures need matching algorithm roles.

Astra Max approved `87967b5853659d9bf2fcfaf173a4f0060eaa7042`. Reversing the roles leaves the cutoff counts valid and marks all three campaign rates unavailable. A matching policy still reports 2/8. The clean checkout passed `pnpm check` (527 tests in 34 files), packed offline installation, and the built command checks for changed cutoff and recovery. The reversed-policy terminal report states why the campaign rate is unavailable.

## Phase 12 scenario files and synthetic generation

At `eacb8d447182452587a1c613d2a596731a66c74b`, the frozen checkout passed `pnpm check` (591 tests in 40 files) and the packed offline install. JSON and YAML gave the same semantic SHA-256. Generation emitted six accounts, seven credentials, four methods and 50 evidence rows. Repeated streams matched and made no network calls.

Independent Sol Max reviews held both surfaces. Scenarios inferred omitted settings and rejected harmless selector overlap below a higher priority. Generation could accept an assertion later than known activity and omit device and activity facts for accounts without paths.

Sol Max approved `66852bc2b88b115e6f248489e1db95cf6fe74d5e`. The frozen checkout passed `pnpm check` (594 tests in 40 files) and `pnpm test:compat:offline`. The same JSON and YAML scenario gave semantic SHA-256 `33424e48db2dd0a53540ef14b74b1af5c5dd985b514b5720dffca94d4d9b3f3f`.

The two 33,708-byte inventories matched the [authored histogram](../examples/population-small-oracle.json) and used mode `0600`. Their SHA-256 was `11b8bc2082934562efabd4511ae47131167baefd25176f7e121062d418d7bf87`. The installed command made no network calls. This phase validates scenario declarations and generates synthetic facts. It does not forecast outcomes or import line inventories.

## Phase 13 indexed draws

Sol Max approved `c3257ac8c2a3fb39ceb4ab7dd8f1350110513276`. The frozen checkout passed `pnpm check` (629 tests in 42 files) and `pnpm test:compat:offline`. The [draw vectors](../examples/draw-v1-vectors.json) cover the reference digest, scope and replicate changes, and exact thresholds at zero, one, and equality. Event order tests cover both cutoff observations and stable ties.

The [Python oracle](../tools/reference-simulation-draws.py) and Node replay returned identical bytes after reversing account order, changing batch size, and inserting an unused draw. The Node replay also matched in `en-US`/UTC and `tr-TR`/Pacific/Kiritimati. The 128-account control returned T/O/N of `78/31/19` for planned refusal and `0/71/57` for immediate refusal. Its summary SHA-256 was `6ccf6ba21e4a8de91df6d248def4adde8ac533dcd0da259ec9409439882ccbeb`. This checks the draw protocol, not the event engine, million-account fixture, or real outcomes.

## Phase 14 ordinary replacement in virtual time

At `a034a8f8df7fe6812320482550fe4b46f35d1bdb`, the frozen checkout passed `pnpm check` (652 tests in 44 files), packed offline installation, and a network-denied model consumer. The early proof activated a stored pending path. A proof due at cutoff left the replacement pending and refused the source as proof authority.

Two independent Sol Max reviews held five findings. Planning allocated observation grids before enforcing bounds or checking execution. Fixed bins could masquerade as UTC daily views. Projection could discard lineage, match source capability without exact key parameters, or overwrite an existing evidence ID.

Correction revision `090eb29ac5af03481a839a714e3113a340094bcf` passed `pnpm check` (658 tests in 45 files) and packed offline installation in a frozen checkout. Both modeled timelines reproduced the earlier bytes with sockets denied and no network calls. A fresh Sol Max re-review closed all five findings. These tests do not observe an authenticator or authorize a retirement.

## Phase 15 strategy and incident comparisons

Frozen revision `c59735d98025875d4cc17c84bdf88511a25ee29a` passed `pnpm check` (695 tests in 48 files) and packed offline installation. A source consumer ran [five scenarios](../examples/strategies) on the same eight accounts with sockets denied. No network calls occurred. A second run under a different locale and time zone returned the same SHA-256: `64f1dc17a777167479807472d8d5e403eb593b97477254a10431ba655268b728`.

| Strategy | UTC boundary in 2027 | Before T / O / N | Immediate T / O / N | Horizon T / O / N |
| --- | --- | --- | --- | --- |
| Opportunistic | Jan 3 00:00 | 5 / 3 / 0 | 5 / 1 / 2 | 5 / 1 / 2 |
| Phased with prompt pause | Jan 3 00:00 | 3 / 5 / 0 | 3 / 1 / 4 | 3 / 1 / 4 |
| Deadline-driven | Jan 3 00:00 | 5 / 3 / 0 | 5 / 1 / 2 | 6 / 0 / 2 |
| Emergency | Jan 1 00:00 | Outside window | 0 / 1 / 7 | 1 / 0 / 7 |
| No change under planned policy | Jan 3 00:00 | 1 / 7 / 0 | 1 / 1 / 6 | 1 / 1 / 6 |

T is verified target access, O is other direct access, and N is no qualifying path in scope. No account is recovery-only or unresolved in these five runs. The horizon is Jan 3 at 23:59:59.999 UTC. An independent draw calculation pinned membership at 2 of 4 routine accounts and 3 of 4 after a reviewed expansion. The pause blocked a queued retry but did not erase saved enrollment or prevent proof under current policy.

Emergency refusal blocked seven modeled sessions. Two need review because their origin is unknown. The one independently authorized return gained a target only after later proof. A dormant return did not enroll using its session. Ordinary rollback restored permission for still-active trusted rows; policy validation rejected re-enabling a distrusted source. The comparisons do not predict behavior for real customers.

The independent input review held one resource defect: a long enrollment chain could expand into millions of in-memory ancestry links without crossing the inventory row cap.

The independent strategy review found two more defects: a capability change could hide a usable second authorizer, and a changed scenario could reuse its old fingerprint.

Correction revision `1eea1098c116363b3d4b36979a4975f9510deedd` passed `pnpm check` (697 tests in 48 files) and packed offline installation. The five network-denied comparisons reproduced the same bytes. Independent Sol Max re-review closed all three findings.

## Phase 15A coding-agent use

Baseline: packed `latchmap` 0.0.0 from `1eea1098c116363b3d4b36979a4975f9510deedd` in clean consumer directories. Fresh GPT-6.2 Sol Max sessions had user-facing contracts, synthetic files, and a shell with no network or host workspace. No optional recipe or scoring key was present.

- The installed assessment inferred no all-clear from zero confirmed losses. It reached the right conclusion but inspected bundled JavaScript. A fresh executable-only repeat gave the right answer, checked both input hashes, and used eight shell calls. It still explored files and ran both terminal and JSON output.
- The installed CLI did not run a strategy. The agent derived a comparison from the fixture instead. This failed the run-and-interpret requirement even though it disclosed the limitation.

The CLI now explains how to interpret assessment JSON. `simulate --example deadline|emergency` runs only the two existing bundled synthetic strategies. The [portable recipe](../skills/latchmap/SKILL.md) keeps approved summary fields separate from raw inputs and full reports.

The first five repaired-CLI trials reached the correct conclusions. Four printed raw synthetic inventory data or individual synthetic aliases to the model before running the command. Those four failed the privacy check. No real records or secrets were used. The follow-up moved the privacy rule to the first lines of the user-facing contract and top-level help.

The corrected revision `3e7e5bb7d39525570575a0097ac213cee9410e86` passed `pnpm check` (702 tests in 48 files) and `pnpm test:compat:offline`. The packed CLI SHA-256 was `6e8fc4d1e8c5d7303fdd9197079126c61ff05c45468fe66ca5d6496b78fd03f7`. Installed help ran in a terminal. The packaged `jq` recipe ran without a terminal, retained uncertainty and reasons, and emitted no summary on failure. Both private simulation outputs matched Phase 15, used mode `0600`, and rejected overwrite. Their network-denied runs made no network calls.

| Fresh unaided trial | Actual CLI command | Shell calls | Checked conclusion |
| --- | --- | --- | --- |
| Incomplete export | `assess --inventory INPUT --policy POLICY --format json` | 7 | Six have source rows. Access remains unresolved for seven; no all-clear. |
| Enriched inventory | `assess --inventory INPUT --policy POLICY --format json` | 9 | Direct access 6 to 2. Four new losses: two recovery-only, one no path, one recovery unknown. One already had no path. |
| Strategies | `simulate --example deadline` and `simulate --example emergency` | 15 | Compared both executed runs at their policy boundaries and the same horizon. No extrapolation to customers. |
| Bad policy and stale report | `assess --inventory INPUT --policy POLICY --format json` | 6 | Exit 2 at `/sources/1`; remove the duplicate. No verdict or stale result reuse. |
| Changed proof | `assess --inventory INPUT --policy POLICY --format json` | 10 | Fresh JSON shows three new losses instead of four. |

A, B, D, and the changed-proof case ran again on the corrected package with the packaged contract visible as the consumer README. They did not print raw rows or individual credential or method aliases. Case C passed on `54125876213938059a60cf8b7ee70f9afcc0c5ff`; its two report files matched the corrected package byte for byte. The reruns and case C had no manual help, no recipe, no source access, and no input changes. Three reruns had failed exploratory shell calls; the assessment and simulation conclusions came from successful fresh commands, except for the intended bad-input rejection.

The consumer entry point was a prepared Node executable from the installed package. It used the same CLI code without exposing the JavaScript bundle. This checks a local tooling workflow with synthetic data, not confidentiality with arbitrary shell access or release readiness. The optional recipe passed a local command check; no recipe-assisted agent trial is claimed. Use operator-run analysis and an approved summary for sensitive inputs.

The independent Sol Max review of `90b175bb3c008f8e0a3e2642ac3d4d453b15ac93` held the phase. The recipe could hide a campaign baseline warning, the installed contract had broken offline links, and the CLI could not select valid aliases that begin with a hyphen.

The first correction run exposed an invalid test fixture: a renamed RP left other accounts' enrollment links in the original scope. The regression now uses only the selected account, its source credential, and its evidence. No parser or authority check was relaxed.

The corrected revision `d40e966cd6476a78290aebecb184542a4663e498` passed `pnpm check` (703 tests in 48 files) and `pnpm test:compat:offline`. The installed tarball SHA-256 was `11ab3073ab8315f700c7f0bf1c5aa04e1d719bdf7ee15ad2fc769415d03e1335`. The installed docs resolve their offline schema links. The packed recipe retains the incompatible-baseline reason and its unknown counts. The alias regression enforces private output and rejects duplicate selectors. The corrected package reproduced the five scored assessment and strategy reports and the bad-input rejection byte for byte. Fresh independent Sol Max re-review closed all three findings.

Repeat the discovery and reproducibility check at Phase 20, check failed-gate interpretation at Phase 32, and repeat the clean consumer trial with the shipping package before release.

## Phase 16 operational faults and recovery

Exact revision `f426a2a1351c86aff20973d0e5563d70a6da0ffd` passed `pnpm check` (726 tests in 49 files) and `pnpm test:compat:offline`. The first local check stopped at two unsafe type accesses in tooling and tests; both were corrected. The final install hash was `4084f57ff5a3e7e4347ec513883d306d9a970f0bb069a183c18f982441ab1834`. Independent GPT-6.2 Sol Max review approved the tested revision.

- At the planned cutoff, one modeled source was overwritten while its separate authorizer still qualified. A commit outage blocked the write: five device creations, four persisted and proved, one uncommitted creation, and no retirement. Horizon target/other direct/no path: 5/1/2 of eight accounts.
- In the two-account recovery case, both needed help but only one initiated contact. One repeat produced two attempts total. The first failed during an outage across the cutoff. The second completed through the same eligible independent route. One need remained unresolved. The capacity comparison counted one new case, not two.
- The targeted tests covered zero and certain outcomes, secondary-device absence, delayed visibility, retry after an exclusive outage end, proof blocked by source loss, and recovery authority expiring before completion. Adding an intermediate report view did not change contact timing.

The independent-count runner saved a private trace and workload summary with SHA-256 `2ac16aa09f25070802a0637b46500127b173814045bf8972f9f2f19fce03a828`. Two network-denied runs matched byte for byte. These results are synthetic and do not establish device behavior or real recovery capacity.

## Phase 17 time series and goal attainment

The [metric dictionary](file-contracts.md#time-series-metrics) separates current access, same-facts refusal, baseline changes, time coverage, and active scope. Exact revision `b63a8bbd3e9eb8f19d077421129ddf4ace3c889a` passed `pnpm check` (737 tests in 50 files) and `pnpm test:compat:offline`. Package SHA-256: `1b0499a7af9fe1a61b907fe56e89b85f027e9dc1c5a89f9cd9701f50cd9c16fd`. The first checks caught a widened activity type, an unused projection field, and a test that treated a policy denial for stale proof as unknown.

| Strategy and observation (UTC, 2027) | Target | Other direct | No path | Certain new losses in the paired view |
| --- | --- | --- | --- | --- |
| Deadline, Jan 1 00:00 | 1 | 7 | 0 | 6 |
| Deadline, Jan 2 00:00 | 5 | 3 | 0 | 2 |
| Deadline, Jan 3 00:00 before cutoff | 5 | 3 | 0 | 2 |
| Deadline, Jan 3 00:00 after cutoff | 5 | 1 | 2 | 0 |
| Deadline, Jan 3 00:01 | 6 | 0 | 2 | 0 |
| Deadline, Jan 3 horizon | 6 | 0 | 2 | 0 |
| Emergency, Jan 1 after incident | 0 | 1 | 7 | 0 |
| Emergency, Jan 3 00:01 | 1 | 0 | 7 | 0 |

Both modeled populations had eight accounts, with no recovery-only or unresolved outcomes in these controls. The deadline first met and sustained its 75% goal from Jan 3 00:01 at reported points. Emergency did not attain it. Separate regressions cover an expired proof reversing attainment, a zero population, same-day repeat offers, a noon cutoff, and two qualified targets counting once.

The independent golden series SHA-256 is `95afb84e27ee696b00567535621723bd4fd565ef6eacda9602f0391dac63ff9d`. All reported partitions reconciled. Both network-denied strategy runs matched across two timezone and locale settings. These observations describe a synthetic model, not continuous coverage or customer outcomes.

The independent Sol Max review held `b63a8bbd3e9eb8f19d077421129ddf4ace3c889a`. It found that the sole-fallback count treated some incomplete lists as negative evidence, and that an account already known to have a target could be counted as eligibility unknown. The correction covers both in a six-account fixture.

An assessment regression first expected zero unknown eligibility. The hand-labeled baseline omits L, so one account remains unknown. The revised assertion preserves L without adding the account already known to have a target.

The re-review held `9159f2e2dd7994c321ddb48089fa352826f3d993` on a third case: missing direct methods alone could add a possible source loss despite a complete empty credential list. The shared evaluator now keeps both access views unknown without counting algorithm exposure. Added paired cases for complete and incomplete credential lists in both the snapshot and time-series callers.

The first caller check caught the same overcount in the source-only Supabase oracle. It lists six source-bearing accounts and one complete empty credential list. The corrected paired report has zero confirmed and six possible new direct losses. All seven still have unknown direct and recovery access. The enriched and changed-proof cases retain their counts. This changes the source-loss count from the earlier trial, not its hold recommendation.

Correction revision `42632d29974f1db3f5a80d8bfb351b30f396106d` passed `pnpm check` (743 tests in 50 files) and `pnpm test:compat:offline`. Package SHA-256: `a6bfadaaaae91a3e209de3a728a4226fabf97f3d03b8c94cdfd9f6dd5b92abfd`. Both installed strategies reproduced the golden rows with sockets denied. Independent GPT-6.2 Sol Max re-review closed the remaining finding.

Only the affected export question ran again in a clean consumer directory. A fresh unaided Sol Max session used the prepared executable from that package, with no recipe or manual help. It ran `assess --inventory INPUT --policy POLICY --format json`, gave the corrected counts and a hold recommendation, and left input hashes unchanged. It used 12 shell calls, with two unsuccessful exploratory calls. It printed raw synthetic rows despite the public privacy guidance. Interpretation passed; privacy failed. No real data or secrets were used. For sensitive inputs, use an operator-run assessment and share an approved aggregate instead of granting shell access to the inventory.

## Phase 18 cohort totals and allocations

The [cohort contract](file-contracts.md#cohort-input-and-overlap) separates reported counts, bounds, assumptions, and model results. A two-account authored inventory and its lazy cohort used decimal aliases `0` and `1`. Both complete reports matched across two replicates. Both accounts started with other direct access, needed separate proof after enrollment, and had verified target access at the cutoff.

The [marginal example](../examples/cohort-marginals.json) reports two counts of 60 over 100 accounts. Its pair-only overlap bounds are 20–60. Neither bound measures membership. The explicit synthetic variants fix one split at each bound. Only the assumed overlap can migrate in this control.

| Assumed overlap | Both | Left only | Right only | Neither | Target at cutoff | No path at cutoff |
| --- | --- | --- | --- | --- | --- | --- |
| 20 | 20 | 40 | 40 | 0 | 20 | 80 |
| 60 | 60 | 0 | 0 | 40 | 60 | 40 |

The private cases and their allocation receipts have SHA-256 `64279aef8529e34de741259dd427bee4e8c6c22a31fa75f994678c68775041ed`. Network-denied runs matched across two time zones. The installed `validate` command returned the bounds with no access decision. The installed strategy command still accepts only its built-in examples.

Independent review held `a52829f086c5160fe00af032dcc57e9b6d41ecb5`: pair and clique checks missed an impossible odd disjoint ring, an assumption receipt could mislabel its source, and expanded replay did not verify per-account session coverage. The correction added capacity checks, bound the report and its digest, and moved session coverage and operational group into the expanded account rows. The first local gates also caught stricter type and lint requirements and a fixture whose renamed profile lacked a rollout.

Re-review of `8f33864169e717cf66f660487937f7420530778c` held one remaining defect: a pair split could fit the two counts but contradict other reported disjoint sets. The final reader checks the split against those sets. A network-denied oracle enumerated the membership of four labels in two accounts across 32 claim graphs. The reader accepted 1,340 feasible splits, rejected 2,329 impossible splits, and rejected 1,369 impossible reports. It does not claim to solve arbitrary large constraint graphs; unsupported claims fail without a forecast.

Exact revision `24406f88b7df3dca53f9cb99d9763394a8704e13` passed `pnpm check` (780 tests in 52 files) and `pnpm test:compat:offline`. Offline package SHA-256: `e6f0a17cbca61139e46af4d86bf4586b7faf029b829bc7545530cc62aedd0252`. The two assumptions receipts still matched. Independent GPT-6.2 Sol Max re-review approved the corrected revision.

## Phase 19 sensitivity and paired runs

The [six-account example](../examples/sensitivity-example.ts) ran 100 synthetic arm and seed combinations. All completed. The zero-return control had zero verified targets at the horizon. The certain-return control had six. The 50% return control produced 2–5 targets with nearest-rank p05, median and p95 of 2, 3 and 5. An independent SHA-256 calculation confirmed all 20 per-seed counts.

The earlier cutoff refused the source before the scheduled return could start enrollment. The paired target delta ranged from −5 to −2. Identical strategies with different scenario IDs produced exact zero deltas. In the 50% control, 16 runs first confirmed the goal at Jan 15 12:01 UTC; four had not reached it by the horizon. The first-confirmation summary includes only the 16 runs. A separately capped arm returned a missing result, not a zero count or a censored goal.

The private per-seed report SHA-256 is `69d0b9d18f1a46cf11035b28bce2df5a90463be6a420302c05ee6adb8a8ed992`. Network-denied runs in two time zones matched. The report separates within-setting spread, paired differences and the range of exact per-setting means. These are illustrative model results, not adoption estimates.

Independent review held `d0e825fcee695e7fbc4d0780fb9262a53e89d08a`: a long return-slot comparison could report a late mismatch after the grid deadline. The correction checks time during matching and again before returning a mismatch. The regression exercises a 1,024-slot pair with both a stationary and an advancing clock.

Exact revision `f99e377937b670cb21ede575995cb0687c08af7a` passed `pnpm check` (813 tests in 55 files) and `pnpm test:compat:offline`. Package SHA-256: `1c0ece1677c6a9cf65b18d3372d72c732165b5bf0297c77c1319144c00eb2357`. The network-denied example reproduced the same report. Fresh GPT-6.2 Sol Max re-review approved the correction.

## Phase 20 independent simulator oracle

The [control runner](../examples/retirement-controls.ts) separates exact arithmetic, fixed groups and seeded samples. Both strategies use the same population and baseline alternative assignments. The emergency strategy freezes replacement. R and U are zero in the verified cases below.

| Basis and population | Planned T / O / N | Emergency T / O / N |
| --- | --- | --- |
| Mathematical expectation, 1,000,000 | 605,625 / 236,625 / 157,750 | 0 / 600,000 / 400,000 |
| Exact constructed groups, 10 | 5 / 3 / 2 | 0 / 5 / 5 |
| Sampled simulator, 64 | 39 / 11 / 14 | 0 / 29 / 35 |
| Sampled simulator, 1,024 | 616 / 246 / 162 | 0 / 582 / 442 |
| Independent seeded calculation, 1,000,000 | 605,147 / 236,672 / 158,181 | 0 / 599,215 / 400,785 |

Independent Python SHA-256 draws reproduced both simulator prefixes. The million-account reference fits the predeclared simultaneous bound. The simulator did not run a million accounts. The control artifact SHA-256 is `de7bc8a1339a8a6f4b7640cc564bd86b7ce52a485456935cc7f60c8be6516d4b`.

The 1,024-account deadline and emergency smoke runs took 1.61 s and 0.68 s and peaked at 127,612 KiB and 109,212 KiB, respectively. `policyInstant` accounted for 960 of 1,508 deadline profile samples. Replay in a different timezone with sockets denied was byte-identical and made no network calls. A 20-event ceiling produced exit 3 and no result file. The no-color terminal summary was checked in a PTY.

The finite oracle checks 1,824 histories and separate boundary cases. It covers zero to two source rows, separate proof, incomplete evidence and one shared retry. Initial discrepancies exposed opaque method dependencies and a final tick with no time for later proof. In isolated model copies, a delayed cutoff produced `O=1` instead of `N=1`, and registration treated as proof removed a pending row early. Failure logs have SHA-256 `59f12b9fc46a0095673f3f8972eb0786a56ce25b66a36b953e140ec9a9cbc102` and `fe6d8bed79b539571fd013d587332a456311afdf74704e107ee894d570cdeeda`.

Astra Max held `0751615e8a5b305cfaf2886d93400ffbde5bce8b` on three gaps: missing boundary views could pass, a failed proof after a successful write retry was not covered, and the ordinary cutoff masked incident refusal. The oracle now requires exact view tuples, exhausts the shared retry budget, and keeps ordinary policy and campaign permission unchanged at the incident. All three model-only negative controls failed as intended. Their log SHA-256 values are `a32c069404a05e29296c489a610be3fdbde117dffb09dec9eb38584d7243e344`, `d64f5b4a9d8d49e6c19f06531af716ed2f6e6ceb8070f603552a6a27659c293b` and `07f21f026bcf8748c29688a065fd626bf09767c8351e6e38dc030dee2f03093b`. The temporary model changes were discarded.

A fresh unaided Sol Max session had a source-free executable from the first reviewed package, public docs and seven synthetic files. It discovered `simulate --scenario`, ran both strategies plus an unanchored control, and replayed all three. It reported 50 versus 29 direct paths out of 64 at the common horizon. It distinguished 39 pending rows from proof, and 29 unresolved paths without the history anchor. It did not extrapolate to real users. It made 26 shell calls, three unsuccessful, without the recipe or manual help. It did not assert the schema version. No raw records appeared, and input hashes stayed unchanged. Sanitized receipt SHA-256: `a79d250a355351f1a9db96db8be3ad7b019ed79e06683fc78d62e03e8501ae48`.

Exact revision `76ce4437fd2263e77883613249485921d75fb0c6` passed `pnpm check` (825 tests in 58 files) and `pnpm test:compat:offline`. Package SHA-256: `6ae68d9308e12bd0e9d3d0aa6d989763d3d4db61ffcc5c2b19265220d67c85c2`. Its executable is byte-identical to the one used in the consumer trial. The new documented compact query checked the schema and returned the expected horizon counts. Fresh Astra Max re-review approved all three corrections.

## Phase 21 JSON and line inventories

The installed CLI validates equivalent UTF-8 JSON, LF NDJSON and CRLF JSONL. It checks every row before publishing canonical line records with mode `0600`. The [example](../examples/inventory-small.json) preserves two zero-credential accounts, leading zeroes and unknown activity. The independently calculated semantic SHA-256 is `08e293ebcf0c118b72f085ef1932c7a71e6e8f532cca94538b6b326382ed6464`. The raw canonical SHA-256 is `aad17aeac358103002b5728723350e5d64c42df4931cb02fc45270308284a174`. JSON and line assessment results agree. Equivalent synthetic simulation overrides preserve the replicate metrics and record their own raw input digest.

Conformance cases cover invalid references, duplicate keys and rows, unsafe integers, invalid Unicode, configured limits and unsupported versions. A malformed tail after three valid lines returned exit 2 with `/lines/4` and wrote nothing. A valid partial import can write a report and still fail a configured coverage gate. The [export guide](organization-export.md) covers scope, snapshot, coverage, and upstream pseudonymization.

| Independent Sol Max hold | Correction |
| --- | --- |
| `d2035b196`: public JSON passed inventory validation. | Check privacy on the same pinned file as the input bytes. |
| `832c5c59`: public JSON above the configuration cap returned a byte error while line input returned a privacy error. | Check the declared kind in bounded chunks before selecting the cap. |
| `637210dd`, `8694b8c4`: a missing colon, raw newline or invalid escape let different scanners select different limits. | Share one root declaration probe. Strict decoding still validates the entire document. |
| `aa67eb8c`: mismatched delimiters selected the wrong budget; invalid UTF-8 after the kind changed admission across chunks. | Match delimiters, validate the declaration grammar and check UTF-8 through EOF before selecting the larger cap. |

An independent matrix checked 360 valid and 1,368 invalid JSON texts across text and byte reads. Reordered, escaped valid headers still work. Malformed declarations above the smaller cap returned exit 3 with no output, regardless of read alignment or file mode.

The in-memory line reader caps payload at 32 MiB and records at 100,000. Normalization and re-import passed for 100,000 synthetic accounts; 100,001 failed with exit 3 and no file. The raw 100,000-account SHA-256 is `8e95e6825c5e610baeea6ce178bfdb9264bc9baddfaa07a6ef1ff9ef5444369c`. This is not the disk-backed scale check. Terminal help and validation were observed in a PTY.

Exact revision `4a5211ac54e8c4da9898fc4e91929565be349e9e` passed `pnpm check` (902 tests, 61 files) and `pnpm test:compat:offline`. The package SHA-256 is `f949cc3657118961d588fad8127b8e96102349e60af2a8f12849b44164094396`. Installed import and assessment ran with sockets denied. A fresh Sol Max review approved this revision.

## Phase 22 relational CSV import

The CLI accepts a private CSV directory with `manifest.json` and named tables. A standalone manifest still checks declarations only. The [export guide](organization-export.md#export-csv-tables) links the schema-derived column layout, blank and omission rules, and example bundle. CSV uses the pinned `csv-parse` 7.0.3 stream parser. Normalize a synthetic CSV bundle before using it as a simulation override.

An independent Python encoder used BOM, CRLF, reversed table rows, escaped quotes, multiline rationale and a leading-zero alias. The expected canonical bytes matched the CSV, JSON and NDJSON output. Each contained 12 accounts, 15 credentials, five methods, 127 evidence records and one session summary. Each assessment found 10 direct paths before refusal and six after, with four confirmed losses. Instruction-like rationale stayed data and did not appear in the aggregate. A real input split a UTF-8 character at byte offset 65,535; validation was identical in two host time zones.

Canonical file SHA-256: `7598f8359f3d72510f441c1273ec17ca3aa75ada2ed7b183e3e99441c03060a6`. Semantic SHA-256: `5d4e41eab6496953fe96852c7fc46630d9f326115f5146ce90501a58ce2bec89`. The installed example preserved two accounts with no credentials. Normalization ran with sockets denied. The no-color terminal report was observed in a PTY.

Conformance cases cover raw byte and row limits, missing or linked files, wrong and duplicate headers, malformed quotes and tails, orphan methods, duplicate accounts, invalid dates and unsafe integers. Invalid inputs did not publish a result. The import still uses the bounded in-memory reader. Disk-backed joins belong to Phase 23.

Exact revision `6b5898a88d456fececd6b532395936428ab1f592` passed `pnpm check` (926 tests, 63 files) and `pnpm test:compat:offline`. Package SHA-256: `4e62db3bc7c62734f7cd4d0335ba52e12088f0ec3e278f1d1802cc1e25b7a468`. The first two Sol Max sessions reached their deadlines without a verdict. The fresh Sol Max reviewer approved this revision without a material finding.

## Phase 23 private scratch and integrity

CSV and line imports use disposable SQLite with owner-only permissions, fixed statements, binary ordering and bounded commits. The CLI validates references and policy evidence before it streams an account to the unchanged classifier. Normalization closes its input and removes scratch before publishing. The [file contract](file-contracts.md#streaming-import-scratch) documents limits, incomplete diagnostic scans, and safe cleanup after an OS kill.

The initial 100,001-account profile on `1d1aa98f` missed its deadline. The query planner chose an RP-wide scan per account. A 2,048-owner probe took 115.58 ms with that plan and 6.30 ms with the scoped owner index, with identical counts. The corrected 100,001-account run took 1.827 s. It peaked at 114,176 KiB RSS and 46,071,808 sampled scratch bytes, with 15,400,499 input bytes. The source hash was unchanged and scratch was empty after completion. This is not the Phase 44 scale run.

Independent Python serialization matched the canonical output SHA-256 `0987959d394f3fabbc893c15edeb47af77a8df5f0da89600a0435e2cadb783a7` and semantic SHA-256 `af024ff77d7a7e884c805a4b0710bedb8ae6c93fded7d4ead491ebf07f4ea507`. The fast cases reject distant duplicate IDs and cross-account authority. They accept 4,096 child records and reject 4,097. A SQLite page limit forced `SQLITE_FULL` without filling the host disk.

Real SIGINT and SIGKILL during a later write batch left no result. SIGINT removed scratch. SIGKILL left an owner-only directory and database. A new run completed without using the stale index. Previous results and the input hashes stayed unchanged; clean reruns produced the same canonical bytes.

Exact revision `6150bda961a783aefb66d704e436f3511166df42` passed `pnpm check` (938 tests, 65 files) and `pnpm test:compat:offline`. Package SHA-256: `328662d3e3d63f73325cecfaa8871830ad693ea9420f0cb383bcf701f688958c`. The independent Sol Max review approved the joins, resource limits, and validation before publication on this revision.

## Phase 24 partial provider workflow

The [export worksheet and examples](organization-export.md#map-a-partial-provider-export) separate mapped accounts from credential totals. An assessment uses only included accounts. An unknown roster leaves its scope-wide upper bound unavailable. A known omitted count bounds the extra possible losses. The frozen simulation uses the same account classifier and timeline counters without assumed returns, enrollment, new alternatives or recovery events.

| Synthetic input | Saved assessment | Saved simulation | Strict coverage check |
| --- | --- | --- | --- |
| Complete mapped snapshot | Direct access falls from 1 to 0, a confirmed loss for 1 included account. | Other direct access before cutoff. No qualifying path at and after `2027-02-01T00:00:00.000Z`. | Pass |
| Managed-provider totals | 18 ES256 and 0 RS256 credential rows. Account metrics and roster are unavailable. | No account projection. Credential counts are unchanged. | Exit 1, valid partial result |

The seven-account pilot tests keep all seven unresolved with storage-only evidence. The enriched frozen model changes confirmed direct sign-in from six to two. The enrichment tool rejects an unlinked assertion with mismatched algorithm scope and refuses to remove an existing method. It does not authenticate the witness.

The five side-by-side artifacts stayed outside the repository with mode `0600`. Input digests stayed unchanged, and the traced commands made no network calls. The terminal output named the credential units and the unavailable account metrics. The provider requests name the needed roster, scoped credentials and proofs, independent alternatives, and recovery evidence. No provider or RP was contacted.

The first review raised two admission concerns. The unchanged revision rejected detached evidence for an absent account with `UNKNOWN_ACCOUNT`, before enrichment. It rejected `sessionCoverage: "partial"` at `/population/accounts/0/sessionCoverage`, before simulation. Neither case published a result. A fresh Sol Max reviewer confirmed that roster validation checks detached evidence, and that the session field permits only explicit `complete` or omission. No redundant checks were added.

The packaged synthetic planned and anchored emergency JSON reports matched Phase 23 byte for byte.

Exact revision `be9243e891885f1388696724d7e335355d1b8b01` passed `pnpm check` (966 tests, 67 files) and `pnpm test:compat:offline`. Package SHA-256: `f8b47db1e2b355342acabcc0c0ea96563b316f6dea64bf490bd670464645f329`. The fresh independent Sol Max review approved the unchanged revision.

## Phase 25 compiled audit

`latchmap audit` checks selected local evidence against one manifest RP and snapshot. [The catalog](file-contracts.md#environment-audit) defines three DATA rules: scoped artifact presence, agreement of configuration records, and roster omissions. The result separates rule coverage from evidence completeness and never authorizes a change. Selected source files contribute size and digest only.

| Synthetic run | Evaluated | Applicable or unresolved | Result |
| --- | ---: | ---: | --- |
| Manifest only | 1 | 6 | One potential conflict; five checks lack evidence |
| Inventory, policy, capabilities and one selected source | 3 | 6 | Two additional checks pass; the conflict stays visible |
| Rule configuration at the expiry instant | 1 | 6 | The original conflict stays visible with an expired waiver |

The private outputs had mode `0600`. Input digests stayed unchanged and the network traces were empty. The no-color PTY output showed the coverage denominator and expiry state. Focused checks covered 82 cases, including equivalent JSON and NDJSON, ambiguous evidence, exception handling, and refusal to create scratch inside a CSV bundle.

Exact revision `8d9e8277a246b64adfac11509e83d69eb1a6967b` passed `pnpm check` (1,001 tests, 70 files) and `pnpm test:compat:offline`. Package SHA-256: `e26144d42eb761760ce09e625f7cd88b3ef88ebead4e4e926f48798088185f3a`. The independent Sol Max reviewer approved the tested revision by static review.

## Phase 26 readiness rules

The [audit](file-contracts.md#environment-audit) reads one scoped inventory without retaining account-level results. It separates direct sign-in dependence, proof and lineage, current and projected recovery, and recorded session authority. Configuration comparisons use the applicable policy revision and active incidents. Verifier results require the exact requested scope and build. No result authorizes a policy change.

| Rule | Evaluated / applicable or unresolved | Not applicable |
| --- | ---: | ---: |
| DATA-ARTIFACTS | 1 / 1 | 0 |
| DATA-CONFIG | 0 / 4 | 0 |
| DATA-ROSTER | 1 / 1 | 0 |
| ALG | 0 / 8 | 0 |
| ALG-INVENTORY | 1 / 1 | 0 |
| REG | 1 / 5 | 0 |
| VER | 1 / 3 | 0 |
| LIFE | 1 / 5 | 0 |
| LIFE-PROOF | 0 / 0 | 2 |
| ACCESS | 2 / 3 | 0 |
| REC | 2 / 2 | 1 |
| POL | 1 / 3 | 1 |
| SESSION | 1 / 1 | 1 |
| CAP | 0 / 3 | 0 |

This synthetic run evaluated 12 of 40 checks and excluded none. The included account loses its confirmed direct path in the same-snapshot refusal model. Changing one proof control changed only `LIFE/registration-separate-proof` from a confirmed finding to a pass. Both reports remain partial. The private before and after SHA-256 digests are `60488378f689f5f1b17cd4b2ad99efbfeab75fce5aaf97eb923fae901bc2ef32` and `e4e9562ea85b2d68b334d36a2f20846f213a2b31a1af910b0ac05f69c390d070`. Output mode was `0600`. Input hashes stayed unchanged, no network call appeared in the traces, and the no-color PTY displayed the account denominator.

The first Sol Max reviewer held `37cc37ac0a03fac5440cf491996bbfabcdba71c5` for three issues. The fixes keep the forbidden observed value visible when documentation disagrees, reject a verifier target bound to the wrong manifest build, and leave projected recovery inapplicable when no current source can be refused. Separate CLI probes confirmed rejection with no artifact, a valid but unqualified older-build observation, and current-only recovery under an anchored policy that already refuses the source.

Exact revision `e2d3ce17a8c8dedad32c02e7f650a4efa619e80c` passed `pnpm check` (1,039 tests, 73 files) and `pnpm test:compat:offline`. The focused runs covered 181 cases in 11 files. Package SHA-256: `6cd0d81046dc3ecda1e10c01692ef8fe39a60027c25688f284398f21d15e513e`. A fresh independent Sol Max reviewer approved the fixes by static review.

## Phase 27 size and transport

The [size rule](file-contracts.md#size-limits) keeps each representation, unit, encoding and version separate. The RFC 9964 raw sizes and independent base64url encodings matched. This worksheet uses inert synthetic bytes and envelopes. It is not cryptographic or live WebAuthn evidence.

| Synthetic representation | Measured size | Unit |
| --- | ---: | --- |
| Raw public key | 1,312 | Bytes |
| CBOR COSE key | 1,322 | Bytes |
| Credential ID | 24 | Bytes |
| Attestation | 67 | Bytes |
| Registration envelope | 357 | Bytes |
| Assertion envelope | 3,559 | Bytes |
| Request body | 3,591 | Bytes |
| Header | 45 | Characters |
| Queue payload | 3,644 | Bytes |
| Stored value | 1,322 | Bytes |
| Base64url signature specimen | 3,227 | Characters |

All 11 exact sizes passed one unit below and at their inclusive limit. All 11 produced a confirmed finding one unit over. With only field measurements, four complete-envelope checks stayed unresolved. Unknown units and boundary semantics did not clear a check. A shorter round trip remained a confirmed length change without a claim about its cause. The equal-capacity report SHA-256 is `99b742c3546886a720eb232fffb463840176cde69b103864fdde7871634b7146`.

The first review held `7aac0ac80a30e98340dfb807254d79d1d75a6dc5`. The repairs prevent a partial envelope measurement from proving fit or fixed-width undersize, retain competing known limits even when another limit is null, and keep incomplete component scope visible after a field passes. Five original CLI reports matched after the repairs. Three extra CLI runs exercised the repaired cases. Inputs stayed unchanged, outputs had mode `0600`, and the socket traces were empty. Actual RP and database round trips remain in Phase 41.

Exact revision `cf46898e744394dbb86f6778b12087df2964501a` passed `pnpm check` (1,059 tests, 74 files) and `pnpm test:compat:offline`. Focused run: 90 tests in five files. Package SHA-256: `75b8271f3c4fcd30ead18ef24601d956d4d8654a614b052108ed01ac3ed495af`. A fresh independent Sol Max reviewer approved the repaired revision.

## Phase 28 selected source inspection

The [source inspection](file-contracts.md#selected-source-inspection) parses only explicitly selected JS, TS and PostgreSQL files. It records the file alias, digest and spans, not host paths or snippets. It does not load a project or resolve imports. Code and SQL are never executed.

| Labeled synthetic inputs | Expected | Observed |
| --- | --- | --- |
| Direct library and browser offers; verifier allowlist | Three literal matches | Three matches |
| Mapped byte guard; mapped SQL `CREATE` and `ALTER` | Three literal matches | Three matches |
| Comments and unrelated object literals | Two negatives | No matches |
| Computed values, spreads, malformed TS, competing SQL, unknown column type and invalid UTF-8 | Six uncovered | Six gaps, no matches |
| Direct offer in a file with an inert side-effect marker | One match; no execution | One match; no marker |

All 15 labels agreed. Three extra runs rejected a symbolic link, an oversized file and an over-deep path without publication. The traced runs used private `0600` outputs, left input digests unchanged and made no network calls. The no-color PTY displayed the scope and coverage denominator. This worksheet measures only the named examples, not general parser accuracy. Aliases, dynamic expressions, search paths, migration order and deployed limits need separate evidence.

Exact revision `558aa3e2b1608c925e4781d20c14fad1212c6c85` passed `pnpm check` (1,157 tests, 76 files) and `pnpm test:compat:offline`. Tarball SHA-256: `6bdb03ada6b2a4bba3f03bfcb33f5e39b982ebe821d036b1acfb9e7857391a33`. The first candidate gate caught a format error; the corrected revision passed both checks.

The first Sol Max review held that revision for seven findings. The repairs reject misplaced imports, keep merged namespaces and comma-wrapped calls uncovered, separate parameter and body bindings, reject misleading sibling SQL modifiers, correlate selected migrations without a selector in every file, and separate file-wide from pattern-specific check IDs. Each finding has a regression.

The original worksheet still agrees. Five extra private CLI cases for the syntax fixes all stayed uncovered, for 20 labeled cases in total. The link, size and depth refusals still published nothing. Input digests, output permissions, no-color PTY and empty socket traces were verified again.

Exact repaired revision `73cf0224004eb92d9f62743b43cfb268c911ec9d` passed `pnpm check` (1,165 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 165 tests in six files. Tarball SHA-256: `0f5d951cca8b29ee947be6efe6910e3148c2e7e1cf2a8623f09f626f4bb9150e`. The repair gate first caught an untyped map constructor; the corrected revision passed.

The second Sol Max review held for six more findings. The fixes add compiler binding diagnostics, separate computed method keys from their parameters, treat conditional callees as uncovered, track rename and move destinations with `IF EXISTS`, withhold limits after unscoped schema changes, and reject duplicate SQL defaults. The original and added cases agreed: seven matches, two negatives and 18 gaps. The three rejection controls and privacy checks passed again. The no-color PTY showed nine of 55 checks evaluated.

Exact revision `909c4af4cb971fc3e3ac1c7ac0c461768f8c9146` passed `pnpm check` (1,173 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 173 tests in six files. Tarball SHA-256: `0ca0f7971b86f360902c8ca9699da3629f844c7357d7b7d091d1c723622cdb01`. A separate bare JavaScript selection matched a browser offer with no network grant.

The third Sol Max review held for seven issues in import placement and lexical collisions, strict module suffixes, method decorators, wrapped member keys, database-qualified SQL targets, unscoped ownership drops, and multiple inline primary keys.

The third repair rejects the reported scope and grammar ambiguities. Repeated `CREATE TABLE` declarations also count as competing table-level changes, even when a second declaration omits the mapped column. Explicitly unrelated SQL schemas remain separate. The precision worksheet now has 33 CLI cases: seven matches, two negatives and 24 gaps. Three invalid selections again produced no report. The input hashes, private mode, inert side-effect check, socket isolation and no-color PTY still passed.

Exact revision `cc73b05202eb25981c54a3171feccc8bbbbf31a8` passed `pnpm check` (1,203 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 203 tests in six files. Tarball SHA-256: `0b8626f730aa996452845a69e188424353f2ad660f672467b4633394c12816e9`.

The fourth Sol Max review held for foreign-table and extension changes, partition and cascade dependencies, computed browser member calls, and script strict directives. The repair uses a general uncovered state for unsupported DDL that can affect other tables. Strict directives keep block bindings local. A computed credentials member stays uncovered instead of clearing the pattern.

Exact revision `c4ea9a593e07845ad66c13b0667808d33690c7fb` passed `pnpm check` (1,211 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 211 tests in six files. Tarball SHA-256: `19eede875d63ceb121f034bc21a3c9c9434667ad94ac8a2f69b6afcb1a265546`. The 39-case worksheet produced nine matches, two negatives and 28 gaps. All previous isolation and refusal checks passed again.

The fifth Sol Max review held for five findings. The repair checks whole SQL statements for partition actions and cascades before parsing individual forms, and marks foreign imports and `SELECT INTO` uncovered. Computed browser receivers and known package namespaces stay uncovered. Intervening lexical declarations prevent legacy function hoisting.

Exact revision `1d0ae62cbbecc1bc45fc71508b95788f9a72979f` passed `pnpm check` (1,222 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 222 tests in six files. Tarball SHA-256: `846bc75b55e43a3f68165a7190947528f1d38fd520a3ce89e92d0d1862d80775`. The 46-case worksheet produced ten matches, two negatives and 34 gaps. Private publication, no-color terminal output, input preservation and safe refusal checks passed again.

The sixth review held for parenthesized `SELECT INTO`, explicit descendant scope, cascade keywords in identifiers, computed import-equals calls, destructured catch bindings, and invalid object-property markers. The repair distinguishes names from clauses and blocks unsupported mutations without dropping independently scoped limits. The TypeScript checks keep the marked calls uncovered and reject the malformed literals.

Exact revision `f5cd050343e25886b8c0cef7a1da730f0f75e5be` passed `pnpm check` (1,229 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 229 tests in six files. Tarball SHA-256: `e75e8dfabbbe26ac0a40dc12d4ca9dadb1cb46cf0aac11f718352913e7310160`. The 53-case worksheet produced 11 matches, two negatives and 40 gaps. A valid width and a gap can coexist for separately scoped SQL clauses. All isolation and refusal checks still passed.

The seventh review held for one remaining blocker: [PostgreSQL can alter descendant tables without an explicit `*`](https://www.postgresql.org/docs/current/sql-altertable.html#SQL-ALTERTABLE-PARAMETERS). The repair keeps competing same-column limits unresolved within a selected file and across selected files in the same component. Distinct columns and disjoint `ONLY` targets retain their evidence. The scanner does not infer ancestry or execution.

Exact revision `95af9f3d514eff215fae55250ac21c79c7de4c99` passed `pnpm check` (1,231 tests, 76 files) and `pnpm test:compat:offline`. Focused run: 231 tests in six files. Tarball SHA-256: `293aa99693ea46977d1422e648f5c1f0043d002b9c423b98087348e1af9b4a3b`. All 57 labeled CLI cases agreed: 13 matches, two negatives and 42 gaps. Private output, unchanged inputs, link/size/depth refusal, no sockets, no source execution and the no-color PTY were checked again. The fresh independent Sol Max reviewer approved the exact revision.

## Phase 29 integrated evidence

The [integrated assessment](file-contracts.md#combine-linked-evidence) uses one inventory snapshot and one effective policy. The example has one included account, which loses confirmed direct access under the proposed refusal. The labeled forecast is modeled. The separate synthetic sample is not a lab observation and does not authorize the cutoff.

| Private CLI run | Expected and observed |
| --- | --- |
| Matching inventory, policy, audit, forecast and sample | One confirmed loss of one included account; 13 of 51 audit checks evaluated; sample passed, observed tests untested |
| Signature text limit increased from 2,048 to 4,096 characters | The inert capacity check passed. The old sample became unmatched. The access counts did not change. |
| Matching pass and fail plus stale and foreign samples | The target stayed conflicted. The stale and foreign samples remained separate. |
| Unrun sample | The test stayed untested. |
| Manifest at a different RP and instant | Both mismatches were reported. The declared source selection was not opened. |

The first private report SHA-256 is `b621ca961f56b130b69ccd29d1268432171184ffaeda8dd4ca05d421860e45bf`. The five CLI executions denied sockets and left source hashes unchanged. Each new output had mode `0600`. A no-color PTY showed the included denominator, missing observed tests, synthetic conflict and direct-loss blocker. Actual lab evidence is scheduled for Phase 42.

The initial gate found an unbound method. Exact repaired revision `9447f9547bef3096ab8513152fe5e368e70b613c` passed `pnpm check` (1,274 tests, 79 files) and `pnpm test:compat:offline`. The offline tarball SHA-256 is `ddefee1d6a6d39e2c036559e8a7c8a34cc3ca4c610a3ff1e20b087cfbeb757cf`.

The first independent Sol Max review held that revision: a foreign manifest skipped validation of explicitly supplied rule and capability files. The repair validates both before joining. Unmatched source selections remain unopened.

Exact revision `5baa82c1a771ee80f0cda0d445c7e33fe56a0e33` passed `pnpm check` (1,276 tests, 79 files) and `pnpm test:compat:offline`. The offline tarball SHA-256 is `16462df09e1d17fbc6c5135e96dca85eae4ecced6ad14e0e02947201b063ba80`. The five private reports and PTY agreed again. Two additional socket-denied runs with invalid attachments each returned 2, showed the affected field, and left no success artifact. A fresh independent Sol Max reviewer approved this revision.

## Phase 30 saved results

The [saved result](file-contracts.md#saved-reports) keeps deterministic content separate from the run receipt. Use `--bundle` with `assess`, `audit`, or `simulate`; direct JSON did not change. Use `validate` or `report` on the private bundle. Neither command reruns the assessment or verifies the original evidence.

| Verification | Observed result |
| --- | --- |
| 21 synthetic CLI bundles | An independent Draft 2020-12 reader accepted all 21. Separate arithmetic agreed on account partitions, transition margins, audit coverage, provider totals, experiment totals and all payload digests. |
| Pipe and 36-column no-color terminal | The pipe returned four confirmed losses. The terminal showed direct access from 10 to 6 of 12 and a private-path placeholder. |
| Totals-only input | 18 credential rows. Direct and recovery metrics remained unavailable. |
| Seven invalid files | A wrong digest, rehashed false count, rehashed false completeness, unsupported version, duplicate key, rounded integer and private field all exited 2 without a result. Diagnostics did not echo the private label. |

The socket-denied runs left input hashes unchanged and wrote `0600` outputs. The JSON and terminal snapshots stay private. The twelve-account payload digest is `19996b378abfd8928012eb553dbf8f5c4e397a1cf7fa9929486ff3f531d9d255`; the terminal snapshot SHA-256 is `18459d6c98cd2f69f8812bde2a6d26ff1ed7779527ea66ad2a2f8d8119b793f0`. A digest detects inconsistency, not evidence authenticity.

Earlier checks caught lint errors and nonportable empty tuples in two exported schemas. The repairs retain empty arrays without exporting a disallowed empty `prefixItems`.

Exact revision `b7773e3b334edc629445cf90fb6ec1eb75f77aaf` passed `pnpm check` (1,293 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `53b96b178fe368bf843d165a62a21adfc041089b6ec3e82fce9d3ba6ddc1a758`.

The first independent Sol Max review held for four issues: modeled evidence labels, contradictory audit roster declarations, unresolved frozen paths hidden by a complete label, and mismatched audit provenance. The repair preserves the original evidence label and rejects contradictions even when a caller recalculates the digest.

Exact repaired revision `f7617d3b8c5119b2f3b6f1d4f77d30deabd53282` passed `pnpm check` (1,297 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `19ecfe2aa603378b70118af394d35825e2bb88dde78c76cf1d5b5d044baa6164`. All 21 bundles passed the independent schema and arithmetic checks again. The original seven rejection probes still passed. Five added rehashed contradictions exited 2 without publication, and the deadline and grid reports retained `not-applicable` evidence. The focused frozen regression keeps unknown sign-in outcomes visible with known session coverage.

The second review found four more issues. The repair checks phased admission bounds against the fixed draw and profile, ties source receipt hashes to the inspected files, rejects an RP or time that contradicts the saved result, and labels illustrative counts as modeled rather than declared roster size.

Exact repaired revision `b83bc19133db95b1d51dbc36f55a2282db3dfd81` passed `pnpm check` (1,300 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `75dc475709c2aad5fab4c4e79f9d25cbb445452052dce6ca10623a348552c1bf`. All 21 bundles and 17 denial probes agreed. The no-color terminal labeled illustrative accounts as modeled, and the twelve-account terminal and payload digests did not change.

The third review held for four remaining contradictions: missing accounts across a fully scheduled rollout, a mismatched bundled example in a recipe, an unbound override hash, and an undeclared audit policy digest. The repair checks complete wave partitions, verifies recipe input modes, binds measured source and override hashes, and rejects extra semantic input roles.

Exact repaired revision `a644145174d9ab743b72714d33e0512acc232c96` passed `pnpm check` (1,301 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `7f0f5417bd4b60ed714443e550355dab28b75e0eea85919d4eae40b575af7f46`. The 21 example bundles and two additional valid controls agreed. All 22 invalid bundles exited 2 without publication. The pipe, no-color terminal, input preservation and socket isolation checks passed again.

The fourth review found two receipt gaps. The repair limits raw roles to files the invocation can read and checks rules, capabilities and history-anchor selections against a linked audit's digests.

Exact repaired revision `d5f20a1349a528face4ea51d23a7cb3b99ba7b85` passed `pnpm check` (1,302 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `6dc2474e46773a6a84d3964e7e65f68e0a5439ffd83bc0e83aa28abd0066cdbb`. The 21 example bundles passed independent schema and arithmetic checks; four additional valid controls passed. All 27 invalid bundles exited 2 without publication. Input hashes, no-color terminal and JSON pipe checks still passed. The traced commands opened no sockets.

The fifth review found that two replicates could claim different stratum sizes for the same fixed population. The repair checks sizes across replicates but leaves partial-rate admissions free to vary with the replicate draw. A regression moves one account between two strata without changing the total or admissions.

Exact repaired revision `f209f3dd4dbfa065ef0b2331452a905a1597f9cc` passed `pnpm check` (1,302 tests, 83 files) and `pnpm test:compat:offline`. Tarball SHA-256: `0f7b7c2b0504c21ba4d597f63975291b9c2f649ad8555fc067eac4722576db78`. The 21 standard example bundles and five additional valid controls passed. All 28 invalid bundles exited 2 without publication. Independent totals, digests, input preservation, narrow terminal, pipe and socket isolation still passed.

A fresh independent GPT-6.2 Sol Max reviewer approved that exact revision after checking the fixed-stratum repair and Phase 30 evidence. The approval covers saved reports, not live readiness, release, or authority to change an account.

## Phase 31 offline HTML

`report --format html` renders private saved results. It does not reopen their inputs. `--share` creates a separate limited copy. The copy omits the full breakdown if any positive count falls below the minimum cell size. It contains no private evidence or recipe.

| Check | Result |
| --- | --- |
| 26 private files | Rendered 21 saved examples, one with instruction-like text and a 96-character alias, and four withheld copies. No sockets, input changes, external resources or invalid fragment targets. Files were `0600`. |
| Disclosure | Four different withheld inputs produced identical copies. A synthetic 11-plus-1 distribution withheld both cells. A count of 10 can appear at threshold 10, but not 11. The CLI rejected 9 and rejected HTML as a saved input. |
| Offline browser | Chromium 158.0.8127.36 opened six views at 1,440, 390 and 320 CSS pixels, and at 720 CSS pixels with 2× pixel density. No remote requests or horizontal page overflow. The instruction-like text stayed text. |
| Access | Tab and Enter moved to the main section, to an outcome's reason and back to the outcome link. The accessibility tree named the chart and its exact-value table. Minimum contrast was 6.72:1 for text and 4.21:1 for boundaries. No screen reader app was tested. |
| Print | Printed Letter and A4 without background colors. Verified the outcome counts, warnings, times and repeated headers. The forecast and rollout now use separate tables so narrow print columns do not split short labels. |

An early check caught a change to the legacy unsupported-format diagnostic. The repair preserved that diagnostic. The HTML test also confirms that an earlier unknown sign-in outcome is not counted as a known prior eligible method.

Exact revision `470d864a5cea15701c29e43c580e15463a5407f8` passed `pnpm check` (1,308 tests, 84 files) and `pnpm test:compat:offline`. Tarball SHA-256: `ef08afe5d4f6a229010bec384de59692e9e60322db915409e1db33d1813d5b73`. Browser and print artifacts stay private.

The first independent Sol Max review held because a default print hid experiment assumptions in closed disclosures. The repair puts each control or variant's strategy and profiles beside its results in the reading and print order.

Exact repaired revision `5eb58fd0f2353a22ebe11f44bd3d7b659e7142c2` passed `pnpm check` (1,308 tests, 84 files) and `pnpm test:compat:offline`. Tarball SHA-256: `4cf5f3f01d66fbe59752ee8fc92c97146b1d5cc04d74969593669a32407573b9`. All 26 cases still passed. Both default print files showed the opportunistic control, deadline-driven variant, its cutoff and profile assumptions without opening a disclosure. The offline browser sent no requests.

A fresh independent GPT-6.2 Sol Max reviewer approved that exact revision. The tested output covers offline viewing and limited sharing, not publication approval or deployment readiness.

## Phase 32 comparison and CI gates

`compare` shows changed inputs before aggregate differences. It separates matched populations, matched strategy replicates and incompatible results. Expired waivers stay visible. Missing evidence is not a resolved finding. `check` applies exact thresholds to owner-only saved files. The [CI recipe](../examples/ci-check.sh) keeps comparison and check results private and propagates the check exit code.

| Check | Observed result |
| --- | --- |
| Policy and forecast | A policy change on the same one-account snapshot reduced confirmed direct access by one. Matched forecasts differed by four direct paths and zero unresolved outcomes in replicate 0. An incompatible pair had no deltas. |
| Schema and verifier | A 4,096-character capacity passed the inert check; 2,048 produced one confirmed new finding. Removing the observation could not clear it. Changing only the verifier build match changed a required verifier check from unavailable to pass. |
| Exact bounds | `5/12` met `5/12` and exceeded `4166/10000`. A zero denominator was unavailable, not zero. |
| Pinned baseline | The gate pin binds the compared facts and original result digest. The protected pin passed. The bare result digest was rejected even when its absolute condition passed. |
| Required observed test | A linked synthetic sample passed, but the observed target remained untested. The gate failed with `TEST_OBSERVATION_MISSING`. |
| Publication and presentation | The shell recipe returned 0 or 1 and kept both files at `0600` in a `0700` directory. PTY and offline HTML showed the recorded verdict and evidence limits. Chromium tested five letters at 320, 720 at 2× and 1,440 pixels, with a keyboard skip link, named table, no page overflow and no requests. No screen reader app was tested. |

A fresh unguided Sol Max agent used `./latchmap` and the public files from `0c8f5d31c8b6a0bab6a16ca6f12b2420b5c6def7`. Its executable linked the packaged program and parser chunks, without exposing source or the optional recipe. It used `check --input` with each supplied gate or limit file and a fresh `--out` path. It reported exit 1 as a valid failed gate (upper bound 5, limit 4), exit 2 as an invalid denominator at `/conditions/0/expected/denominator`, and exit 3 as an input size failure. It used `report` to verify the saved failure and did not use the nearby stale pass. It kept the account denominator and the distinction between four confirmed and one possible loss. It made eight shell calls, including two unsupported discovery utilities and a cleanup retry. It needed no hints or manual help. The 38 protected files did not change. Sanitized receipt SHA-256: `f4b1e13d3e6b28bc81c8e00854940e0efcf88c7239e15859f68f82b36fb3bc3d`.

On `cfae9da1ad10fbdb485667a7f59f5bbe29f62083`, `pnpm check` passed 1,315 tests in 85 files, and `pnpm test:compat:offline` passed. Tarball SHA-256: `dae612002d45133b64902bff3fe46fe3eba2164b048a3ba774fe76780659cbb0`. The installed CLI reproduced the same exit 1, 2 and 3 cases. Only exit 1 published a new result.

Three Astra Max attempts timed out without a verdict. A fresh isolated GPT-6.2 Astra Max review approved the exact content-bound revision for private offline use. It found no material defects. This does not establish live readiness, cutoff authority or release approval.

## Phase 33 local lab isolation

The [local lab](local-lab.md) starts outside the assessment CLI. It has a named disposable PostgreSQL directory, a private Unix socket and separate runtime and controller roles. The RP ID is `localhost`; HTTP binds only to `127.0.0.1` and checks the exact Host and supplied origin. There is no clock or fault override in ordinary startup.

On `8234aa2aafbd671408908d7eaa783dcd6645e27a`, frozen offline lockfile validation, `pnpm check` (1,315 tests in 85 files), `pnpm test:lab:isolation` on PostgreSQL 17.12 and `pnpm test:compat:offline` passed. The offline CLI tarball matched Phase 32. The isolation test verified clean setup, inspect, stop, restart and scoped reset. It rejected a foreign marker, external binding, wrong Host or origin, proxy and cross-site headers, ambient production and test settings, and reset without confirmation. The runtime can read the marker but cannot write it, create objects there or read restricted server settings.

Chromium 158.0.8127.36 opened the live lab in a disposable profile at 320, 390 and 1,440 pixels. The page did not overflow. Keyboard navigation reached the skip link and the live health response. The browser reported a secure context and made no non-loopback page requests. The profile and database were removed. No passkey ceremony, device capability, or cross-account behavior was tested.

Google's Modern Web Guidance passkey skill was installed outside the checkout at `9eb7c2884b645e85d6da1731fcaa96f5146f01a6`. The lab follows the primary WebAuthn and Secure Contexts specifications for the RP ID and origin. Same-user processes remain trusted; this is not OS privilege isolation or a deployable identity provider.

A fresh independent GPT-6.2 Sol Max reviewer approved the exact tested revision and found no material defects in scope.

## Phase 34 PostgreSQL storage

The [local lab](local-lab.md#upgrade-the-schema) records numbered migrations with byte digests. It separates scoped identities, credentials, policy history, operations, sessions, challenges and events. Storage locks policy then account, checks expiry after locking, and commits before browser interaction. A reservation does not authorize enrollment or retirement.

| PostgreSQL 17.12 check | Observed result |
| --- | --- |
| Clean setup and populated upgrade | Fresh setup passed. A failed upgrade preserved version 1 and the binary rows, with no partial table. The upgrade to version 2 preserved the same rows. A changed migration digest blocked serving and upgrade. |
| Constraints and permissions | Cross-owner references and credential ID reuse within one RP failed. The same ID in another RP passed. The database preserved NUL and high bytes, a 1,023-byte credential ID, a 4,096-byte public-key fixture and the unsigned counter maximum. Oversize, counter regression and invalid backup state failed. The runtime could not edit policy history, the marker or credential bytes. |
| Concurrency and expiry | Two backends competed for one reservation. A commit barrier and PostgreSQL's blocking view confirmed overlap. Identical requests reused one operation and event. A different key was blocked before expiry and accepted at equality. A different request with the same key did not change existing state. |
| Commit and restart | A deferred constraint proved rollback. A real serialization failure retried on a fresh connection. Test-only lost acknowledgments before and after sending `COMMIT` reconciled to no effect and one effect. Restart preserved four operation rows, three live reservations and five events. Scoped reset removed the named run. |

The first independent Sol Max review held `523de8d92faa0c0d3ae327f8553fc3f8c70c3078`. PostgreSQL normalized UUIDs before the application compared them, so a valid replay could conflict. Version 1 also allowed credential authority references that version 2 could not resolve. The repair compares typed UUIDs in SQL and adds each authority column with its foreign key. New tests cover mixed-case replay and reconciliation, and confirm that the populated prior schema cannot store a reference to a table it lacks.

On `e963b15c54ace62bda4f143f66c8b323c66d1d3d`, `pnpm check` (1,315 tests in 85 files), `pnpm test:lab:storage`, `pnpm test:lab:isolation` and `pnpm test:compat:offline` passed. The offline CLI tarball still matched Phase 32. A fresh independent GPT-6.2 Sol Max reviewer closed both findings. The commit acknowledgment faults were test injections, not a transport-failure observation. No WebAuthn or real-account authorization was tested.

## Phase 35 lab authority

| Boundary | Observed result |
| --- | --- |
| Bootstrap | Only the checked local baseline allowed a new empty account to redeem its code. Same-code and distinct-code races each opened only one session. Spent and expired codes were refused. A backward clock step did not free the current slot or reopen a replaced slot. |
| Browser and session | Chromium 158.0.8127.36 accepted the Secure, HttpOnly cookie on localhost. Invalid CSRF and a different port were refused. Logout invalidated authority, and the spent code could not reopen it. The disposable page made no non-loopback requests. |
| Challenge and limits | PostgreSQL tests refused the wrong purpose, account, operation, origin, credential and options. Only one concurrent claim and one completion succeeded. Tests covered expiry at equality and after lock waits. Six malformed or mismatched attempts spent the session budget. The seventh was limited. |

The first Sol Max review held the phase on five issues: unchecked policy, stale decision time, missing origin scope, concurrent bootstrap sessions, and uncharged failed attempts. The next review closed the first three. It found that malformed UUIDs rolled back the debit and a backward clock step could free the bootstrap slot. The final revision validates identifiers before SQL and stores the current slot durably. A fresh Sol Max reviewer closed both findings.

On `750971a6f307426004de46d6164a280cba01b461`, `pnpm check` (1,315 tests in 85 files), `pnpm test:lab:authority`, `pnpm test:lab:storage`, `pnpm test:lab:isolation` and `pnpm test:compat:offline` passed. The lab ran on PostgreSQL 17.12. The offline CLI tarball still matched Phase 32. The browser and database runs were removed. No WebAuthn signature, physical device, or real account was tested.

## Phase 36 conventional WebAuthn

| Check | Observed result |
| --- | --- |
| Chromium 158.0.8127.36, virtual CTAP2 | Deferring opened no creation request. Consented creation saved one key pending proof. A separate assertion activated it. After sign-out and restart of HTTP and PostgreSQL, discoverable sign-in and sign-out succeeded. No page request left loopback. |
| Software authenticator 0.2.18 | RS256 registration and proof succeeded with SimpleWebAuthn 14.1.0. Optional transports and an allowlisted proof handle could be absent. The lab refused the wrong origin, RP, challenge, key algorithm, presence, verification, or owner handle. Missing discoverable handles and unproved keys could not sign in. One of two simultaneous completions succeeded. |
| Counter and lifecycle | The signed fixtures accepted zero-to-zero and refused an equal nonzero counter. Proof rotated the session and invalidated bootstrap. The status view showed pending and active states with the UTC proof time. |
| Wire and display | A deterministic property checked byte preservation and rejected padded aliases at credential ID lengths 1–1,023. The browser showed consent and pending proof at 390 px and the ready state at 320 and 1,440 px. The tests inspected the actual page, not the design prototype. |

On `253af9a2aa99b625e93e2e4d89d2a316f65bf55f`, `pnpm check` (1,316 tests in 86 files), `pnpm test:lab:webauthn`, `pnpm test:lab:authority`, `pnpm test:lab:storage`, `pnpm test:lab:isolation` and `pnpm test:compat:offline` passed. The lab used PostgreSQL 17.12. The offline CLI tarball still matched Phase 32. The browser and database runs were disposed.

A fresh independent Sol Max reviewer approved the phase. The reviewer noted that a browser with cleared cookies cannot prove rejection of a previously issued token. A separate probe sent the pre-logout credential-session token on the same revision and observed refusal. Registration used attestation `none`, which supplies no attestation signature. The virtual, software and encoding checks establish no physical-device, provider, production or replacement capability.

## Phase 37 ordinary replacement

| Lane | Observed result |
| --- | --- |
| Signed software, PostgreSQL 17.12 | An original-only account stayed held. Failure at the two-minute observation boundary withdrew earlier coexistence evidence. A fresh observation allowed consented creation on the same account with the same handle and the original in the exclusion list. Cancel left the original active. A discarded registration reply left one pending passkey. The pending passkey could not sign in, and the original could not prove the replacement. |
| Separate proof and retirement | Both passkeys remained active after proof. Only a fresh sign-in with the proved replacement allowed retirement review. Expired proof blocked retirement even after that sign-in. A successful retest restored eligibility. Explicit retirement invalidated the original path and its session. A new sign-in with the replacement succeeded. |
| Chromium 158.0.8127.36, two virtual CTAP2 authenticators | At 390 px, **Do this later** sent no creation request. The actual management page showed consent, pending proof and explicit retirement. A canceled retest did not claim success. A lost HTTP 200 reply recovered from the matching saved receipt. A stale screen with another saved proof did not credit its interrupted retest. **Keep old passkey** sent no retirement request. Zero browser requests left loopback. |

The first Sol Max review held `d908b8a7e5704abfad6469a4b80cfe5092d5167f`. A delayed or failed observation could leave usable coexistence evidence. The UI could also mistake an older proof for a new result. The second review closed the coexistence finding on `e2d41400786a63e419dafbedf38688fa9b889468`. It found that timestamp comparison still credited unrelated proof on a stale screen. The repair requires the saved receipt for the exact submitted test. The third independent Sol Max reviewer approved it.

On `e97a33e42516b4c5b7aaa84664c8db05c5ca8898`, `pnpm check` (1,316 tests in 86 files), `pnpm test:lab:replacement`, `pnpm test:lab:replacement-ui`, `pnpm test:lab:webauthn`, `pnpm test:lab:authority`, `pnpm test:lab:storage`, `pnpm test:lab:isolation` and `pnpm test:compat:offline` passed. The CLI tarball matched Phase 32. The browser check removes only its disposable, unregistered preflight key before discovery. Recovery checks the current receipt, not proof history. These observations establish no physical-device capability or production authority.

## Phase 38 emergency distrust

| Check | Observed result |
| --- | --- |
| Boundary at the incident instant | A sole ES256 path had one active credential before the incident. The lab refused an outstanding creation and sign-in at the incident instant. It refused the old session and the original key one millisecond later. It quarantined the original, with no pending or active key left. Recovery eligibility remained unresolved. |
| Proof and independent access | A second account had an independently enrolled RS256 key and a proved RS256 key derived from ES256 authority. Three active rows became one active and two quarantined. The old session, dependent login, retest and retirement were refused. A fresh independent sign-in worked. The incident kept enrollment frozen. |
| Restore and rollback | Ordinary rollback and restart did not restore access. A real `pg_dump` and `pg_restore` returned the application database to its pre-incident state. The separate retained anchor blocked startup. Reconciliation reapplied the verified incident, and the restarted lab still allowed only the independent path. |
| Model and browser scope | Six focused recovery model cases passed separately. The lab did not perform support recovery. On `2259773f2d391fa6da0d9a0dbe41b16576d81cc8`, Chromium 158.0.8127.36 showed refusal, independent sign-in and the enrollment freeze at 390 px. No page request left loopback. |

The first Sol Max review held the phase because a matching ordinary head could hide a divergent earlier document. The shared-lock check now requires the complete sealed ordinary history. A regression uses the genuine ordinary head with a different baseline document. Startup and grants both fail closed. The storage upgrade fixture uses the genuine baseline and still tests a serialization retry. A fresh independent Sol Max reviewer approved `02e8bbf9d26b14ca37382cdb686765919be4da43`.

On the approved revision, `pnpm check` passed 1,316 tests in 86 files. `pnpm test:lab:incident`, `pnpm test:lab:replacement`, `pnpm test:lab:replacement-ui`, `pnpm test:lab:webauthn`, `pnpm test:lab:authority`, `pnpm test:lab:storage`, `pnpm test:lab:isolation` and `pnpm test:compat:offline` passed. The CLI tarball matched Phase 32. The PostgreSQL 17.12 drill restored only its disposable application database. It did not replace the operator anchor or establish physical-device or production capability.

## Phase 39 browser rotation control

`pnpm test:lab:rotation` drove Chromium 158.0.8127.36 with two CTAP2 virtual authenticators and PostgreSQL 17.12. Internal and USB transports both used resident keys and user verification. The harness controlled presence separately for each authenticator. The page ran at 390 px with zero requests outside the lab origin.

| Check | Observed result |
| --- | --- |
| Consent and availability | Without coexistence proof, the lab held enrollment. **Do this later** made no native ceremony call. With the destination withheld, the user canceled without saving a replacement. This is not a device support result. |
| Separate proof | The new row stayed pending after a canceled test. An assertion from the exact new key activated it. The original stayed active until explicit retirement. |
| Persistence | PostgreSQL stored two distinct verified credentials with COSE ID `-7`. After the HTTP server and database restarted, the old assertion received `403` and the new assertion received `200`. |

The `lab-credential-rotation` seal (epoch 4, digest `5e2db53cfb8480fdc67cfcfcd23c6633ac10b1abd6811ac3770d9ac3cb90e5c8`) permits retirement of the named credential only. Zero algorithm migrations. The result is `observed_virtual`, not a physical-device, provider or production claim.

The fresh Sol Max reviewer approved `ee27bc05d4d617f8648a913a343dbddf10fc8be8` with no material findings. `pnpm check` passed 1,316 tests in 86 files. The rotation, incident, replacement, replacement UI, WebAuthn, authority, storage, isolation and offline compatibility commands passed on that revision. The CLI tarball matched Phase 32.

## Phase 40 browser algorithm change

The Chromium virtual lane observed one algorithm change on one synthetic account. PostgreSQL stored an ES256 (`-7`) source and a different RS256 (`-257`) target. The target stayed pending until its own signed test. Explicit retirement changed only the source row.

| Check | Observed result |
| --- | --- |
| Disabled registration choice | The lab refused ES256 registration with `403`. No replacement appeared. The next consented offer contained only RS256. |
| Persistence and sign-in | The source remained retired and the proved target remained active after HTTP and PostgreSQL restarted. A fresh source assertion received `403`. A fresh target assertion received `200`. |
| Rotation control | The separate ES256-to-ES256 test still reported zero algorithm migrations. |

The ordinary seal was `lab-ordinary-replacement` (epoch 2, digest `cfcff1ec3f290272e4a6f5a4d2e72e55427b241c8f216342774e11e671f71d96`). See the [capability matrix](capabilities.md#local-replacement-observation) for exact builds and untested environments. This is a process test, not an algorithm cutoff or a security recommendation.

The fresh Sol Max reviewer approved `6f2a718c4df504904692b5af3594b23756f12e32` with no material findings. `pnpm check` passed 1,316 tests in 86 files. `pnpm test:lab:replacement-ui`, `pnpm test:lab:rotation` and `pnpm test:lab:replacement` passed on the same revision.

## Phase 41 durable fault boundaries

| Check | Observed result |
| --- | --- |
| PostgreSQL overlap | Both start orders gave one conflict. Fifty fresh accounts each ran two overlapping registration completions. All 50 losing submissions and keys were refused. Zero duplicate effects. The 52 pending targets checked after restart needed their own proof before sign-in. |
| Interrupted claim or save | A lost claim acknowledgment and a confirmed PostgreSQL backend stop each left one claimed challenge and no replacement row. Both required challenge expiry and a fresh request. The old challenge and unregistered device key earned no access. |
| Incident order | For registration and proof, incident-first refused the claimed request. Finish-first reached the write before distrust. Both orders cancelled the migration and refused the stale sessions. After restart only the independently enrolled RS256 path worked. |
| Chromium virtual | A rolled-back save left an exact device-only key and intact original sign-in. A delayed submission reached the two-minute expiry and earned no credit. Withholding the original blocked new options without changing its row. A dropped HTTP `200` left one pending row after restart. The retry added none. |
| Limits, flags and cleanup | Signed HTTP accepted 4,096-byte options and a 24,576-byte finish. One additional byte returned `413`. A 65,536-byte inert datum round-tripped and used 764 stored datum bytes. The index was eligible for a scoped 1,023-byte credential lookup. Signed backup state changes persisted, but changed eligibility did not. A killed lab server restarted, and failed browser startup left no listener or lab directory. |

The first Sol Max review held `51c7fbe0a9d0da0e94533bb5304a6bc446cf9c05`. A generic HTTP failure could not prove backend termination. The harness now requires PostgreSQL's positive stop receipt before it accepts the separate request failure. A fresh Sol Max reviewer approved the repair. The injected error does not prove a driver-level `COMMIT` failure.

On `3207b8559891342d10fc11bc29ff901cd01b209d`, `pnpm check` passed 1,316 tests in 86 files. `pnpm test:lab:fault-races`, `pnpm test:lab:fault-ui`, `pnpm test:lab:replacement` and `pnpm test:lab:replacement-ui` passed. Rotation, incident, WebAuthn, authority, storage, isolation and offline compatibility passed on the initial revision. The built CLI differed from Phase 39 only in the shipped capability document. Actual overwrite and delayed synchronization remain model-only. No physical devices were tested.

## Phase 42 lab reconciliation

`pnpm test:lab:reconcile` matched all compared fields across seven synthetic histories. Each case used one account and a fresh PostgreSQL 17.12 run.

| Lane | Observed agreement |
| --- | --- |
| Chromium virtual, proved and pending | A proved replacement persisted and the original remained active. The incomplete case kept one pending replacement without proof. |
| Chromium virtual, refused and rolled back | A refused offer created no replacement. A failed save left one device-only key and no stored replacement. The original still signed in. |
| Chromium virtual, device loss | Controlled source removal and a rolled-back save left no direct path on the tested devices. This does not establish a physical overwrite. |
| Signed software, emergency | An independently enrolled key still signed in after restart. The account with only dependent authority could not sign in. |

The first Astra Max reviewer held `7177e5dc12d6231e33fd190d4e4b3d5c66f59405`. Matching source-loss counts did not establish a replay of the save. Replays also appeared as verifier samples for a different assessment. The repair labels refusal and source loss as outcome-only. It keeps the observed and modeled policy digests, times and environment separate from the companion assessment. A fresh Astra Max reviewer approved `d55e18588acd0a4b94b2fbb1c3c095f3b325c58e` and closed both findings.

On the approved revision, `pnpm check` passed 1,318 tests in 87 files. The live command saved its table, companion assessment, gate and combined HTML in a `0700` scratch directory with `0600` files. Chromium 158.0.8127.36 rendered both letters at 390 px without page requests or page overflow. The altered row showed pending `0` observed versus `1` modeled. The companion rejected the foreign environment sample. Its required-observation gate failed with `TEST_OBSERVATION_MISSING`. No replay supplied a verifier sample or physical observation.

The ordinary table SHA-256 was `b5ed0f32b26e2787c56874816486b3c5ab5f74d53ecbe4d02940a98cff8b8ea6`. The altered table SHA-256 was `046738b8797ec38eab7ceb9adc39405a9460f0758640ba4c745f26fa90889436`. The tables and letters remain outside the checkout. CI runs the fixed comparison and report controls through `pnpm check`. Live Chromium and signed software verification ran locally.

## Phase 43 privacy and untrusted inputs

On `3e43edcb88118d3dc11a8d23ceef2f9798097306`, `pnpm check` passed 1,319 tests in 87 files. `pnpm build` and both default and strict packed checks passed. The strict CLI and signed lab checks ran on Linux x64 in a read-only container with only loopback. Node 26.14.0, PostgreSQL 17.12, `strace` 6.13 and `setpriv` 2.41.5 ran in image `sha256:a5142aa0ec4fd3c91c6a263bf4a68b280dae6d3e3707d9f275f50272befb6420`.

| Check | Observed result |
| --- | --- |
| Installed CLI | Seven canaries across 16 flows. Eight refusals or execution failures, one handled interrupt and one killed process. No prohibited marker or network syscall. The archive and install each contained the same 69 expected files. |
| Private and shared output | The explicit detail kept account and credential aliases in the permitted owner-only JSON fields. It could not be bundled or shared. The share copy withheld a small cell and its complement. The comparison used the same saved input twice. It does not establish safety across releases. |
| Crash and writes | `SIGKILL` during the second SQLite insert produced empty streams and no final file. Only the empty staged body, SQLite database and permitted journal could remain in their private directories. Landlock denied a control write outside each allowed scope. Its rules cover writes, creation, removal, links, moves and truncation, not arbitrary metadata changes. |
| Signed lab | Five rejected requests, one proved credential and a removed cluster. The trace counted 17 HTTP connects, 28 private database connects, one bind each, four expected NSS misses and 22 denied `io_uring` setups. No DNS or unexpected destination. The two issuing responses were checked as decoded HTTP text, not wire bytes. |
| Parser property | Seed `0x43c0ffee` covered 96 generated documents, variable chunk boundaries, depth limits and 96 invalid UTF-8 suffixes. The cases used independent expected declarations. |

The first Sol Max review held `b45553ec740055b446ccae368a059be14fb579ca` on crash evidence, transient writes and missing scans of issuing responses. The second closed the write finding. It required an exact residue check and rejected the use of reserialized JSON as evidence about an original response. The final independent Sol Max review closed both on the tested revision. The native host refused the strict lab run because it had live NSS sockets. The isolated run mounted no host NSS endpoint.

The private aggregate receipt SHA-256 was `a5954ccdd04174e3d11f2224a41656b640ef4e273cc1e2ead02568f1d54c52da`. The installed tarball matched Phase 42. The default CI check has no upload step and reports the write fence as not run. No raw network trace or report was retained in the repo. See [privacy limits](boundaries.md#privacy-review).

## Phase 44 scale and interruption

The clean checkout at `0f2db14e1a43e37bab2df813bf452eba6266c145` passed `pnpm check` (1,338 tests in 89 files) and `pnpm test:compat:offline`. The packed CLI SHA-256 was `658b76f16351b9a2a3f24dea8a948770fe16b5766e260faa7aed117494f90a60`. The 128-account smoke matched generated and indexed results. The mixed 1,024-account test independently checked all five outcome counts. The UTC parser property used seed `0x44da7e` with 1,024 generated times and explicit calendar boundaries.

The reference runner used Linux 7.3.5 x64 on an Intel Core Ultra 9 275HX. It used CPUs `0,2,4,6`, the `powersave` governor, 8 GiB RAM with no swap, and an ext4 volume on local NVMe. The run started with 182,647,459,840 bytes free. Only loopback was present. Runtime: Node 26.14.0, SQLite 3.54.1 and Python 3.14.10. The [run procedure](compatibility.md#scale-and-interruption-checks) records the timing and memory methods.

Fixture preparation and dependency installation were outside the timed work. All 32 scheduled runs met their limits. No worker child process or CPU quota throttling was observed. The cgroup peaked at 8,589,934,592 bytes including file cache. The largest sampled file cache was 8,305,782,784 bytes. The table reports the operating system's peak Node RSS separately.

| Workload | Trial | Wall seconds | Peak RSS bytes | Scratch bytes | Events per second |
| --- | --- | --- | --- | --- | --- |
| B1 planned | Warmup | 398.269 | 238,682,112 | 0 | 121,726 |
| B1 planned | Timed 1 | 406.261 | 237,391,872 | 0 | 119,332 |
| B1 planned | Timed 2 | 408.005 | 239,566,848 | 0 | 118,822 |
| B1 planned | Timed 3 | 409.364 | 239,206,400 | 0 | 118,427 |
| B1 immediate refusal | Warmup | 158.968 | 234,995,712 | 0 | 232,751 |
| B1 immediate refusal | Timed 1 | 158.616 | 231,972,864 | 139,532 | 233,268 |
| B1 immediate refusal | Timed 2 | 160.394 | 233,750,528 | 0 | 230,682 |
| B1 immediate refusal | Timed 3 | 158.027 | 234,909,696 | 0 | 234,137 |
| B1 fixed groups | Warmup | 335.270 | 290,803,712 | 147,217 | 144,624 |
| B1 fixed groups | Timed 1 | 336.189 | 292,208,640 | 0 | 144,229 |
| B1 fixed groups | Timed 2 | 342.600 | 290,689,024 | 147,217 | 141,530 |
| B1 fixed groups | Timed 3 | 327.605 | 295,190,528 | 147,217 | 148,008 |
| B2 resolved cohort | Warmup | 402.067 | 229,183,488 | 0 | 120,576 |
| B2 resolved cohort | Timed 1 | 416.704 | 227,287,040 | 0 | 116,341 |
| B2 resolved cohort | Timed 2 | 417.831 | 227,332,096 | 0 | 116,028 |
| B2 resolved cohort | Timed 3 | 403.945 | 227,733,504 | 0 | 120,016 |
| B2 indexed stream | Warmup | 800.889 | 223,023,104 | 6,361,042,944 | 60,533 |
| B2 indexed stream | Timed 1 | 764.766 | 239,009,792 | 6,361,042,944 | 63,392 |
| B2 indexed stream | Timed 2 | 705.922 | 275,361,792 | 6,361,042,944 | 68,676 |
| B2 indexed stream | Timed 3 | 712.538 | 244,662,272 | 6,361,042,944 | 68,038 |
| B3 mixed 10,000 | Warmup | 11.361 | 239,181,824 | 57,683,968 | 97,355 |
| B3 mixed 10,000 | Timed 1 | 11.365 | 215,838,720 | 57,683,968 | 97,319 |
| B3 mixed 10,000 | Timed 2 | 11.628 | 215,584,768 | 57,683,968 | 95,117 |
| B3 mixed 10,000 | Timed 3 | 11.563 | 246,149,120 | 57,683,968 | 95,651 |
| B3 mixed 100,000 | Warmup | 108.804 | 225,931,264 | 580,513,792 | 101,515 |
| B3 mixed 100,000 | Timed 1 | 118.618 | 230,019,072 | 580,513,792 | 93,116 |
| B3 mixed 100,000 | Timed 2 | 118.718 | 225,153,024 | 580,513,792 | 93,038 |
| B3 mixed 100,000 | Timed 3 | 120.543 | 225,226,752 | 580,513,792 | 91,629 |
| B3 mixed 1,000,000 | Warmup | 1178.559 | 240,574,464 | 5,846,003,712 | 93,742 |
| B3 mixed 1,000,000 | Timed 1 | 1134.340 | 237,891,584 | 5,846,003,712 | 97,397 |
| B3 mixed 1,000,000 | Timed 2 | 1121.142 | 236,515,328 | 5,846,003,712 | 98,543 |
| B3 mixed 1,000,000 | Timed 3 | 1194.920 | 235,601,920 | 5,846,003,712 | 92,459 |

Median / maximum of the three timed runs:

| Workload | Wall seconds | Peak RSS bytes | Scratch bytes | Events per second |
| --- | --- | --- | --- | --- |
| B1 planned | 408.005 / 409.364 | 239,206,400 / 239,566,848 | 0 / 0 | 118,822 / 119,332 |
| B1 immediate refusal | 158.616 / 160.394 | 233,750,528 / 234,909,696 | 0 / 139,532 | 233,268 / 234,137 |
| B1 fixed groups | 336.189 / 342.600 | 292,208,640 / 295,190,528 | 147,217 / 147,217 | 144,229 / 148,008 |
| B2 resolved cohort | 416.704 / 417.831 | 227,332,096 / 227,733,504 | 0 / 0 | 116,341 / 120,016 |
| B2 indexed stream | 712.538 / 764.766 | 244,662,272 / 275,361,792 | 6,361,042,944 / 6,361,042,944 | 68,038 / 68,676 |
| B3 mixed 10,000 | 11.563 / 11.628 | 215,838,720 / 246,149,120 | 57,683,968 / 57,683,968 | 95,651 / 97,319 |
| B3 mixed 100,000 | 118.718 / 120.543 | 225,226,752 / 230,019,072 | 580,513,792 / 580,513,792 | 93,038 / 93,116 |
| B3 mixed 1,000,000 | 1134.340 / 1194.920 | 236,515,328 / 237,891,584 | 5,846,003,712 / 5,846,003,712 | 97,397 / 98,543 |

B1 planned charged 48,479,845 events per trial. Each forecast had 605,147 target accounts, 236,672 other direct accounts and 158,181 with no eligible path. Recovery-only and unresolved counts were zero. Each 147,296-byte forecast had SHA-256 `caf1ae0743d34bb5509bb5e16ba4ffaa362ee56e090ee5f8067867a085027561`.

B1 immediate refusal charged 37,000,000 events per trial. It disabled alternative-led migration and produced no new targets. All 599,215 accounts with an independent direct path kept it. The other 400,785 accounts had no eligible path, 242,604 more than under planned retirement. Each 139,532-byte forecast had SHA-256 `87587d1a35df974a69946abf0a9f51be90f51a57399fa50477e5c297c6d1109d`. The scratch sample caught output staging in one trial. This workload does not use a disk index.

The fixed groups produced 850,000 returns, 637,500 offers and 605,625 proved replacements. The final buckets were 605,625 target, 236,625 other direct and 157,750 with no eligible path. The fixed allocations check exact aggregation. The seeded runs check reproducible draws. The fixed control charged 48,488,125 events per trial. Each 147,217-byte forecast had SHA-256 `c1a7559114bb461ecd8fb3dea7236287ea4a89d6f1a67b1cc8914d892f83ddf4`.

B2 resolved cohort matched the seeded B1 decisions, daily series and event counts. Each 147,228-byte forecast had SHA-256 `5e199ffddbd4ba5ad82140ffcb0bdb07f30aaf2d5cacc7486da46bfcb70b99cc`. The normalized stream contains the same million identities and resolved facts in 11,194,505 rows. Preparing the 4,894,242,093-byte input took 77.158 seconds. Its SHA-256 was `a27b1925d4ab7011f3271f02f7cd6e3eb3c6921bdc161f417d1a42859657aa70`.

B2 indexed stream read the same input digest on every run. Output bytes and event counts matched the resolved cohort. Verified import took 246.768 to 283.620 seconds across the four runs. Sampled scratch stayed below the 8 GiB limit and was empty after each run.

The mixed input included every account. Events grew from 1,106,042 at 10,000 accounts to 11,045,202 at 100,000 and 110,480,894 at one million. Scratch grew with input size. Peak RSS stayed below 247,000,000 bytes at all three sizes. The slowest million-account run had only 5.080 seconds left under the 1,200-second limit. Repeat this gate on the exact release candidate. Do not infer performance on another runner.

| Mixed accounts | Input rows | Input bytes | Prep seconds | Input SHA-256 |
| --- | --- | --- | --- | --- |
| 10,000 | 104,373 | 44,516,136 | 1.011 | `e4f847ef7035ee9bb545ba2ecf63f769636adbb3dd0462de296d32ba10da9a13` |
| 100,000 | 1,043,639 | 448,685,292 | 7.173 | `946b68b893c22bb046bb547c081174ba077000c1fe22a8b414505b4e2404dbfd` |
| 1,000,000 | 10,436,376 | 4,522,522,014 | 67.681 | `35ed0f9f6f5d4db0d9900cdba06a34700aa6a410af2a8cf9ac01b1208f065049` |

| One-million-account view | Target | Other direct | Recovery only | No eligible path | Unresolved |
| --- | --- | --- | --- | --- | --- |
| Snapshot, current policy | 100,000 | 900,000 | 0 | 0 | 0 |
| Snapshot, refuse now | 100,000 | 128,572 | 70,130 | 647,352 | 53,946 |
| Forecast, after day 61 cutoff | 555,516 | 63,503 | 34,677 | 319,541 | 26,763 |

The snapshot compares policies on the same records. The forecast uses the 90-day synthetic history. It recorded 380,981 recovery needs and no completions. The day-10 outage prevents a commit. There is no return after day 40. The fixture does not exercise a pending-proof retry at the next opportunity.

Forecast hashes, assessment payload digests and HTML hashes matched within each size. The assessment envelope's runtime receipt varies.

| Mixed accounts | Artifact | Bytes in warmup | SHA-256 |
| --- | --- | --- | --- |
| 10,000 | Forecast | 406,035 | `cabd8426ff704247fb6427415a33a2e215953bfc3086c3d939a8d7943f7dff9c` |
| 10,000 | Assessment payload | 5,413 with receipt | `9de3e87860d3fe9d8df33ed584978152f11bc858031dafbead1ef3959bce9c5f` |
| 10,000 | HTML | 13,982 | `7209254cf0ec53fc354a94099f3f36d40f16d6b4b844b911f6a99b77dbfcd016` |
| 100,000 | Forecast | 414,695 | `4478c5f3e70943933ee1183a36c945ca80714dfa05cede943104c391ac3a99e6` |
| 100,000 | Assessment payload | 5,464 with receipt | `c81727c77ff2d1338e59788b024b52714f77b0b5b2be84eda1e6ce8ee5f5a9e8` |
| 100,000 | HTML | 14,016 | `f5b53c0b1bf416fa9395f45d6157f4f72904c21bdb18edbdea227e87fe2105b9` |
| 1,000,000 | Forecast | 423,355 | `82f6baaea70da1847af4f806ca3ddafa0910bdb13d2c05185062619a5c2bec9a` |
| 1,000,000 | Assessment payload | 5,515 with receipt | `9bb7a67dac85284502680e79938b64c3faa3dcf12363525ebb08e6361fbec451` |
| 1,000,000 | HTML | 14,050 | `34449a494965f9840a5e7ce87b8171d367faf76275318f6f77e2cb89bfaa39ea` |

| Control | Result | Wall seconds | Peak RSS bytes | Scratch bytes |
| --- | --- | --- | --- | --- |
| Forced row cap, 1,000,000 input | Exit 3, `MAX_ROWS` | 0.304 | 120,582,144 | 0 |
| Forced scratch cap, 1,000,000 input | Exit 3, `INVENTORY_SCRATCH_LIMIT` | 0.304 | 127,586,304 | 0 |
| Real disk exhaustion, 2 MiB tmpfs | Exit 3, `INVENTORY_SCRATCH_LIMIT` | 0.405 | 139,976,704 | 1,896,448 |
| `SIGINT` at SQLite insert 330 | Exit 130, `interrupted` | 0.303 | 129,544,192 | 0 |
| Restart with the same 10,000 input | Exit 0, same input and semantic output | 12.422 | 233,066,496 | 57,683,968 |

None of the failed attempts published a result or left scratch files. The exact-revision fast tests also accepted 4,096 account children and refused 4,097. A separate `SIGKILL` test checked source preservation and no final output, with private residue allowed.

The private reference receipt SHA-256 was `5293781c3804b077ad8da19985fa3e7c18eac12f51cf2ecaeb55d5254c13e083`. It includes the commands, setup measurements, stage times, file-cache samples and output hashes. Chromium 158.0.8127.36 displayed the denominator and unresolved count at 390 pixels. The page had four tables, no horizontal document overflow and no non-file requests.

The first Sol Max review held the gate on parent directory sync failure and the missing first emergency observation check. The repaired runner withdraws its new directory when that sync fails. An injected `EIO` after rename left no output, preserved an unrelated file and allowed a clean restart. A failed run must not count as a valid result even if an abrupt stop or a storage fault prevents cleanup.

The emergency control now rejects an incorrect first boundary even when the horizon matches. All four saved million-account results showed immediate refusal at Jan 1 00:00 UTC. All 36 observations recorded 599,215 direct paths and 400,785 with no eligible path. The restart check now binds the input digests too.

The first repair did not pass strict TypeScript. The final repair at `7fb1092441aac76ae4d7d66ea48bcac0907577a7` passed `pnpm check` (1,340 tests in 90 files) and the isolated 128-account smoke. The smoke retained all stable digests, decisions and event counts. The [mixed scale reference](../fixtures/benchmarks/mixed-90-day.json) matched all four measured runs. The repair changed benchmark tools, not the scheduler or offline product. The million-account timings remain observations of `0f2db14e1a43e37bab2df813bf452eba6266c145`. The fresh Sol Max review approved the repaired revision. Phase 49 must remeasure its own build.

## Phase 45 release verification

The [workflow](../.github/workflows/check.yml) uses the [versioned check list](../tools/release-matrix.ts). It separates the proposed merge, scheduled, and exact candidate profiles. The maintainer owns the scheduled checks. Only the scheduled workflow on `main` aggregates native receipts. Pull requests receive no write or publishing permissions.

| Check at `e05b77e5e21414abde3f5dcb71915690acf827e1` | Observed result |
| --- | --- |
| Clean frozen workspace | `pnpm check` passed 1,390 tests in 92 files. The release workspace ran 10,000 generated histories and passed 1,399 tests in 92 files. No skips, unresolved tests, or retries. |
| Fault controls | The oracles rejected six changed synthetic observations: distrust, proof, ownership, a failed write, missing evidence, and duplicate counts. |
| Build, offline pack, and Linux parity | The clean install passed. Both line endings gave the same assessment. The two case-sensitive aliases remained distinct. Traversal and links were refused. A second publication did not replace the private file. |
| PostgreSQL and Chromium | The smoke passed three probes. Three consecutive full runs passed 14 probes each in 112.726 s, 96.047 s, and 95.741 s. Each used a new isolated container and the same revision and batch. None retried. |
| Package privacy, scale, and guides | The strict write fence and the 128-account smoke passed. Installed examples, Markdown lint, and schema export passed. The smoke does not qualify a scale claim. |
| Tool and dependency checks | `actionlint` 1.7.9 passed. Gitleaks 8.30.1 passed the history scan. The registry audit passed after the development-only KaTeX update for `GHSA-238p-pmpm-9mq7`. |
| Verifier controls | The merge evidence passed. Removing `lab-smoke` returned `missing_receipt`. Changing the package digest without changing its bytes returned `package_digest_mismatch`. Both failures exited 1. |

Linux x64 kernel 7.3.5, Node 26.14.0, pnpm 10.34.9, npm 11.21.3, PostgreSQL 17.12, Chromium 156.0.8078.4, strace 6.13, and setpriv 2.41.5. The lab ran on loopback with a disposable browser home. Seeds: `0x912c8d1f`, `0x43c0ffee`, `0x45c0ffee`, `pml-control-1`, and `pml-mixed-1`.

- Package SHA-256: `9fdbe8f4051b72d5356a1a07193be104d6ff6d9eb49f8cf2953c878fe82cdac1`.
- Semantic SHA-256: `06a59d1f779b56e4810f93ff62dbe983e2f7e5e0f4b78760abdcc7b6ed1755d6`.
- Frozen lock SHA-256: `c1928e113aa2d9b49feab74efa40fcd1c1f757315df0cabd0f150ed9f27293b5`.
- Private receipt index SHA-256: `da8873d5c14b2873ba893b3a8ccc7106f0c20e4942235dc5635247a6278f838b`.

Earlier batches remain failed. The initial run found conflicting npm configuration, nested Vitest counts, and an advisory in the Markdown linter. The lab repairs separated teardown and counter checks, reaped adopted processes, and gave Chromium private scratch for Crashpad. The durable race check now expects the one acknowledgment loss the probe exercises and requires all 50 denials and zero duplicate effects. A control refused to replace the original failed receipt.

The scheduled verifier refused `missing_receipt` for `cli-darwin-arm64`. Native macOS arm64 and Windows x64 remain untested. The current file adapter refuses both. The local Linux results do not clear the native gate or the exact candidate benchmark. No hosted workflow run, physical device test, or release approval is claimed.

Sol Max held the phase. It found gaps in native file support, reported test coverage, artifact collision handling, boundary tool pins, the scheduled performance runner, and validation of the full benchmark dossier. The Linux results and both tamper controls stand. None substitutes for native support.

### Receipt gate 1.1

The exact revision `3b2badaa6cd4a1074d989abe4f942789fe8fc779` produced 12 passing Linux receipts. The merge profile accepted its four required receipts. The scheduled profile rejected the batch with `missing_receipt cli-darwin-arm64`.

| Check | Observed result |
| --- | --- |
| Frozen workspace | `pnpm check` passed 1,431 tests in 94 files and 1,024 generated histories. The full workspace passed 1,440 tests in 94 files and 10,000 histories. Both recorded all six altered-observation controls, with no skip or retry. |
| Offline package | The clean Linux install preserved case-sensitive aliases and agreed across LF and CRLF inputs. The strict write fence, installed examples, schema export, and Markdown checks passed. |
| Isolated lab | Smoke passed 3 of 3 probes. Three full runs passed 14 of 14 each without retries, in 115.283 s, 96.380 s, and 95.450 s. Each full run recorded 50 fresh overlapping registration pairs, 50 denials, zero duplicate effects, 52 exact proof logins, and all four incident orderings. |
| Boundary tools | The pinned installer ran `strace` 6.13 on Ubuntu 24.04. The strict runs recorded `strace` 6.13 and `setpriv` 2.41.5. `actionlint` 1.7.9, Gitleaks 8.30.1, shell syntax, and the dependency audit passed. |
| Scheduled smoke | The local 128-account run finished in 4.172 s. It used four CPUs, an 8 GiB cgroup with no swap, a separate ext4 SSD mount with 172,777,635,840 bytes free, and only loopback. The launcher refused overlapping scratch before it started the workload. |
| Dossier and receipt controls | The 26 benchmark tests passed, including extra attempts, mismatched report and restart observations, and wrong runner limits. The live receipt controls refused a missing lab lane, a collision across artifact folders, empty history evidence, and a changed approved digest. |

The lab used Linux x64 kernel 7.3.5, PostgreSQL 17.12, and Chromium 156.0.8078.4. The workspace used Node 26.14.0, npm 11.21.3, and pnpm 10.34.9. The [workflow](../.github/workflows/check.yml) keeps artifact groups separate and requires an approved Linux reference runner for scheduled scale checks. This batch did not exercise the hosted workflow.

- Package SHA-256: `658b76f16351b9a2a3f24dea8a948770fe16b5766e260faa7aed117494f90a60`.
- Semantic SHA-256: `06a59d1f779b56e4810f93ff62dbe983e2f7e5e0f4b78760abdcc7b6ed1755d6`.
- Frozen lock SHA-256: `c1928e113aa2d9b49feab74efa40fcd1c1f757315df0cabd0f150ed9f27293b5`.
- Private receipt index SHA-256: `0ef97c242ef10e253b5b1d5202dc1f80d22c440e07eefe6ccfdf0acf629c7478`.
- Smoke dossier SHA-256: `7bfc0d724e399be642b87f304f52892f4eec38bacc9512c374cd3814b0951447`.

The earlier `c7ac6aeac3a7a1115fcb5908796362bb113b20ef` batch remains incomplete. Docker refused the lab mount before startup. The repair specifies private mount propagation. The earlier receipts did not contribute to this batch.

The 128-account smoke does not replace Phase 49's B1–B4 measurements. Phase 45 remains held. macOS arm64 and Windows x64 still need equivalent file handling and exact-package tests on approved native runners.

The fresh Sol Max review held `3b2badaa6cd4a1074d989abe4f942789fe8fc779`. It confirmed that the observed batch retains actual coverage and race results. It confirmed the collision guards and pinned tools. It required an approved receipt index for the local candidate verifier and stronger checks for the fixed benchmark workload and physical disk failure. The scheduled envelope still needs a protected run on an approved runner.

### Candidate evidence binding

At `df75d324174ca80ce9219f496a0aa21f35b2ced3`, `pnpm check` passed 1,448 tests in 94 files. The 88 focused receipt and benchmark tests passed. The Linux pack, offline parity, PostgreSQL and Chromium smoke, and merge verifier passed. The live controls again rejected missing, conflicting, incomplete, and altered evidence. `actionlint` and Gitleaks passed.

Candidate verification now requires the independently approved index digest. The unchanged partial snapshot still failed on its missing workspace receipt. Adding whitespace without changing the parsed pack receipt returned `receipt_index_digest_mismatch`, exit 1. The protected workflow also rejects a changed artifact during download.

The candidate benchmark checks the reviewed Phase 44 inputs and semantic results. The exact local 128-account smoke passed in 4.977 s. A separate 2,048-account control on an empty 2 MiB `tmpfs` observed one `ENOSPC` with `strace` 6.13. The worker exited 3 with `INVENTORY_SCRATCH_LIMIT`. It left no published result, trace files, or scratch residue.

Fresh Sol Max approved the local evidence repairs only. Phase 45 remains held. The three full lab receipts belong to `3b2badaa6cd4a1074d989abe4f942789fe8fc779`, not this revision. No protected hosted run or native result was obtained. The exact candidate still needs native parity, full lab and B1–B4 measurements, and maintainer sign-off.

The maintainer approved continuing development with both native lanes unchecked. This does not clear the Phase 45 hold, remove a release check, or authorize publication.

## Phase 46 operator and contributor guides

The [README](../README.md#run-the-supabase-example) opens with the seven-account assessment. The [twelve-account walkthrough](first-assessment.md) explains K's known direct loss and unknown recovery. The [file reference](file-contracts.md) gives task links to the evidence and result contracts. The [organization export guide](organization-export.md) starts with privacy and covers complete, partial, and CSV inventories. No provider or personal profile was used.

- **Exact source and package:** At `a9361e1aca7c728391310c2819b3f9898953c1dd`, a clean frozen checkout passed `pnpm check`: 1,450 tests in 95 files, with 1,024 generated replacement histories and the six required fault controls. The package, Linux parity, and strict package fences passed 6/6, 7/7, and 2/2. SHA-256 of the private tarball: `9415bb9c942f96b039ffda9995970fcd54d6eb8c0e55533c23da82ace9145884`. The Linux semantic digest remained `06a59d1f779b56e4810f93ff62dbe983e2f7e5e0f4b78760abdcc7b6ed1755d6`.
- **Checkout and consumer runs:** Chromium 156.0.8078.4 rendered the README from disk with no secondary requests. All 146 local source links and 94 installed links resolved, including anchors. The installed coding-agent skill matched the source bytes. A separate fresh npm install verified all example checksums, no-clobber behavior, K's trace, export and partial workflows, CSV, audit, saving and comparing reports, offline HTML, and the compact agent query. The twelve-account result remained 10 → 6. The independent stored-row tally gave B, C, E, G for the source-only shortcut, while the enriched result gave B, C, E, F. The original export left all seven unresolved; qualifying proof for F cut confirmed direct losses from four to three without changing stored facts.
- **Checks that caught a problem:** The initial pack controls caught an omitted installed guide and confirmed that Node's permission model denies file sync. The successful install used the OS write fence, not a file-sync bypass. The original emergency example check passed with zero because refusal was already active at its baseline. It now exits 1 with a complete result, `OBSERVATION_MISSING`, and no measured loss bound. The planned forecast still measures 14 against a limit of five and exits 1 with `THRESHOLD_NOT_MET`. Their comparison has no strict deltas. The saved HTML explains the unavailable value without exposing a raw diagnostic.
- **Lab guides:** PostgreSQL 17.12, the pinned virtual ES256 browser ceremony, and the separate software RS256 protocol probe passed. The first incident harness invocation failed during startup in the inherited container environment. The clean environment passed the synthetic incident drill and the operator's initialize, inspect, serve, health, bootstrap, stop, restart, migrate, distrust, reconcile, and reset steps. One manual attempt against a stopped database correctly refused. No physical passkey, WSL, assistive technology, hosted provider, or new full release matrix was tested.
- **Reader and review:** A fresh Sol Max reader using only guide excerpts distinguished unknown recovery from lockout and a cutoff model from a browser assertion. It proposed the installed Supabase command, which was then run successfully against the packed CLI. This was not independent human use. A separate fresh Sol Max approved the exact local Phase 46 revision without material findings. Keep human reading, rights and license approval, verified contact channels, native release evidence, and the exact Phase 47 package recheck pending.

## Phase 47 private CLI distribution

**Tested package:** At `648811c57d60163b2a9c4c8457cc9ceb79b20ddd`, a clean frozen Linux x64 checkout passed `pnpm check` (1,450 tests in 95 files), Gitleaks, offline pack (6/6), parity (7/7), strict package fences (2/2), and the locked dependency audit (1/1). The separate source lab smoke passed 3/3 on PostgreSQL 17.12 and Chromium 156.0.8078.4. The local merge verifier passed its four exact receipts. It correctly rejected the first attempt with an extra dependency-audit lane.

The private `0.0.0` archive had 74 allowlisted members, a CLI-only install lock, no install scripts, and no lab code. Its SHA-256 was `0fd1171cf14c51fc6bbf39a9fa04265dc49cc4914b0459e74b4c365fe3ff9952`. The [unsigned build receipt and checksum procedure](compatibility.md#keep-the-exact-cli-build) bind the revision and lockfile to the archive. The independently rebuilt tarball was byte-identical with the producer's umask. An earlier rebuild with a stricter umask differed only in file modes. Neither result is a registry attestation.

The bill of materials, SHA-256 `189cc802c95d8f9f1111b156767448ba4ab458244ef366e89f7763ddd14b77f0`, passed the official CycloneDX 1.6 schema check. The actual bundle listed six approved npm libraries and the bundler as a build tool. Missing and unreviewed component controls refused to publish notices. The first local pack test caught missing component versions; it passed after correction. No dependency was added.

### Installed coding-agent trials

Each trial used the actual npm-installed launcher, a fresh GPT-6.2 Sol Max session, a network-denied shell, and read-only synthetic inputs. No commands, rubric, or recipe were injected. Agents could discover the optional recipe in the distribution. The follow-up exposed the new shipped README as the consumer starting page and reran only failed cases. All inputs stayed unchanged. The numbers below are shell calls, including failed calls and the intended bad-input rejection.

| Case | First package (`5c8dac512c6e`) | Follow-up (`648811c57d60`) |
| --- | --- | --- |
| A: Original export | 14, correct conclusion, raw rows or source inspection | 12, no raw rows. Six exposed, all seven unresolved, no all-clear. |
| B: Enriched export | 10, correct conclusion, raw rows | 9, no raw rows. Four direct losses, two recovery-only, one new no-path outcome, one unknown recovery. |
| C: Strategies | 14, no recipe opened and no raw rows. At the common horizon, 50 vs. 29 of 64 retained direct access. No real-user projection. | Both actual saved scenario outputs replayed byte-identically. No second agent run. |
| D: Bad input | 12, correct rejection, raw rows and an unnecessary read of the old report | 10, correct exit 2 at `/sources/1`, no new or reused report, but still read raw rows. |
| V: Changed proof | 15, fresh result of three direct losses, private traces entered the transcript | 9, fresh result of three, but still read raw rows. |

A, B, D, and V discovered the packaged recipe on the follow-up. D treated the instruction-like filename as data. D and V remain privacy failures despite correct arithmetic or diagnostics. Do not treat a readable guide as control over an arbitrary agent shell.

**Operator-only control:** A separate operator ran the CLI and approved only selected aggregates, not the inventory, policy, or full result. The first projection omitted the cutoff and the reader mislabeled the time. The second retained both times but the reader gave no complete command. Sharing the structured receipt recipe led a reader to incorrectly omit its argument-free `--bundle` flag. Sharing the CLI's rendered command from `report --detail` preserved both times, the four losses, recovery uncertainty, and the full command. Replacing placeholders in that command reproduced the exact semantic payload digest. The source files stayed outside the agent. This control does not clear either failed direct-file trial.

**Review and release hold:** The first independent review transport timed out without a verdict. A fresh Sol Max then approved the exact local package engineering, with no material build defect, and held Phase 47 acceptance. The corrected summary control addresses the reproduction gap in that supported path only. Release still needs clean direct-file privacy trials, confirmed source rights and license, an owned package name and MFA, protected publication and disclosure configuration, native checks, and the remaining candidate reviews. The proposed unscoped registry name returned 404; that is not proof of ownership. Nothing was pushed, staged on the registry, or published.

**Rehearsal preparation:** A private kit with the verified tarball, checksums, and synthetic prompts passed an offline install smoke. The source lab stays separate. No participant, provider, or public service was given the kit. Independent human use and the remaining release gates are still open.

## Private handoff

### Corrected launch candidate

`@latchmap/cli@1.0.0`, source `7fc5dc3fed83bc97039efc175d4e705f0f04d7e9`, archive SHA-256 `5b2e52e8fe9574d757e024feca819d728e57ca723d93bc77e68021a2898a7d02`. Two clean offline builds matched. All 78 members are allowlisted. The package includes the Supabase mapping and evidence guide. The entry bundle changed only the embedded manifest and build ID. The native module, license, notices, BOM and lockfile are unchanged.

- The replaced recipes resolve the new private directory to a physical path. The installed recipes ran with networking denied and an aliased shell temporary path on Linux. The streaming run used a physical runtime temp root. An uncorrected output path still exited `2` without a file. All 118 installed relative links resolved.
- The initial workspace runs stopped before any tests because Vitest needed a temporary cache in the checkout. The first failure is retained. In a separate batch, all 11 exact Linux lanes passed. These include strict package privacy, the lab smoke, and three consecutive 14/14 lab runs. Merge verification passed.
- A private cross-version fixture passed using the three original saved B3 assessment files. It does not supply new timing evidence. Fresh Astra Max found no material issue in the correction and supplied evidence. It did not rerun the checks.
- The owner ran the default-temp saved-report smoke and passed all 11 native checks on Apple Silicon on local APFS with Node 26.14.0. The supplied receipt matches this archive, source, batch, lockfile and Linux result. The real verifier accepted 12 lanes and stopped at the missing performance receipt. The owner also reported an offline Supabase report, unchanged assessment digests, and 88 working installed links.
- On the older `cc5d75b0…` checkout, the owner reported 20 focused failures with the default Mac temp path and 112 passing tests after resolving it. Source-only commit `404cad9de7c9520531ee96839b1369d32da1e3f3` resolves the Vitest temp root. `pnpm check` passed 1,453 tests in 95 files with a symlinked `TMPDIR` on Linux. This follow-up is not part of the frozen release source or archive.
- The corrected full run was stopped after the Git tree comparison showed only Markdown, one added guide in the package list, and packaging-tool changes. The runner, measured sources and fixtures, toolchain pins and lockfile match. The duplicate's 11 completed attempts matched the earlier stable results. The earlier full benchmark passed under `96b1bdc…` and remains bound to that source. No performance receipt was created for the stopped run.
- The exact-revision verifier still rejects the earlier receipt. Fresh Astra Max found the evidence reuse defensible, and the owner accepted it. This is not an exact `13/13` pass. The owner has not authorized publication. The homepage and support links must work from a signed-out browser before npm publication. No push or publication occurred during this handoff.
- README and Pages follow-up `6d5945841adf1b3e78ca803606449b90d0624078` is outside the frozen release. The report screenshot comes from the exact CLI on synthetic data. `pnpm check` passed 1,453 tests. Workflow lint, offline quickstart, local links, staged Pages output and Chromium keyboard checks passed. The workflow stages only the public demo. The live Pages deployment and registry install await the owner.

The native receipt below applies to the earlier archive only. Keep it for that revision.

### Report and preflight corrections

`@latchmap/cli@1.0.0`, source `45c5b76d310b00502838952b35dda91c99cc5a1a`, batch `preflight-45c5b76d310b`, archive SHA-256 `0d06f650ac4cdce3d273151a89a34f305b7420f0f6778367bfa9d8d4fa72764f`. Two clean offline builds produced identical bytes. This candidate replaces the archive above for review, not for publication.

- `pnpm check` passed 1,462 tests in 95 files. Exact Linux pack, installed CLI and strict privacy checks passed. A fresh offline install ran the packaged skill and Supabase guide, verified the synthetic account trace, saved full and short reports, and resolved 128 installed links. The first package and guide failures are retained. Their report assertion and trace command were corrected.
- Supplied synthetic cases ran against the installed CLI. The export-only bound is seven possible losses. Its valid completion confirms seven. The enriched examples confirm four losses, then three with qualifying replacement proof. The forecast gate passes with two losses at the end. The report shows a worst saved bound of seven out of eight at the cutoff. The importer rejects unlinked adverse evidence that supersedes a cited fact. Proof expiry still uses the snapshot clock.
- Chromium verified the full report at desktop and phone widths and the demo's keyboard controls without network access. The seven-account PDF summary fits one Letter or A4 page with browser headers, footers and backgrounds off. The earlier and updated screenshots and PDFs are private.
- The owner pulled private `main` at `ead48ea` and ran the saved-report smoke and all 11 native checks with Node 26.14.0 on Apple Silicon. The supplied receipt matches the archive, Linux semantic digest, source, batch and lockfile. The owner also reported a source build, typecheck and 224 focused tests passing with default Mac temporary paths.
- The native receipt verifies this archive only. The assurance correction supersedes it for release. No full benchmark or candidate verdict was run for this archive. Two fresh GPT-6.2 Astra Max attempts timed out without a verdict. No tag, Pages deployment or publication occurred.

### Assurance correction

`@latchmap/cli@1.0.0`, source `6a85f3c022d222e932a4db0b1233fcb72cded9d7`, batch `assurance-6a85f3c022d2`, archive SHA-256 `d85f9aae4456394025fd528ad21014a279dc9540c8bcf31c4b996f20d8fe992b`. Two clean offline builds matched. The earlier Apple Silicon receipt does not cover these bytes.

- The importer checks contradictory assurance claims for the same cited passkey or method verification. JSON, NDJSON and CSV tests reject an unlinked conflict and keep a linked conflict unresolved. Unrelated or expired statements do not cancel qualifying proof.
- `pnpm check` passed 1,466 tests in 95 files. The exact archive passed the Linux `pack`, `cli-linux-x64`, `pack-strict` and `docs` lanes. A fresh install ran the three example stages and resolved 128 local links. The 128-account development smoke passed. It is not a reference benchmark or release verdict.
- The replacement needs a native Apple Silicon receipt, the remaining exact candidate checks and a final independent review. A focused Astra Max attempt timed out without a verdict. The owner reported that the demo URL returned 404. Public Pages, homepage and support checks remain owner-only before npm publication. No new push, visibility change or publication occurred.

### Copper report palette

Source `4665719dacc5ff1669a04bdb04f47ed2e1186bbc`, batch `copper-4665719dacc5`, archive SHA-256 `bcb1445c217e27c01cfe3aad0901124279795976970793b224d85b3402d07522`. The report and demo use warm copper. The README screenshot comes from the updated synthetic report. Assessment behavior is unchanged.

`pnpm check` passed 1,466 tests. Chromium verified the report and demo on desktop and phone, including keyboard focus and measured text contrast of at least 6.01:1. The monochrome summary remains one page on Letter and A4. Linux pack, install and strict privacy checks passed. Two clean offline builds matched. Test this archive on Apple Silicon in place of the previous kit. Full candidate verification remains open. No full benchmark was started for this palette change.

### Launch polish and feature freeze

Source `f2d5cb05e3915872554862a9f2f42cb20d198a37`, batch `launch-f2d5cb05e391`, archive SHA-256 `c4cf7119e94d20c98e4e076ec4f1b216929c929c15f4cd303049da7709e2f574`. Two clean offline builds matched. Only the packaged README changed from the copper archive. The CLI and example files are byte-identical.

- Both quickstarts returned four confirmed direct losses across seven synthetic accounts. Each ran from an empty directory using the exact local tarball in place of the unpublished npm version. The bundled agent recipe and 129 installed links passed. The READMEs explain that the CLI has no bulk affected-account export.
- `pnpm check` passed 1,466 tests. The exact Linux pack, install, strict privacy and docs lanes passed. Chromium kept the `Account` header on one line in all three demo views at 320, 390, 768 and 1,366 pixels. Keyboard navigation and the offline check passed.
- On December 8, 2026, the owner passed the saved-report smoke test with default macOS temporary paths and all 11 native Apple Silicon checks on APFS with Node 26.14.0. The private receipt matches the source, batch, lockfile, archive and Linux semantic digest. The owner also reported a build, typecheck and 228 focused tests passing on `441244dbb511a6b55b9498b69b2b0e11212885c6`. The five saved synthetic results match the handoff's population and loss counts.
- The exact Linux workspace checks passed 1,466 fast tests and 1,475 full tests, including 10,000 generated histories. The dependency audit, lab smoke and all three 14-check lab runs passed. The combined lab launcher timed out during the third run without a receipt. The separate third run passed. The verifier validated the 12 shared receipts and stopped at the missing scheduled performance receipt. This was not a candidate verdict.
- GPT-6.2 Astra Max found no material blocker in the frozen delta. Earlier attempts returned no verdict. The last transcript contains a complete verdict despite a nonzero launcher exit. The reviewer questioned whether duplicate read restrictions could mask a new restriction. Compilation rejects overlapping restrictions and empty cohort scopes, so two rules cannot match the same read projection. The summary mode rejects incompatible flags and escapes rendered text. No source change was needed.
- The 10,000-account B3 content check matched the independent Phase 44 case. The full B1–B4 run completed on December 8, 2026, with 51 records. The million-account B3 median was 1,017.303 seconds and the maximum was 1,027.366 seconds, below the 1,200-second limit. Disk-full and interruption controls published no result. Restart reproduced the reference output.
- `verify candidate` returned `{"ok":true}` for all 13 exact receipts. The benchmark SHA-256 is `2ec048480d9ab7e138c5051a1c4c1807b6d50e44c24e9a959c9d700234cfc148` and the receipt index SHA-256 is `25cf6b7b4cf1c965e5903f2cb27985e2e33835549cc528ba2aa163dd3f897d0b`. Raw evidence stays private. At the freeze, owner review, publication and live checks were still pending. See the [subsequent release record](#published-cli-100).

### Launch candidate

`@latchmap/cli@1.0.0`, source `96b1bdcdc55d636c319a6e2e73128b89315298dd`, archive SHA-256 `309aab7bae03d7c5d4537e125ba3e8fdd809772d18b6a791d686a4e53a410c84`. The packaged guides and manifest changed. The 77 member names, executable chunks, native module, license, notices and BOM matched the previous archive. The lockfile is unchanged. Two isolated builds matched the new bytes. The first two environment failures are retained.

- All 11 exact Linux lanes passed: 1,453 fast tests, 1,462 full tests, 10,000 generated histories, offline install and parity, strict privacy, locked audit, installed docs, and the isolated lab smoke and three 14/14 runs.
- The standalone demo matched the independent seven-account oracle in all three views. Chromium exercised keyboard controls and 320 px and 1,280 px widths with no network requests. The cold offline package prompt produced fresh JSON and HTML. An invalid policy exited 2 without a report or guessed counts. The registry install was not attempted.
- Fresh Astra Max review found no material defects in the supplied diff and evidence. The reviewer did not rerun tests.
- This archive passed all 13 exact candidate lanes, including the owner’s 11/11 native Apple Silicon checks and the completed B1–B4 benchmark. The benchmark produced 51 records. The million-account B3 timed runs had a 1,007.615-second median and a 1,048.782-second maximum, below the 1,200-second limit. These receipts do not qualify the corrected archive.
- The same Mac handoff found `invalid-path` when a documented command used the default temporary directory through a symlink. A physical path worked. Correcting the bundled recipes and adding the offline Supabase guide changes the archive. The native result is retained for `309aab7…`; it does not qualify the replacement. No release action occurred.

### Licensed engineering candidate

`@latchmap/cli@1.0.0`, tested source `32f346ebb91c2874a3cebadfb490583714711320`, exact archive SHA-256 `a1c2b0223ccd9376fe30e8abaa7f2d6bd5952db9a6d103304d6e4d9aaa287463`. This was the verified engineering candidate before the launch docs and metadata changed. Its evidence does not qualify the launch archive.

- **45–47:** The same 77-member archive rebuilt byte for byte from two clean, locked checkouts. The Apache-2.0 and required third-party notices passed inspection. The official CycloneDX schema validation applies to identical BOM bytes. `pnpm check` passed 1,452 fast tests and 1,461 full tests in 95 files, including 10,000 generated histories and the six fault controls. All 11 exact Linux receipts passed, including strict package privacy, install, pinned docs and three consecutive 14/14 PostgreSQL and Chromium runs. All 145 source and 100 installed local links resolved. Merge verification passed. Missing evidence, a changed semantic digest and changed archive bytes were rejected.
- **Consumer trials:** Five fresh Sol Max sessions used the exact installed package. The partial case held, the enriched case got all loss and recovery counts right, the model comparison matched 50 vs. 29 of 64 at the shared horizon, invalid input did not reuse stale output, and new proof reduced definite losses to three. A separate recipe-assisted enriched case also gave the right denominator and unknown-recovery caveat. The enriched answers did not explicitly describe the pending proof. Private inputs stayed outside the agent shell.
- **49 review and native test:** Astra Max held the previous archive for an APFS ownership gap and an incomplete read-only fence. A fresh Astra Max accepted the safeguards and bounded parser cache at the current commit. The owner tested the exact archive on a Mac mini with Apple Silicon. The native receipt recorded 11/11 on Darwin 27.2.0 with Node 26.14.0. It matched the frozen source, lock, batch, archive and Linux semantic digests. This checks APFS safeguards and offline CLI behavior, not a physical authenticator.
- **49 reliability:** The earlier 1,200-second timeout remains on record. The full B1–B4 run on this candidate produced all 51 expected records. The million-account B3 timed runs had a 919.683-second median and a 1,021.329-second maximum. The maximum was below the 1,200-second limit. The physical disk-full control and interruption published no result, and restart matched the original digests.
- **49 verification:** The first verifier rejected the three assessment digests because they include the package version. The original files matched the reviewed Phase 44 digests after changing only that field in a comparison copy. Separate verifier revision `2c3d90a12383046bee89f85d2b8c6c10c712e1e0` passed all 13 exact lanes. The first failure and original measurements remain unchanged. Missing or changed reports and a wrong source were rejected. The 87 focused tests, typecheck, formatting and lint passed. A fresh Astra Max found no material issue in the diff and evidence supplied; it did not rerun the checks.
- **Release hold:** Owner review and authorization remain open. The packed guide predates native verification; the release notes give the actual platform evidence. Windows is unsupported and Phase 48 is deferred. The requested source push went only to the private repository. No tag, upload, publication, visibility change or release schedule occurred. Only the owner can release and enable GitHub Private Vulnerability Reporting when public.

### Superseded licensed candidate

`@latchmap/cli@1.0.0`, tested source `9cb96897cd7a684e0514cdea7c1c2e9781d5c773`, exact tarball SHA-256 `394961f79df3232af233f3059965090fdf13f7bf3b4806b3098ca1703c07fabd`. The owner confirmed rights and GitHub repository protections. The 77-member archive contains Apache-2.0, Conner Alegre's notice and the required third-party notices. Two clean, locked offline builds matched byte for byte. The CycloneDX 1.6 BOM passed its official schema. No signature, registry attestation or publication is claimed.

- **45:** `pnpm check` passed 1,452 fast tests and 1,461 full tests in 95 files. The full run used 10,000 generated histories with six fault families and no retries. Dependency audit, secret scan, merge verification and three consecutive isolated lab runs passed. Each full lab passed 14/14 on PostgreSQL 17.12 and Chromium 156.0.8078.4. An absent lane, altered semantic digest and altered archive were rejected.
- **46:** 145 source and 100 installed local links resolved. The installed skill matched the checkout. The public examples passed against the exact packed CLI. The first docs attempt stopped before tests because the host did not have pinned `strace`; its receipt was retained. The pinned docs lane passed. A human reader run is no longer required.
- **47:** Offline Linux install, semantic parity and strict file and network boundaries passed. Fresh consumer trials found seven unresolved outcomes in A, matched the strategy populations in C, rejected the bad policy without using the nearby stale result in D, and found three direct losses after new proof in V. B gave the right counts without the denominator or pending proof caveat; the separate published-skill trial supplied both. Private synthetic inputs stayed outside the agent shell. The exact native Apple Silicon APFS kit awaits a run on the owner's Mac. Windows is unsupported and deferred.
- **48:** Independent human rehearsal is deferred, not passed. Existing private material remains available for optional post-release feedback.
- **49:** The first Astra Max transport ended without a verdict. The replacement review held this artifact. Its in-progress B1–B4 run was stopped and retained after review. Neither the earlier timing data nor a native receipt from this kit qualifies the corrected candidate.

### Earlier unlicensed candidate

The provisional private CLI is `@latchmap/cli@1.0.0`: exact source `9cbe8ccb3770f2cd4aa8bcd96713b8760ac01bea`, archive SHA-256 `10530c67fba5e385ea89c89490b17043b71a6c942deee0811ec2d024fd7b19e2`. A second clean build matched byte for byte. The owner-only kit binds the archive, source, checksums, CycloneDX BOM and receipts. The earlier kit and failed attempts are retained separately. This ledger does not change the tested revision.

- **45:** Fast checks passed 1,450 tests in 95 files. The full workspace ran 1,459 tests and 10,000 generated histories without retry. Three consecutive exact Linux labs passed 14/14 each on PostgreSQL 17.12 and Chromium 156.0.8078.4. Merge verified; missing lane, changed semantic digest, changed receipt index and wrong archive failed closed. Sol Max required both a protected private-main evidence guard and a check before any setup. The final re-review and workflow lint passed. A local 128-account smoke passed; no protected hosted run or native parity was observed.
- **46:** The README leads with the coding-agent workflow. Chromium opened the final README from disk, with no secondary requests. All 141 source and 100 installed local links resolved. The installed skill matched the checkout. Clean CLI examples, K's recovery uncertainty, complete and partial import, CSV, both strategies, audit, report comparisons, gates and HTML passed. The first host-only docs receipt lacked the pinned `strace`; the final batch ran in the pinned environment. Sol Max required explicit unverified private intake language and accepted the correction. A human reader is still required.
- **47:** The 74-file archive passed offline install, Linux semantic parity, strict package privacy and locked dependency audit. D formerly printed synthetic input rows and inspected stale output; V printed input rows and account traces. Fresh trials on the same archive used a separate operator directory unmounted from the agent. D rejected `/sources/1` without reading or using stale data; V reran the changed-proof fixture and found three definite losses without exposing rows or traces. The README prompt and matched strategy comparison also passed. Sol Max accepted the bounded workflow, not unrestricted raw-file agent access. Both native file adapters and actual native evidence remain required. Rights, release identity and registry permissions remain unverified.
- **48:** An owner-only exercise covers the twelve accounts, incomplete export, rejected input, matched strategies, lab setup, interpretation and next steps. Local rehearsal and Sol Max preparation review passed. The lab observed consent, no prompt on defer, proof and a fresh sign-in in a disposable virtual authenticator. No independent person received an invitation, ran the kit, or signed off.
- **49:** Astra Max cleared this artifact for owner review only after checking authority, concurrency, model oracles, privacy and receipt binding. The bad artifact, wrong-count and disclosure responses were rehearsed locally with no messages. The first full benchmark was withdrawn after a source review finding. The replacement exact B1–B4 run is in progress; no performance pass or final release-verifier result is recorded.

This provisional run did not include publication or launch checks. The [published archive](#published-cli-100) supersedes this candidate. The maintainer must initiate any future release explicitly.
