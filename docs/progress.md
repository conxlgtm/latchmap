# Phase evidence

An empty row means no claim. Record a phase only after its gate passes. Keep the tested commit separate from the later edit that records it. Link a short receipt with the fixture and toolchain, commands or review method, expected and observed results, limitations, and next phase.

| Phase | Status | Owner and reviewer | Tested commit | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Tabletop reviewed; human reading gate open | Implementing assistant; LetterReader and StateReviewer (AI) | `05ecbd2e27b90b37f6cb610b99887fcb049d374c` (initial tabletop) | [Three walkthroughs](phase-1-review.md) · [CR-1](design.md#human-reading-check) |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
| 9 | | | | |
| 10 | | | | |
| 11 | | | | |
| 12 | | | | |
| 13 | | | | |
| 14 | | | | |
| 15 | | | | |
| 16 | | | | |
| 17 | | | | |
| 18 | | | | |
| 19 | | | | |
| 20 | | | | |
| 21 | | | | |
| 22 | | | | |
| 23 | | | | |
| 24 | | | | |
| 25 | | | | |
| 26 | | | | |
| 27 | | | | |
| 28 | | | | |
| 29 | | | | |
| 30 | | | | |
| 31 | | | | |
| 32 | | | | |
| 33 | | | | |
| 34 | | | | |
| 35 | | | | |
| 36 | | | | |
| 37 | | | | |
| 38 | | | | |
| 39 | | | | |
| 40 | | | | |
| 41 | | | | |
| 42 | | | | |
| 43 | | | | |
| 44 | | | | |
| 45 | | | | |
| 46 | | | | |
| 47 | | | | |
| 48 | | | | |
| 49 | | | | |
| 50 | | | | |
| 51 | | | | |
| 52 | | | | |

## Initial tabletop receipt

- **Review:** LetterReader approved the charter and all three walkthroughs. StateReviewer approved the seven trust boundaries, decision owners, and development rules. Neither review tested running software. The tested commit above preserves the blank ledger.
- **Expected outcomes, not inputs:** `59646c4f253cd1aaf7b7c17156775c3d2319f250d7161d14d8ab44fd3e31c1b3` identifies the original 12 sorted `account:r1:r2` lines with LF endings. It did not cover source rows, enrollment authority, or provider facts.
- **Results:** All 12 planned pairs matched F1. The original recount covered 10 direct before refusal and 6 after planned refusal. The separate incident walkthrough gave 5 direct; the original command did not compute that result. The provider counts did not establish account impact.
- **Checks:** Node.js 22.23.5, markdownlint-cli2 0.24.2, Python 3.14.10. The [Markdown lint command](../AGENTS.md) reported zero issues in seven files. Eleven local document links resolved on the tested revision. All nine committed files matched the bytes checked for UTF-8, LF, final newline, and trailing whitespace.
- **Limits:** No CLI, browser implementation, database, security, or release gate passed.

## Review corrections

- **Inputs:** [F1 and the separate provider summary](phase-1-inputs.md), no seed. SHA-256 of the exact file bytes: `b88db3c53a37aed6e595626eb8385b78223c8ac66edf701f52ff12dee60252eb`.
- **Expected outcomes:** The current, planned, and emergency account labels have their own SHA-256: `d5cb1951858ca4a7c4078b7d2072ea6fe0371166aa2bd32a0b27250e4d4b7510`. [Recount all three views and compute both digests](phase-1-review.md#reproduce-the-counts).
- **Human evidence:** [CR-1 packet and gate](design.md#human-reading-check). A frozen export is not a reader's response. Phase 2 is on hold.
