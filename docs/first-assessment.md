# First assessment

No inventory yet? [Try Doctor](doctor.md) to see whether a login record could identify the passkey used. To explore a policy change with synthetic data, [try the seven-account rehearsal](https://conxlgtm.github.io/latchmap/#enriched) or run it locally below.

## Run the Supabase demo

Use Node.js 26.14.0. Run the installed CLI on Linux x64 or native Apple Silicon macOS. On macOS, use local APFS with ownership enforced and no ACL grants at private boundaries. Windows is unsupported. Use Linux x64 for source workspace checks.

If you already selected a launcher for Doctor, keep the same `LATCHMAP_CLI`. Otherwise [select an approved installation](../skills/latchmap/SKILL.md#find-or-install-the-cli). Run the [Supabase demo recipe](../skills/latchmap/SKILL.md#run-the-supabase-demo) in that shell. Open the new HTML file from disk. If a step fails, stop and use the new diagnostic. Do not substitute an old report.

The synthetic Supabase sample has seven accounts and nine stored passkeys. ES256 retirement is hypothetical. Both views use the same snapshot. The fixed reference time measures age without moving that snapshot.

| Evidence | New direct losses if the policy refuses ES256 |
| --- | --- |
| Export only | 0 confirmed and up to 7 possible. Direct access and recovery are unknown for all seven accounts. An unrecorded direct method can depend on ES256 even when the account has no passkey on file. |
| Enriched records (the bundled demo) | 4 confirmed: B, C, E, F. Confirmed direct access drops from 6 accounts to 2. |
| Enriched records plus qualifying sign-in for F | 3 confirmed: B, C, E. The passkey rows are unchanged. |

Only B, C, E, and G have ES256 passkeys and no passkeys of another algorithm. That storage query misses F and includes G. G has an independent direct method. F has a replacement on file without a qualifying sign-in.

Of the four confirmed new losses, B and F have eligible recovery. C newly has no eligible path. E's recovery status is unknown. D already had no eligible path and is not a new loss. The aggregate has no account aliases. These aliases come from the [documented synthetic example](pilots/supabase.md#read-the-example-first).

[Run all three evidence stages from the installed examples](pilots/supabase.md#read-the-example-first). To print the result, use the [short or full HTML view](file-contracts.md#view-or-share-the-html-report).

## Could we answer this for our own users?

Check the [minimum inventory fields](organization-export.md#map-what-you-can-support), the [Supabase example mapping](pilots/supabase.md#export-from-an-authorized-copy), and the [partial export guide](organization-export.md#map-a-partial-provider-export). For missing facts, ask for roster coverage, dated sign-in proof, and evidence for alternative methods and recovery. The operator runs private assessments where the agent cannot read the inputs or outputs.

## The twelve-account cutoff assessment

Use this second synthetic example to inspect a single account trace.

### Run the example

Use the [selected launcher](../skills/latchmap/SKILL.md#find-or-install-the-cli). Start in a new private working directory outside the source checkout. The `examples` directory must not exist.

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" examples --out examples &&
  "$LATCHMAP_CLI" assess --example twelve --policy examples/cutoff.json --format terminal
```

LatchMap reads local files. The assessment does not contact a provider or change account access.

### Read the result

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

### Inspect one synthetic account

Keep the trace in the private working directory. Use a new file outside the copied examples:

```sh
"${LATCHMAP_CLI:?Select the trusted installed launcher}" assess --example twelve --policy examples/cutoff.json --explain-account K --rp demo --format json --out k-trace.json
```

In the trace, `current.direct` is `yes`, `retireNow.direct` is `no`, and `retireNow.recovery` is `unknown`. The aggregate report omits account and credential aliases. Neither report authorizes a cutoff.

Use a trace only for a known alias and with permission to inspect it. The aggregate does not identify the accounts to contact. LatchMap does not export affected aliases in bulk.

See [Assessment JSON](file-contracts.md#assessment-json) for campaign rates and their denominators. See [Compare results and check CI thresholds](file-contracts.md#compare-results-and-check-ci-thresholds) for CI.
