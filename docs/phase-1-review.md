# Phase 1 review: three cutoff questions

This is a tabletop review of the [charter](../README.md) and [trust boundaries](boundaries.md). The planned and emergency cases use the synthetic F1 accounts. The provider case uses a separate illustrative export with no known account population. None of the answers comes from a running classifier.

## 1. Planned retirement

**Question:** At the cutoff, who can still sign in if the RP stops accepting the source? Hold account facts fixed. Compare the current policy (r1) and refusal policy (r2), not the start and end of a campaign. The records are dated `2027-01-31T23:59:59Z`; r2 takes effect at `2027-02-01T00:00:00Z`. ES256 (−7) and RS256 (−257) illustrate source and target; neither is a security recommendation.

T = verified target; O = other direct path (including the accepted source under r1); R = recovery only; N = no eligible method in complete records; U = unknown. Each row is one RP account.

| Account | r1 | r2 | Reason |
| --- | --- | --- | --- |
| A | T | T | The verified target predates the campaign. |
| B | T | T | The new target has qualifying proof. Routine policy accepts its authority. |
| C | T | T | The new target is proved. Two source credentials still belong to one account. |
| D | O | O | An independent direct method survives refusal. |
| E | O | O | An independent direct method works; the account has no source. |
| F | O | O | The independent method works even though target accessibility is unknown. |
| G | O | R | The source was the only direct path. An approved recovery route remains. |
| H | O | R | The target is saved but unproved. Only recovery qualifies after refusal. |
| I | O | N | The source was the only path. The dormant account stays in the denominator. |
| J | N | N | Complete, empty records. The access problem predates refusal. |
| K | O | U | Direct loss is certain, but the records do not establish recovery status. |
| L | U | U | Credential and method coverage is missing. Direct and recovery status remain unknown. |

| Same 12 accounts | T | O | R | N | U | Confirmed direct |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before refusal | 3 | 7 | 0 | 1 | 1 | 10 |
| Planned refusal | 3 | 3 | 2 | 2 | 2 | 6 |
| Emergency variant below | 2 | 3 | 2 | 3 | 2 | 5 |

G, H, I, and K lose direct access. Including J, five definitely lack direct access after refusal; L may be a sixth. Three of 12 have a verified target, one pre-existing and two new. Nine accounts have ten known source rows. Two of eight initially eligible source-bearing accounts gained and retained a target. Neither two recovery routes nor ten refused rows mean that many completed recoveries or newly locked-out people.

**Forbidden:** Do not change policy, retire a credential, trigger recovery, or remove dormant or empty accounts. **Unknown when:** Missing method coverage could alter the result. Ask for K's recovery status and L's method coverage. Do not discard the confirmed alternative on F. **Owner:** The identity owner verifies coverage and continuity before deciding whether to proceed.

## 2. Emergency loss of trust

**Question:** At the same boundary, which sign-in paths survive distrust of both the source and authority derived solely from it? Start from the same pre-incident facts. In this variant B's replacement was enrolled solely under suspect authority during the incident window. It has no independent path or recovery. Quarantine the replacement: B changes from T to N. A and C have independently established authority. No source path revives; five accounts retain confirmed direct access.

**Forbidden:** Do not clear known distrust with an older policy or restored snapshot. Do not authorize enrollment, proof, or sensitive actions from a suspect session. Assessment never executes a production quarantine. **Unknown when:** Without a trusted external history anchor, continuity is unverified: withhold a positive safety verdict even if all other facts are known. Also withhold that verdict if incident timing, enrollment lineage, or independence is unknown and could change the answer. **Owner:** The incident lead verifies the anchor and scope. The identity owner requires fresh independent proof before relying on a suspect replacement.

## 3. Partial provider export

**Question:** What can a provider summary establish without an account population? This example reports **18 ES256 passkeys and 0 RS256 passkeys** in the supplied export. Zero is an observed credential count in that scope. It is not a count of people who lose access. The denominator, overlap, alternatives, recovery, and exclusions are absent. Do not apply the 12-account fixture or publish account counts, rates, or bounds without a known population.

**Forbidden:** Do not query a provider, resolve real identities, or turn absent fields into zero. **Unknown when:** Distinct accounts and per-account method coverage are missing. Leave the account partition and impact unknown, not “18 locked out.” **Owner:** The offline analyst asks the provider for distinct account coverage, accounts with no passkeys, method usability, qualifying proofs, recovery eligibility, and exclusions. The provider keeps identities local.

## Review decision

The charter answers all three questions without granting production authority. Each trust boundary has a misuse, a mitigation, a test owner, and a remaining risk. The Phase 1 evidence is the reviewed reasoning and account arithmetic. Parser, classifier, browser, database, and release behavior remain untested.

To recount the planned transitions from the reviewed account rows, run this from the repository root. Each output row gives the number of accounts, the current bucket, and the refusal bucket.

```sh
awk -F ' *[|] *' '$2 ~ /^[A-L]$/ {print $3, $4}' docs/phase-1-review.md |
  LC_ALL=C sort | uniq -c
```
