# The twelve-account cutoff assessment

## Run the example

Use the versions of Node.js and pnpm pinned in the [development instructions](../README.md#development). From the source checkout, install the locked dependencies and build:

```sh
pnpm install --frozen-lockfile
pnpm build
```

Run the assessment on the bundled synthetic accounts:

```sh
pnpm --silent latchmap assess --example twelve --policy examples/cutoff.json --format terminal
pnpm --silent latchmap assess --example twelve --policy examples/cutoff.json --format json
```

The two formats report the same counts. JSON is one document followed by a newline. The CLI reads local files and does not contact an identity provider or change any account.

For CI, `pnpm test:compat:offline` exercises the packed CLI from a fresh offline installation.

## Read the result

The snapshot is January 31, 2027 at 23:59:59 UTC. The proposed cutoff is February 1, 2027 at 00:00:00 UTC. The comparison rejects algorithm `-7` at the same snapshot instant. It does not predict changes between the snapshot and cutoff.

| Access at the snapshot | Current | If the source is refused |
| --- | ---: | ---: |
| Verified target passkey (T) | 3 | 3 |
| Other eligible direct method (O) | 7 | 3 |
| Recovery only (R) | 0 | 2 |
| No eligible method (N) | 1 | 2 |
| Missing evidence (U) | 1 | 2 |
| Included accounts | 12 | 12 |

- Confirmed direct access falls from 10 to 6. Four accounts lose it, one more may lose it, and one already lacked it. After refusal, five definitely lack direct access and a sixth may lack it.
- Target coverage is 3/12: one account already had a qualifying target, and two gained one. The observed campaign rate is 2/8 among known source accounts without a qualifying target at baseline. Nine accounts have known source credentials across ten rows. The missing credential list for L limits what the rate can establish.
- The recorded assertions and method verifications used for the evidence age are 11 hours, 59 minutes, and 59 seconds old at the snapshot. Evidence age is not a readiness measure.

The campaign rate applies only to the example's ES256 source and RS256 target. A policy that changes those roles can still show cutoff impact, but it cannot use this campaign baseline.

For the two recovery-only accounts, check the approved recovery routes before any cutoff decision. Eligibility does not mean recovery occurred. For K, request evidence of approved recovery. K's loss of direct access is already known. For L, request the missing credential list and alternative sign-in and recovery records. Do not count L as locked out. For the two accounts with no eligible method after refusal, arrange an eligible method and verify it. A saved replacement without qualifying proof does not count as direct access.

## Inspect one synthetic account

Use a private destination. This command writes the trace only to the named file. Choose a new filename if the file already exists.

```sh
private_dir=$(mktemp -d)
pnpm --silent latchmap assess --example twelve --policy examples/cutoff.json \
  --explain-account K --rp demo --format json --out "$private_dir/k.json"
```

The trace shows why K loses direct access and why recovery remains unknown. The aggregate report omits account and credential aliases. Neither report authorizes a cutoff or evaluates a release gate.
