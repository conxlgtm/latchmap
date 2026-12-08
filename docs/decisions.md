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
| Project owner (Conner Alegre) | Personally review the exact candidate and decide whether to release it. Technical review, passing tests, and design approval do not authorize publication. |

## Project decisions

| Item | Status | Release implications |
| --- | --- | --- |
| Source license | Conner Alegre confirmed the rights to license the source. LatchMap uses Apache-2.0. | Include the license and retain third-party notices. The license decision does not authorize publication. |
| CLI package name | `@latchmap/cli` on npm. | The executable is `latchmap`. |
| Distribution | The source can be public. Only the CLI may ship on npm. Other workspace packages are not published separately. | The owner handles release. This decision does not authorize pushes, tags, visibility changes, uploads, or registry actions. |
| Private data and evidence | Real inventories, raw release evidence, and unpublished candidate archives stay private and outside the checkout. | Public records may include sanitized results. Scheduled evidence transfers require protected `main` in a private repository. |
| Security reporting | Use GitHub Private Vulnerability Reporting once the repository is public and the owner enables it. | See the [security policy](../SECURITY.md). No synthetic report or acknowledgment is required. |
| Native CLI support | Linux x64 and Apple Silicon macOS on local APFS with ownership enabled. Native Windows is unsupported. | The exact archive must pass the native Apple Silicon check. A pass on older bytes does not qualify a new archive. |
| Release review | A fresh GPT-6.2 Astra Max technical review and the owner's personal review are required on the exact candidate. | A previous review does not approve new bytes. The owner alone releases. |
| Full benchmark | Run the expensive scale checks after the candidate is stable. | See [when to rerun](compatibility.md#scale-and-interruption-checks). Package and native checks still apply to the exact archive. |
| Independent user rehearsal | Deferred to recommended post-release user feedback. | This is neither a passed check nor a release requirement. |
| Typography | Newsreader Medium for headings, Public Sans for body text, IBM Plex Mono for terminal text and tabular digits. | No fonts are bundled. If bundled later, use local assets and retain the upstream notices: [Newsreader](https://github.com/google/fonts/blob/main/ofl/newsreader/OFL.txt), [Public Sans](https://github.com/google/fonts/blob/main/ofl/publicsans/OFL.txt), [IBM Plex Mono](https://github.com/google/fonts/blob/main/ofl/ibmplexmono/OFL.txt). |
| Design baseline | LM-D1 passed technical review. The owner removed the formal reader check. | [Review record and spacing feedback](design.md#report-screenshots). Re-review affected surfaces when the design changes. |
