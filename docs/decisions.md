# Terms and decision owners

## Glossary

| Term | Meaning in LatchMap |
| --- | --- |
| Relying party (RP) | The service that registers and verifies a credential. Account and credential evidence is scoped to that RP. |
| Account, credential, attempt | An account may hold several credentials and make several attempts. Count each unit separately. Unknown population is not zero. |
| Source and target | The source is the algorithm under review. A target names a destination to measure, even during an enrollment freeze. Listing or preferring it grants neither registration nor authentication permission. |
| Cutoff and refusal | The first UTC instant at which a revision no longer permits the source for the stated operation. Refusal does not delete or retire a stored credential. |
| Verified replacement | A replacement committed for the account and later proved by a qualifying assertion from that exact credential. A saved credential pending proof earns no direct-access credit. |
| Direct access | At least one currently accepted, accessible method meets the required assurance. A target qualifies first; another proven path still counts if target evidence is missing. |
| Recovery | A separately approved process when direct sign-in fails. It must meet the required assurance and remain independent of the affected authority. Availability, an attempt, and completion are different facts. |
| No eligible method vs. unknown | “No” needs complete, negative evidence within scope. “Unknown” means missing or conflicting evidence could change the answer. An unknown direct path plus known recovery is still unknown overall. |
| Routine retirement | An explicit decision to retire one stored credential. Unlike policy refusal or emergency distrust, it requires a verified replacement and the configured continuity checks. |
| Emergency distrust | An incident disqualifies affected authority from its effective boundary. Include suspect sessions and dependent replacements. A later policy cannot erase known distrust. |
| Evidence scope | Record what was observed, where, when, for which operation, and under whose authority. A forecast, imported claim, virtual test, and physical observation are not interchangeable. |

## Independent decisions

| Owner | Decision the tool cannot make |
| --- | --- |
| Account holder | Opt in to creating a replacement before the lab opens the device prompt, or choose “Do this later” without changing either credential. Sign-in and organizational policy cannot supply this consent. Retiring the selected old passkey requires a separate choice after proof and continuity checks. |
| Organization's identity owner | Choose RP scope, assurance, sources, targets, cutoff, independent paths, and retirement criteria. Authorize policy changes separately from assessment. |
| Incident lead and recovery owner | Set the incident window and trusted history anchor. Decide what to quarantine. Require fresh independent proof, or recovery with sufficient assurance outside the affected trust domain. An email on file is not approval. |
| Data owner and privacy reviewer | Authorize collection, retention, scratch disposal, recipients, and disclosure across releases. Keep identifying records inside the organization's boundary. |
| Security reviewer | Accept or reject a finding's retest, residual risk, or time-limited waiver. A waiver is not evidence that the issue was fixed. |
| Project maintainer and release reviewer | Approve contributor rights, name, license, package contents, and public release. No report, passing test, or design approval substitutes for these decisions. |

## Project decisions

| Item | Status | Owner and decision needed |
| --- | --- | --- |
| Source license | Apache-2.0 is the intended release license. The private package is still `UNLICENSED`. | The maintainer confirms contributor rights and notices before adopting the license. License choice is not permission to publish. |
| CLI package name | Candidate: `latchmap` on npm. Not reserved or approved. | Release maintainer must check registry ownership, confusingly similar names, trademarks, repository rights, and publish access. If occupied, record a new or scoped name before publishing. |
| Distribution | Keep the source, package and rehearsal artifacts private. The maintainer will publish manually when ready. | One public CLI is planned. The reference RP and harness remain source-only. No push, public tag, visibility change or registry action is authorized for this handoff. |
| Typography | Newsreader Medium for headings, Public Sans for body text, IBM Plex Mono for terminal text and tabular digits. | All three use SIL OFL 1.1. No font files ship in Phase 1. If bundled later, use local assets and retain the upstream notices: [Newsreader](https://github.com/google/fonts/blob/main/ofl/newsreader/OFL.txt), [Public Sans](https://github.com/google/fonts/blob/main/ofl/publicsans/OFL.txt), [IBM Plex Mono](https://github.com/google/fonts/blob/main/ofl/ibmplexmono/OFL.txt). |
| Design baseline | LM-D1 passed technical review. The owner removed the formal reader check. | [Review record and spacing feedback](design.md#report-screenshots). Re-review affected surfaces when the design changes. |
