# The twelve-account cutoff assessment

Which accounts lose direct sign-in if the policy stops accepting ES256? Compare two policies against the same twelve synthetic accounts.

## Run the example

Use an approved local installation on Linux x64, the only verified CLI platform. Put the installed `latchmap` launcher on `PATH`, using an absolute path to its `node_modules/.bin` directory if needed. Start in a new private working directory outside the source checkout.
The `examples` directory must not exist. Run the assessment only after the copy succeeds.

```sh
latchmap examples --out examples
latchmap assess --example twelve --policy examples/cutoff.json --format terminal
```

LatchMap reads local files. The assessment does not contact a provider or change account access.

## Read the result

Both views use January 31, 2027 at 23:59:59 UTC. The second view applies the proposed ES256 refusal at that instant. No sign-in, recovery, or change to the records occurs between views.

| Access at the snapshot | Current | If ES256 is refused |
| --- | ---: | ---: |
| Verified target passkey | 3 | 3 |
| Other eligible direct method | 7 | 3 |
| Recovery only | 0 | 2 |
| No eligible method | 1 | 2 |
| Not enough evidence | 1 | 2 |

Confirmed direct access falls from **10 to 6**. Four accounts lose confirmed direct access. Five accounts definitely lack direct access after refusal, including one that already lacked it. One more account may lose direct access.

K loses confirmed direct access. The records do not establish whether K can recover. Request dated evidence that an approved recovery route is available for K. An eligible route does not prove that recovery occurred.

L is the possible additional loss. Request L's missing credential, alternative sign-in, and recovery records. The missing records do not prove a lockout.

## Inspect one synthetic account

Keep the trace in the private working directory. Use a new file outside the copied examples:

```sh
latchmap assess --example twelve --policy examples/cutoff.json --explain-account K --rp demo --format json --out k-trace.json
```

In the trace, `current.direct` is `yes`, `retireNow.direct` is `no`, and `retireNow.recovery` is `unknown`. The aggregate report omits account and credential aliases. Neither report authorizes a cutoff.

See [Assessment JSON](file-contracts.md#assessment-json) for campaign rates and their denominators. See [Compare results and check CI thresholds](file-contracts.md#compare-results-and-check-ci-thresholds) for CI.
