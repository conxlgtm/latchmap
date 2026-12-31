# Who loses direct sign-in if we refuse P-256 and Ed25519?

In Orchard, refusing ES256 alone costs **one of eight accounts** direct sign-in. Refusing all four WebAuthn IDs for standalone P-256 and Ed25519 costs **five**. Two of those five have eligible recovery, two would have no eligible method, and one needs a recovery check.

Both runs use the same ten passkeys and the same records from 15 October 2027 at 12:00 UTC. Orchard is fictional. The date in the proposal sets the policy boundary. The report applies the refusal to the snapshot. It cannot predict who will sign in, recover or upgrade by January.

No inventory yet? [Try Doctor](doctor.md) to check which details your service could record. The Orchard rehearsal uses its own synthetic records.

## Run both policies offline

Use Node.js 26.14.0 on Linux x64. Start in the directory of a local npm install that includes this guide. For a built checkout, set `cli="$PWD/packages/cli/dist/main.js"` in place of the first assignment below. Published version 1.0.0 predates Orchard.

Keep the saved bundle and full HTML private. The commands create a new directory, stop on error and print the report path only on success.

```sh
(
  set -eu
  umask 077
  cli="$PWD/node_modules/@latchmap/cli/dist/main.js"
  work=$(mktemp -d)
  cd -P "$work"
  node "$cli" examples --out examples
  node "$cli" assess --inventory examples/orchard.json --policy examples/es256-only.json \
    --reference-time 2027-10-16T12:00:00Z --format terminal
  node "$cli" assess --inventory examples/orchard.json --policy examples/nist-2028.json \
    --reference-time 2027-10-16T12:00:00Z --format terminal
  node "$cli" assess --inventory examples/orchard.json --policy examples/nist-2028.json \
    --reference-time 2027-10-16T12:00:00Z --format json --bundle --out broad.json
  node "$cli" report --input broad.json --format html --out broad.html
  printf '%s\n' "$PWD/broad.html"
)
```

Open the printed file locally. The reference time gives a snapshot age of one day. It does not advance the evidence clock. Both policies offer only ES384 for registration and initially accept all five IDs for sign-in. They declare the same four sources, so the stored source counts stay the same. Look at **Proposed refusals** in the terminal or `cutoff.refused` in the assessment JSON to see what changes.

## Why does the wider cutoff affect four more accounts?

| Synthetic account | Evidence at the snapshot | Refuse ES256 | Refuse all four |
| --- | --- | --- | --- |
| Aster | ES256 only | No method | No method |
| Birch | ESP256 and independent recovery | Direct | Recovery only |
| Cedar | EdDSA, saved ES384 awaiting proof and independent recovery | Direct | Recovery only |
| Dogwood | Ed25519 and incomplete recovery records | Direct | Recovery unknown |
| Elm | ES256 and Ed25519 | Direct | No method |
| Fir | ESP256 and another independent direct method | Direct | Direct |
| Grove | ES256 and verified ES384 | Verified target | Verified target |
| Hazel | No eligible method before either change | No method | No method |

Seven accounts can sign in at the snapshot. Six retain direct access under the control and two under the wider refusal. Neither case has additional possible direct losses. Dogwood definitely loses direct access. Only recovery is uncertain. Check Dogwood's recovery evidence before planning assistance. Verify capacity for Birch and Cedar, and arrange another route for Aster and Elm. Eligibility alone does not show that anyone completed recovery. Elm counts once. Hazel explains why the wider report shows three accounts without an eligible method but only two new cases.

A count of accounts with only affected passkeys also gives five. It includes Fir and misses Cedar. A contact plan based on that number would target the wrong people.

**What changes after Cedar proves the saved key?** The synthetic test records reachability and a qualifying assertion from Cedar's exact ES384 credential, with linked user verification and phishing resistance. The key becomes active. Ten passkeys remain on file, three accounts retain direct access and confirmed losses fall to four. The synthetic event digests link claims. They provide no device observation. A session based on the old passkey cannot prove the new one. See the [refresh example](https://passkeys.dev/docs/advanced/alg-migration/).

## What if the loss limit is five?

