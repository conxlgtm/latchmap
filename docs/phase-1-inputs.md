# Phase 1 input facts

These are the inputs to the tabletop review, not a CLI input schema or an answer key. The Paper Mill inventory and the provider summary are separate synthetic datasets. Do not join them.

## Paper Mill: F1

One RP, one snapshot, no seed. Observe the accounts at `2027-01-31T23:59:59Z`. At this instant the current policy accepts ES256 (source, −7) and RS256 (target, −257) for authentication. The scheduled revision refuses the source from `2027-02-01T00:00:00Z`. Use the schedule to select the refusal, not to advance the observation clock.

Each known source row is a trusted, usable credential under the current policy. A proved target is both saved and tested. “New” means the target was absent at campaign start. No source row has been individually retired. An independent direct method meets the policy's assurance requirement. “Yes” under recovery means an eligible route, not completed recovery. Credential lists are complete for A through K; explicit unknowns still apply. L lacks both its credential list and method coverage.

| Account | Source rows | Target in the snapshot | Independent direct method | Recovery route | Activity |
| --- | ---: | --- | --- | --- | --- |
| A | 1 | Pre-existing, proved | No | No | Unknown |
| B | 1 | New, proved | No | No | Unknown |
| C | 2 | New, proved | No | No | Unknown |
| D | 1 | None | Yes | No | Unknown |
| E | 0 | None | Yes | No | Unknown |
| F | 1 | Accessibility unknown; never qualified in this context | Yes | No | Unknown |
| G | 1 | None | No | Yes | Unknown |
| H | 1 | Saved, pending first proof | No | Yes | Unknown |
| I | 1 | None | No | No | Dormant |
| J | 0 | None; complete empty account | No | No | Unknown |
| K | 1 | None | No | Unknown | Unknown |
| L | Unknown | Credential list missing | Unknown | Unknown | Unknown |

For the separate incident comparison, stipulate a trusted history anchor and an incident window covering B's enrollment. B's new target depends solely on the suspect source authority. A and C have independently established target authority. The incident distrusts the source and its dependent authority; it does not alter the snapshot, the clock, or the other accounts' recorded methods. The anchor is a fixture assumption, not evidence about a real incident.

## Provider summary: P1

The export reports 18 ES256 passkeys and 0 RS256 passkeys in its own scope. It supplies no account list, distinct-account total, overlap, alternative methods, recovery eligibility, or exclusions. It contains no Paper Mill account IDs.
