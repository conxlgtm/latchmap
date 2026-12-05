# Phase 1 review: three cutoff questions

This is a tabletop review of the [charter](../README.md) and [trust boundaries](boundaries.md). The [input facts](phase-1-inputs.md) describe F1 and a separate provider export. The account labels below are independently reviewed expectations, not inputs or classifier output.

## 1. Planned retirement

**Question:** Which accounts would retain direct sign-in if the RP refused the source? Evaluate both sides at `2027-01-31T23:59:59Z`, under the same r1 policy, account facts, evidence ages, and session state. On the second side only, refuse ES256 (−7) for authentication. The revision scheduled for `2027-02-01T00:00:00Z` identifies the source to refuse. Do not advance time or apply the rest of that revision. RS256 (−257) is the illustrative target.

For example, an otherwise eligible independent proof that expires at midnight is still valid on **both** sides. Losing that proof at midnight is a time effect, not a loss caused by source refusal. This counterexample does not add an account to F1.

T = verified target; O = other direct path (including the accepted source under r1); R = recovery only; N = no eligible method in complete records; U = unknown. Each row is one RP account.

| Account | Current | Planned refusal | Emergency distrust | Reason |
| --- | --- | --- | --- | --- |
| A | T | T | T | The pre-existing target has independent authority. |
| B | T | T | N | The new target has qualifying proof. Only the incident variant makes its sole enrollment authority suspect. |
| C | T | T | T | The new target is proved and independent. Two source credentials still belong to one account. |
| D | O | O | O | An independent direct method survives refusal. |
| E | O | O | O | An independent direct method works; the account has no source. |
| F | O | O | O | The independent method works even though target accessibility is unknown. |
| G | O | R | R | The source was the only direct path. An approved recovery route remains. |
| H | O | R | R | The target is saved but unproved. Only recovery qualifies after refusal. |
| I | O | N | N | The source was the only path. The dormant account stays in the denominator. |
| J | N | N | N | Complete, empty records. The access problem predates refusal. |
| K | O | U | U | Direct loss is certain, but the records do not establish recovery status. |
| L | U | U | U | Credential and method coverage is missing. Direct and recovery status remain unknown. |

| Same 12 accounts | T | O | R | N | U | Confirmed direct |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Before refusal | 3 | 7 | 0 | 1 | 1 | 10 |
| Planned refusal | 3 | 3 | 2 | 2 | 2 | 6 |
| Emergency variant below | 2 | 3 | 2 | 3 | 2 | 5 |

G, H, I, and K lose direct access. Including J, five definitely lack direct access after refusal; L may be a sixth. Three of 12 have a verified target, one pre-existing and two new. Nine accounts have ten known source rows. Two of eight initially eligible source-bearing accounts gained and retained a target. Neither two recovery routes nor ten refused rows mean that many completed recoveries or newly locked-out people.

**Forbidden:** Do not change policy, retire a credential, trigger recovery, or remove dormant or empty accounts. **Unknown when:** Missing method coverage could alter the result. Ask for K's recovery status and L's method coverage. Do not discard the confirmed alternative on F. **Owner:** The identity owner verifies coverage and continuity before deciding whether to proceed.

## 2. Emergency loss of trust

**Question:** At the same pre-cutoff instant, which sign-in paths survive distrust of the source and authority derived solely from it? Use the same facts and clock as the planned pair, plus the incident assumptions in F1. B's replacement was enrolled solely under suspect authority during the incident window. It has no independent path or recovery. Quarantine the replacement in this preview: B changes from T to N. A and C retain independently established authority. No source path revives; five accounts retain confirmed direct access.

**Forbidden:** Do not clear known distrust with an older policy or restored snapshot. Do not authorize enrollment, proof, or sensitive actions from a suspect session. Assessment never executes a production quarantine. **Unknown when:** Without a trusted external history anchor, continuity is unverified: withhold a positive safety verdict even if all other facts are known. Also withhold that verdict if incident timing, enrollment lineage, or independence is unknown and could change the answer. **Owner:** The incident lead verifies the anchor and scope. The identity owner requires fresh independent proof before relying on a suspect replacement.

## 3. Partial provider export

**Question:** What can a provider summary establish without an account population? This example reports **18 ES256 passkeys and 0 RS256 passkeys** in the supplied export. Zero is an observed credential count in that scope. It is not a count of people who lose access. The denominator, overlap, alternatives, recovery, and exclusions are absent. Do not apply the 12-account fixture or publish account counts, rates, or bounds without a known population.

**Forbidden:** Do not query a provider, resolve real identities, or turn absent fields into zero. **Unknown when:** Distinct accounts and per-account method coverage are missing. Leave the account partition and impact unknown, not “18 locked out.” **Owner:** The offline analyst asks the provider for distinct account coverage, accounts with no passkeys, method usability, qualifying proofs, recovery eligibility, and exclusions. The provider keeps identities local.

## Review decision

The charter answers all three questions without granting production authority. Each trust boundary has a misuse, a mitigation, a test owner, and a remaining risk. The Phase 1 evidence is the reviewed reasoning and account arithmetic. Parser, classifier, browser, database, and release behavior remain untested.

## Reproduce the counts

From the repository root, tally the hand-reviewed account rows for all three views. These counts check the expected outcomes; they do not run a classifier.

```sh
awk -F ' *[|] *' '
  $2 ~ /^[A-L]$/ { for (i=3; i<=5; i++) n[i,$i]++ }
  END {
    split("current planned emergency", view, " ")
    for (i=3; i<=5; i++)
      printf "%s: T=%d O=%d R=%d N=%d U=%d direct=%d\n", view[i-2],
        n[i,"T"], n[i,"O"], n[i,"R"], n[i,"N"], n[i,"U"], n[i,"T"]+n[i,"O"]
  }' docs/phase-1-review.md
```

Identify the inputs and the oracle separately. The first command hashes the exact input document bytes. The second hashes 12 sorted `account:current:planned:emergency` lines, each ending in LF. Changing C's source-row count changes the input digest even if all four fields in every oracle line stay the same.

```sh
sha256sum docs/phase-1-inputs.md
awk -F ' *[|] *' '$2 ~ /^[A-L]$/ {print $2 ":" $3 ":" $4 ":" $5}' docs/phase-1-review.md |
  LC_ALL=C sort | sha256sum
```