The upper bound is five in the wider rehearsal. A check of that limit alone passes even though Dogwood’s recovery is unknown. Reducing the limit to four blocks the same report. Neither limit changes the evidence. See [how to read a passing check](file-contracts.md#why-can-a-check-pass-with-insufficient-evidence) for a runnable example with a different roster.

## Will the two recovery routes still qualify in January?

The October report cannot tell you. Orchard requires recovery evidence less than 30 days old and sign-in evidence less than 90 days old. Both recovery checks date from 13 October. In a separate synthetic check at 23:59:59.999 UTC on 31 December, with no new evidence, the same five accounts lose direct sign-in but neither recovery check still qualifies. Refresh those checks before relying on them.

Moving only the proposed date leaves the October results unchanged. The terminal shows `baseline` in both revision fields because the planned comparison applies the next revision's refusals to the current evidence. It does not move the snapshot to `preview`.

## Adapt the rehearsal to your service

1. Start with an [authorized local export](organization-export.md). Keep real records and private explanations outside shared tools. Match the relying party, roster, account profiles, assurance rules and evidence time. Record omitted accounts and unknown coverage. Provider totals alone cannot show account losses.
2. Reproduce the sign-in policy actually in force at the snapshot. Check each stored ID, key type and curve against evidence. Investigate missing, contradictory or unreadable keys. Document excluded populations and unsupported constructions.
3. Verify which alternatives work for each account, including device and verifier support, recent qualifying sign-ins and independent recovery. Orchard assumes ES384 works in its test environment. Do not copy that assumption. A registry entry, key length or server library alone cannot establish end-to-end support, including for ML-DSA.
4. Put the proposed refusal in the [immediate next revision](policy.md#choose-a-hypothetical-cutoff). Change only its sign-in list. Use a snapshot before the boundary. Adding another sign-in algorithm at the same time changes the question. Recheck evidence near rollout because proof can expire.
5. Review the confirmed losses, possible losses and gaps with the identity and recovery owners. The rehearsal neither authorizes a cutoff nor retires credentials. Deprecation alone gives no reason to declare an incident or distrust earlier enrollment.

## Basis for the January 2028 example

Reviewed against the **30 December 2026** [NIST transition guidance](https://csrc.nist.gov/projects/crypto-transitions). Its dates supersede the earlier SP 800-131A and IR 8547 schedules. The [U.S. government statement](https://www.nist.gov/news-events/news/2026/12/usg-follow-joint-statement-post-quantum-cryptography) recommends priorities for the private sector. Determine applicability with your policy owner. Midnight UTC on 1 January 2028 is Orchard's choice. No browser shutdown, compromise, compliance decision or NIST endorsement follows from this example.

The [signature timelines](https://csrc.nist.gov/projects/crypto-transitions/timelines) deprecate standalone signing on P-256 and Ed25519 through 31 December 2027 and disallow it from 1 January 2028. Deprecation calls for a risk decision. Legacy verification concerns signatures made while the algorithm, parameters and keys were permitted. Each WebAuthn assertion signs a fresh challenge. Enrolling a key earlier cannot grandfather new signatures.

| WebAuthn ID | Name | Key type / curve | Refuse in |
| --- | --- | --- | --- |
| -7 | ES256 | EC2 (2) / P-256 (1) | Both |
| -9 | ESP256 | EC2 (2) / P-256 (1) | Wider only |
| -8 | EdDSA | OKP (1) / Ed25519 (6) | Wider only |
| -19 | Ed25519 | OKP (1) / Ed25519 (6) | Wider only |
| -35 | ES384 | EC2 (2) / P-384 (2) | Neither |

[WebAuthn Level 3 §5.8.5](https://www.w3.org/TR/2026/REC-webauthn-3-20260825/#typedefdef-cosealgorithmidentifier) narrows the generic COSE identifiers. Keep equivalent IDs distinct when checking implementations. The [registration guidance](https://www.w3.org/TR/2026/REC-webauthn-3-20260825/#dom-publickeycredentialcreationoptions-pubkeycredparams) favors the older IDs for interoperability. Deprecation of an identifier in the [IANA COSE registry](https://www.iana.org/assignments/cose/cose.xhtml) differs from NIST's status for signing with a curve.

P-384 is an interim example. The schedule for standalone P-384 and qualifying RSA PKCS#1 v1.5 or PSS signatures with moduli of at least 2048 bits permits signing through 2028, deprecates it in 2029 and disallows it from 2033. RS256 alone supplies no modulus size. NIST allows a disallowed component in a dual signature under conditions that include another component approved for signing. Two independently usable passkeys do not form a dual signature. This example excludes dual and composite constructions.

## Refresh the mapping

The CLI never downloads guidance. For a manual review, save the original [catalog](https://csrc.nist.gov/csrc/media/Projects/crypto-transitions/data/crypto-status.json) and [published schema](https://csrc.nist.gov/csrc/media/Projects/crypto-transitions/data/crypto-status.schema.json) with their URLs and retrieval time. The files checked on 31 December 2026 UTC had these SHA-256 digests.

| File | SHA-256 |
| --- | --- |
| Catalog | `fbe5b0f99e0afc65e5965b9a430cb20ff9899881eabc8b1f479bfec95f0b23a5` |
| Schema | `016a4ed5b336eb2bce2febb1f8939028e2f96d5540a4b04ecb435375543fd8dd` |

1. Validate the catalog against the published schema directly. The relative schema link returned 404 during review. The schema identifier ends in `0.2`, but its `schema_version` constraint and the catalog both say `0.3.0`. The published dataset version was `0.1.0` with build mode `published`. A matching digest identifies bytes without authenticating their origin.
2. In `records`, select `digital-signature` by function, then `ecdsa` or `eddsa` by ID. Read the status rows for `sign` with curves `P-256` or `edwards25519` respectively. Check conditions and the separate `verify` rows. Calendar bounds are inclusive. A missing bound is open.
3. Cross-check WebAuthn and IANA again. Catalog COSE values are strings. The EdDSA entry omits `-8` and the ES256 entry lacks a curve tag. A join on ID alone would miss coverage.
4. Compare dates, conditions, exceptions and unmapped rows. Keep this dated case intact if guidance changes or a mapping is unclear. Review any new scenario and its independent expected outcomes before shipping it.
