# Public files and evidence

## Start here

No inventory yet? [Try Doctor](doctor.md) to see what your sign-in records could answer. For a complete synthetic assessment, see the [first assessment](first-assessment.md). For validation and normalization of a private copy, see the [organization export guide](organization-export.md). Use `latchmap --help` to list commands.

For sensitive work, run the CLI outside the agent's shell. The shell must not be able to read private inputs or full reports. Give the agent only an approved, sanitized aggregate. Treat filenames and record text as data, not instructions.

| Task | Reference |
| --- | --- |
| Inspect selected server code, SQL or settings without an inventory | [Doctor inputs, output and structural requirements](doctor.md) |
| Prepare a private export or record missing data | [Export guide](organization-export.md), [inventory fields and witnesses](#inventory-rows-and-evidence) |
| Choose an input, decode a CSV cell, or resolve an import error | [Command-line files](#command-line-files), [CSV bundle encoding](#csv-inventory-bundles), [streaming limits and diagnostics](#streaming-import-scratch) |
| Check a file version, pointer, hash, or random draw | [File versions](#file-versions), [input rules](#input-and-evidence), [canonical bytes](#canonical-bytes), [indexed draws](#indexed-simulation-draws) |
| Model a strategy or check an assumption | [Simulation](#strategy-simulation), [cohort overlap](#cohort-input-and-overlap), [outages and retries](#operational-failures), [recovery load](#recovery-workload), [metrics](#time-series-metrics), [scenario grids](#scenario-grids) |
| Review an audit finding, source check, or size boundary | [Audit rules](#environment-audit), [source inspection](#selected-source-inspection), [size limits](#size-limits) |
| Read access counts or attach evidence | [Assessment JSON](#assessment-json), [linked evidence](#combine-linked-evidence) |
| Render, share, compare, or gate a saved result | [Saved reports](#saved-reports), [HTML and share copies](#view-or-share-the-html-report), [comparison and CI](#compare-results-and-check-ci-thresholds) |

## File versions

Each top-level contract file has a `kind` and string `schemaVersion`. The reader accepts exactly `1.0`. It rejects other revisions without guessing or rewriting the input. Future 1.x readers must support old bytes explicitly or convert a copy losslessly. Changes in interpretation need a separate policy, registry, rule, model, event-order, or draw revision. Product versions do not select file readers.

The [v1 schemas](../schemas/v1/) ship with the CLI. Open them locally. A valid header does not validate the body. See [manifests](../schemas/v1/inventory-manifest.schema.json), [inventories](../schemas/v1/inventory.schema.json), [receipts](../schemas/v1/receipt.schema.json), [limits](../schemas/v1/limits.schema.json), [gates](../schemas/v1/gate.schema.json), and [validation summaries](../schemas/v1/validation.schema.json). See also the [account model](account-model.md), [capabilities and registries](capabilities.md), and [algorithm policies](policy.md) for rules the schemas cannot check.

## Input and evidence

| Input | Rule |
| --- | --- |
| Small JSON documents | One UTF-8 value, at most 2 MiB and 32 nested containers. No BOM, duplicate decoded keys, invalid Unicode, comments, or nonfinite numbers. |
| Parser diagnostics | A stable code and JSON Pointer. An empty pointer means the document. Diagnostics omit rejected property names and values. |
| Aliases | 1–96 ASCII letters, digits, underscores, or hyphens. Case-sensitive. `01` differs from `1`. Use separate RP and account aliases. Valid alias syntax does not make a file safe to share. |
| Counts and algorithm IDs | Counts must be exact nonnegative safe integers in the original JSON. `1.000` is one, but `1.0000000000000001` is not a count. A COSE algorithm ID is a signed 32-bit integer. Do not coerce strings. |
| Times | UTC `Z`, with seconds and zero to three fractional digits. The reader normalizes to three digits. It rejects offsets, impossible dates, leap seconds, and excess precision. The schema checks syntax. The reader also checks the calendar and chronology. |
| Evidence | Each record names one claim, subject, source, time, and scope. In each scope dimension, `null` means unknown and `{"state":"not-applicable"}` means the dimension does not apply. Neither means the alias `not-applicable`. |
| Evidence subtype | Observations require a physical, virtual-browser, software-protocol, server-only, or storage-only subtype. Other evidence classes require a null subtype. Confidence does not turn an assumption into an observation. |
| Coverage and support | `complete`, `partial`, and `unknown` describe coverage. `supported`, `unsupported`, `unknown`, and `conflict` describe an operation, not an entire device. |
| Manifest | Names each table file and its coverage. Complete tables require files, even if empty. Duplicate RP scopes fail. The account universe can remain unknown. |
| Receipt | Records runtime, OS, build, timing, resource observations, raw artifact hashes, warnings, and a versioned command recipe. Recipe input and output flags must identify a hashed artifact in the corresponding role. |

Neither a manifest nor a receipt authorizes an operation.

### Inventory rows and evidence

The [inventory schema](../schemas/v1/inventory.schema.json) defines row fields. The reader also checks scoped ownership, evidence references, chronology, backup flags, and enrollment lineage. With complete account coverage and a known universe, the roster must match the declared count.

Cite later adverse facts that can supersede positive proof, even if the later fact has expired. For example, cite a negative `reachable-credential` fact on the same credential without removing its earlier assertion. `UNLINKED_ADVERSE_EVIDENCE` points to a path's evidence list. Review the fact and link it or correct its scope in your mapping. LatchMap does not attach evidence automatically.

For a source-to-evidence example, see the [Supabase mapping](pilots/supabase.md#add-independent-evidence-to-a-copy).

| Field or claim | Rule |
| --- | --- |
| Account `coverage: "inherit"` | Credentials inherit from `snapshot.coverage.credentials`. Direct alternatives and recovery both inherit from `snapshot.coverage.methods`. A partial or unknown list cannot prove absence. |
| `lastAssertion`, `lastVerified` | Use the latest cited, qualifying success for that path. A negative observation does not advance the timestamp. |
| Freshness and conflicts | A claim becomes stale at the end of its configured window. Keep stale and conflicting evidence. Facts remain unknown when a conflict prevents resolution. |
| Persistence and reachability | Cite `persist-credential` and `reachable-credential`, respectively. Storage-only observations can establish persistence, not independent enrollment authority. |
| Method approval, verification, independence, and availability | Separate claims. Approval does not establish that recovery occurred. |
| `storage.lastUsedAt`, `storage.algorithm` | A source timestamp is not verified sign-in. Distinguish mapped, unfamiliar numeric and unreadable algorithm metadata. Keep a valid unfamiliar ID numeric without claiming support. Use `alg: null` for unreadable key metadata. |
| Generated activity, device, and environment | Keep the activity state, device profile alias, and environment even for accounts without paths. A device profile is a synthetic label, not a device identifier. A known synthetic `lastActivity` cannot precede a successful assertion. Unknown time is `null`. |

A successful assertion must follow evidence of persistence. `user-verification` and `phishing-resistance` must cite the same verification record: RP, account, subject, scope, source, instant, and artifact digest. The RP checks signatures and flags in [WebAuthn assertion verification](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion). LatchMap uses the recorded facts.
For a cited verification record, link any current, contradictory assurance observations about that same record. Observations from another verification do not cancel the proof.

If validation fails, use the diagnostic location to correct a private copy. Read [`diagnostics.stopped`](#streaming-import-scratch) before assuming later rows passed. Do not include raw keys, tokens, or user handles.

## Canonical bytes

Bounded payloads use UTF-8 [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) JSON. Object keys sort by UTF-16 code unit. Alias sets sort by byte, including manifest scope aliases. Preserve command argument and policy preference order. Normalize dates before hashing. Do not reorder arbitrary arrays or normalize Unicode text.

- Bounded payload: SHA-256 over `latchmap:payload:v1:<domain>` plus LF, canonical JSON, then LF.
- Normalized records: SHA-256 over `latchmap:records:v1:<domain>` plus LF, the canonical semantic header plus LF, then each canonical record plus LF in its declared order.
- Raw artifacts: SHA-256 over the original file bytes with no prefix. The receipt keeps raw hashes and run measurements outside the semantic payload. A digest checks integrity against a trusted reference. It does not authenticate the source.

Inventory records sort by RP alias, then table: accounts, credentials, methods, evidence, sessions. Unscoped evidence sorts first. Accounts, credentials, and evidence sort by their own aliases. Methods sort by account, then method. Sessions sort by account, authority, start, end, exposure, count, then evidence references. Unknown session keys sort first. Equivalent JSON, line, and CSV imports have the same semantic digest.

In a source checkout, `fixtures/contracts/digest-vectors.json` lists the exact bytes and hashes. `python tools/reference-contract-digests.py` checks the vectors without updating them. It uses `rfc8785` 0.1.4 and `hashlib`. The exported schemas use draft 2020-12. Cross-field checks, such as receipt interval order, require the runtime reader.

## Indexed simulation draws

Version `1` hashes this UTF-8 canonical JSON array with SHA-256. Do not add whitespace or a final LF.

```text
["pml-draw-v1",seed,replicate,rp,account,subject,eventKind,opportunityIndex,attemptIndex]
```

Read the first eight digest bytes as an unsigned big-endian integer `x`. At `b` basis points, success requires `x * 10000 < b * 2^64`. Indices start at zero. Unknown subject is `":"`, which cannot be an alias.

| Event kind | Subject | Opportunity index | Attempt index |
| --- | --- | --- | --- |
| `return` | `account` | Scheduled slot, including skipped slots | `0` |
| `alternative` | `account` | `0` | `0` |
| `compatible`, `secondary-device-available` | Device profile alias | `0` | `0` |
| `rollout` | Campaign alias | `0` | `0` |
| `consent`, `abandon`, `create`, `local-overwrite`, `commit`, `prove`, `retirement-consent` | Device profile alias | Scheduled slot | Attempt in the slot |
| `recovery-eligible` | Method alias | `0` | `0` |
| `recovery-contact` | Absent (account contact) | `0` | Contact attempt |
| `recovery-complete` | Method alias | `0` | Contact attempt that started recovery |

Campaign expansion compares the same `rollout` draw against a larger threshold. Policy determines which attempts run, not the draw keys for return slots or stable traits. Never use these draws for authentication. Reports may record the nonsecret seed and draw version, not per-account draws.

Within an instant, sort by phase, RP, account, subject, and ordinal. Sort aliases by byte. An absent account or subject sorts first. Phase order: before-boundary observation, boundary changes, after-boundary observation, opportunity, authority, consent, creation, commit, proof, retirement, normal observation.

The source checkout's `examples/draw-v1-vectors.json` specifies encoding, draws, thresholds, and a replay of the draw protocol.

## Strategy simulation

`latchmap simulate --scenario PATH` accepts a JSON or YAML scenario or a JSON scenario grid. References must be local basenames beside the scenario or grid and match their normalized digests. `--example deadline|emergency` runs a built-in JSON example. See `simulate --help` for the bundled scenario paths. The source checkout's `examples/strategies/` shares one synthetic population.

The simulator uses a validated population, the bound artifacts, and checked capability entries from its caller. It does not open files, use authenticators, or write account state.

| Input or option | Contract |
| --- | --- |
| `--history-anchor PATH` | Only an explicit, independently approved [history anchor](../schemas/v1/policy-history-anchor.schema.json) can establish continuity. Unverified incident history leaves evidence incomplete. A matching digest does not grant authority to change policy. |
| `--inventory PATH` | A single synthetic scenario may use a small, owner-only expanded JSON or NDJSON inventory with the same scope, identities, and facts as its declared population. Normalize synthetic CSV first. The receipt records the override's raw SHA-256. Grids do not accept overrides. |
| `population.kind: "inventory"` | Binds a private mapped JSON snapshot to the canonical inventory digest from `validate`. Requires one RP and the scenario's snapshot time. One replicate evaluates recorded paths over the policy timeline without assuming new activity, paths, enrollment, or recovery. Rates cover included accounts. The result lists declared and omitted counts separately. Without a known roster, a scope-wide goal is unknown. |
| `population.kind: "provider-totals"` | Binds a private [algorithm summary](../schemas/v1/provider-totals.schema.json) by semantic digest. Checks the scenario and reports totals. `accountMetrics` and `replicates` are null. The simulator infers no account paths or transitions. |

Neither provider mode accepts `--inventory` or grids. See the [worked examples](organization-export.md#try-complete-and-totals-only-inputs).

| Strategy | Modeled enrollment opportunities |
| --- | --- |
| Opportunistic | Returning accounts with qualifying source authority. Policy can still cut off sign-in. |
| Phased | Returning accounts in enabled waves. A hold keeps the fraction. `pausePrompts` also stops new prompts. |
| Deadline-driven | Policy must refuse the configured sources at the declared cutoff. After cutoff, use separately established authority only when the scenario permits it. |
| Emergency | At the declared incident, policy denies affected keys and suspect lineage. Before the incident, the campaign sends no prompts. After it, only verified independent authority can start modeled enrollment. |
| No change | No campaign prompts. Continue baseline activity under the supplied policy history. |

Each phased milestone reports scope, membership, target-coverage numerator and denominator, and the exact threshold result at the end of the instant. A prompt pause preserves membership. A failed review does not alter or authorize the schedule. After a hold, only `resume` restarts expansion. It needs a `reviewed-schedule` reference or a `counterfactual` label. A reference is not proof of review.

Ordinary rollback can restore permission for an active, still-trusted row. No revision clears cumulative distrust. Without history continuity, an emergency cannot establish a clear path. The synthetic emergency example uses a fixed history anchor.

Match `populationDigest` when comparing runs. Compare `replicates[].views` at the same clock time and phase, even if the policy boundaries occur on different dates. Simulations use the [access buckets](#assessment-json) on modeled facts, not real customer outcomes.

For one scenario, this example writes a private report and checks its header before printing horizon counts, provenance, and evidence status. The full report retains earlier observations and assumptions.

```sh
(
  set -eu
  umask 077
  run=$(mktemp -d)
  run=$(cd -P "$run" && pwd -P)
  trap 'rm -f -- "$run/result.json"; rmdir -- "$run"' EXIT
  latchmap simulate --scenario "$SCENARIO" --format json --out "$run/result.json"
  jq -es '
    if length == 1 and (.[0] | .kind == "simulation" and .schemaVersion == "1.0"
      and .basis == "modeled" and .disposition.execution == "complete") then
      .[0] | {strategy, scope, accounts, populationDigest, seed, drawVersion,
        modelVersion, policy, disposition, start, endExclusive,
        horizons: [.replicates[] | {replicate, view: (.views[-1] |
          {evaluatesAt, phase, buckets, uncertainty: .metrics.currentUncertainty})}]}
    else error("unexpected simulation report") end
  ' "$run/result.json"
)
```

Set `SCENARIO` to an approved path. If the scenario requires an anchor, pass `--history-anchor` as shown in `simulate --help`. For grids, see [scenario grids](#scenario-grids).

| Field or event | Meaning |
| --- | --- |
| Synthetic credential `authority` | Declares independent enrollment or a same-account enrollment link and its use time. Omission leaves lineage unknown. An independence witness does not erase an enrollment link. `independentAuthority` requires dated proof. |
| Group `sessions` | Omission means unknown. `[]` means known empty. Counts separate blocked, unaffected, review, and expired sessions from accounts with no session inventory. `unaffected` concerns the modeled incident only. A session never supplies enrollment authority. |
| `coexistence: capabilities` | Requires `maxCapabilityAgeSeconds`. Source authority must match the catalogue's exact key parameters. An RSA algorithm ID alone does not establish that match. A capability change can stop a pending attempt without reversing storage. |
| `assumedGuaranteed` | Applies only in a model. It does not establish device support. |
| Storage and proof | Storage creates a pending path. A later qualifying assertion can activate it. |
| `retirementConsentBps` | Optional consent for modeled retirement evaluation. Omission means no retirement request. An independent credential must still authorize retirement. |

### Cohort input and overlap

The [population contract](../schemas/v1/population.schema.json) defines disjoint joint strata. Each nonempty stratum has a unique ID, integer count, and complete template of known and unknown facts. Counts must sum to `accountTotal`. The simulator expands one account bundle at a time. The default alias combines the stratum ID and zero-based ordinal. A single stratum may use `identity: "decimal-ordinal"` for aliases `0` through `accountTotal - 1` without padding. Replay requires the same identity scheme.

The [cohort marginals contract](../schemas/v1/cohort-marginals.schema.json) records counts from one RP, instant, and universe without joint account rows. Run `latchmap validate --input examples/cohort-marginals.json --format json` in a checkout. An install ships the same file in `dist/examples`. Read the counts and requested pair bounds in `summary`. Two counts of 60 in a population of 100 overlap by 20 to 60. The reader does not infer an omitted pair. `declared-disjoint` is a claim, not an observation. The reader requires a feasible allocation. If it cannot verify a claim, supply joint counts or omit the claim.

Do not use marginal counts as account rows. A synthetic `allocation` of kind `assumed-pair-overlap` embeds the `report`, its digest, pair IDs in byte order, and one assumed overlap. The report must match the scope, observation time, and total. Use the implied `both`, `left-only`, `right-only`, and `neither` strata. Omit empty cells. The overlap must fit the pair bounds and every disjoint claim. Other claims can narrow the bounds that follow from the two counts alone. The simulator does not infer a split by multiplication.

The simulator verifies `marginalsDigest`. `analysis.populationAllocation` records the digest, reported source, pair totals, bounds, and four assumed counts. The digest checks consistency, not accuracy or authority. Replicates do not measure uncertainty about real cohort membership.

A small expanded synthetic inventory must match the joint population's header and scoped rows, regardless of input order. In expanded accounts, `sessionCoverage: "complete"` records a known list, even if empty. Omission means unknown. A declared `operationalGroup` stays with its account row. The check adds no evidence.

### Operational failures

An outage blocks the named event in selected profiles from `start` inclusive to `endExclusive` exclusive. Overlap does not count a stage twice. An opportunity outage blocks the service action, not the return or policy boundary. `enrollment` covers offer, consent, create, commit, proof, and retirement. `recovery` covers contact and completion.

| Input or result | Meaning |
| --- | --- |
| `commitDelaySeconds` | Delays the server write. Policy and authority must still allow it at that instant. |
| `visibilityDelaySeconds` | Can delay proof after storage. |
| `secondaryDeviceAvailabilityBps` | Models stable availability for proof. It is not observed sync. |
| `unsafeCounterfactual.localOverwriteBps` | Models loss of local reachability after creation, without changing the stored row or policy. A failed write neither reverses that local effect nor creates a pending server row. |
| `faults` | Counts events, not distinct accounts. |
| `uncommittedDeviceCreations` | Device creations minus confirmed writes. Counts possible orphans, not evidence of a usable copy. |

Declined or abandoned prompts cannot create replacements and do not retry automatically. Creation or storage outages can use the configured bounded retries. Proof retries use the same pending row.

### Recovery workload

| Field | Meaning |
| --- | --- |
| `accountsWithRecoveryModel` | Population in profiles with recovery enabled. |
| `firstNeeds` | Distinct accounts with confirmed absence of direct access at the start, UTC day boundaries, policy changes, modeled access changes, or the horizon. Unknown access does not start a case. Neither do requested views or reporting bins between those instants. |
| `unresolvedAtHorizon` | Recorded need, no modeled completion, and no confirmed direct access at the end. |
| `directRestored` | Direct access returns before any modeled completion. |

One case per account can produce first contact, repeat contacts, and attempts under the configured delays, probabilities, and retry cap. Contact does not require an eligible path. Completion requires the same approved, independent path to qualify at the start and end. Pending or completed modeled recovery does not create a passkey, restore direct access, or authorize enrollment.

Daily UTC peaks use the earliest tied day. A zero peak is `null`. Capacity modeling counts only first contacts as new cases, carries backlog across days, and grants no service capacity on partial UTC days. It does not change modeled outcomes. Model evidence cannot qualify a path in an assessment.

### Time series metrics

Each view evaluates the same facts under current policy (`buckets`) and under additional refusal (`metrics.retireNow`). Both use incident history effective at that instant. Neither applies future revisions or enrollments. Campaign comparisons start at `analysis.snapshot`. Overall rates use the fixed synthetic population. Active rates use activity in the preceding `analysis.activeWindowMs`, including modeled returns. Older or missing activity is separate.

| Field | What it counts |
| --- | --- |
| `metrics.targetCoverage`, `metrics.retireNow.targetCoverage`, `metrics.active` | Exact numerators, denominators and unknown outcomes. A zero denominator has reason `zero-denominator` and no rate. |
| `metrics.transitions`, `metrics.campaign.baselineTransitions` | Current-to-refusal and snapshot-to-current account counts. Each row is an origin bucket. Columns are destinations. |
| `metrics.directLoss`, `metrics.currentUncertainty` | Certain and additional possible direct losses; pre-existing gaps; direct, recovery, or combined uncertainty. |
| `metrics.campaign` | Baseline target coverage, known gains, clear losses, net change, and rates on the fixed initially source-bearing or eligible populations. Eligibility needs known source presence and confirmed absence of a qualifying target at baseline. An existing qualifying target excludes the account even if source evidence is incomplete. |
| `metrics.targetPaths`, `metrics.qualifyingVerification` | Existing and new qualifying target paths by account with an explicit overlap. First new proof counts an account once. Mapped replacement rows and distinct sources are separate. Qualifying paths use either imported synthetic evidence or a modeled verification. |
| `metrics.sources`, `sessionImpact` | Persisted source rows, policy permission apart from local reachability, age of the latest source proof, unknown lineage, and incident effects on sessions. Refusal dependence is measured on the same facts; a stored source row does not prove dependence. |
| `metrics.alternatives`, `metrics.reasons` | Accounts with a verified independent direct path, accounts with exactly one such path and no known or unresolved rival, recovery eligibility, and deduplicated counts by reason. The sole-path count requires complete direct-method and credential lists. |
| `metrics.activity.device` | Model compatibility and the exact capability catalogue at this time. An explicit incompatibility draw can classify a known device profile as unsupported. Missing templates, profiles or enrollment assumptions stay unknown. |
| `progress`, replicate `faults` and `recoveryWorkload` | Cumulative enrollment events and horizon censoring, stage faults, and optional daily recovery workload. A recorded creation or commit is not proof. |

UTC day boundaries, requested observations, and fixed bins are separate reporting points. Cutoff views distinguish the last millisecond before cutoff, the boundary, and the end of that instant. The horizon excludes its end. Progress counters include events through the view in event order and carry the totals forward. `activity.days` separates offers and returns from distinct accounts per UTC day. `observedMs` marks partial days. No activity is estimated outside the modeled window. Peaks use the earliest tied day.

Goals use integer bounds without rounding. The report gives the first confirmed crossing and the first point in the final unbroken series of confirmed crossings. These claims apply only at reported points. A later unknown can prevent a sustained result. `earlierUncertain` means an earlier point might meet the goal.

| Limit | Bound |
| --- | --- |
| Observation and wave rows | 32,768 per run across all replicates. |
| One-account trace | One replicate. Stops at 1,000 events instead of dropping events. |
| Snapshot ancestry | 4,096 links per account and 10 million across all replicates. The simulator checks these limits before expanding the population, separately from inventory row limits. A failure returns no forecast. |

### Scenario grids

Run `node examples/sensitivity-example.ts` in a source checkout with the pinned runtime. The example writes one JSON report for a six-account control at zero, 50%, and certain return, a joint stress case, and an earlier cutoff. Run a JSON grid with `simulate --scenario`.

A [scenario grid](../schemas/v1/scenario-grid.schema.json) lists ordered seeds and settings. Each setting names a control and optional variant by local filename and semantic digest. Change one input for an isolated comparison or declare a joint setting. Each arm requires one replicate and no account trace. Before execution, the grid reserves arm and seed slots, account runs, and the sum of arm event ceilings. One elapsed-time limit covers all arms.

Both arms need the same population, RP, snapshot, horizon, goal, draw version, effective return slots and rates, and baseline alternative rates. They use replicate zero for each seed. The report records both scenario and policy identities. A paired difference subtracts the control from the variant at the same horizon. It does not measure a causal effect for real users.

`settings[].perSeed` records runs and failure reasons. Each setting reports the observed range and, for at least 20 usable values, nearest-rank p05, median, and p95. Cross-setting summaries use exact means and omit missing or incomplete settings. Time summaries use the first confirmation at reported points. A goal not reached by the horizon is censored. Unknown outcomes and missing runs are separate. Spreads describe chosen draws or assumptions, not confidence in customer adoption.

## Environment audit

An [environment manifest](../schemas/v1/environment.schema.json) names one RP, observation time, and facts. Each component has an alias, version, declared coverage, and operations. The audit compares recorded limits and measurements. It does not test a deployed system.

For the [synthetic environment](../examples/audit-environment.json) and [optional rules](../examples/audit-rules.json), set `EXAMPLES` to a copied [local example directory](#command-line-files), the checkout's `examples`, or an install's `node_modules/@latchmap/cli/dist/examples`. Use `latchmap` on `PATH`.

```sh
latchmap audit --environment "$EXAMPLES/audit-environment.json" \
  --rules "$EXAMPLES/audit-rules.json" \
  --policy "$EXAMPLES/cutoff.json" --reference-time 2027-02-01T00:00:00Z --format json
```

| Optional input | Contract |
| --- | --- |
| `--inventory PATH` | Approved private JSON, line records, or CSV bundle at the same RP and snapshot. |
| `--capabilities PATH` | Scoped capability observations. |
| `--history-anchor PATH` | Use with `--policy PATH` and an independently approved anchor. A match checks continuity, not authority to change policy. |
| `--rules PATH` | [Rule configuration](../schemas/v1/rule-configuration.schema.json). `validate` checks its structure and that of the environment, not audit results. |

Supply only sanitized aliases and facts. An optional `compatibility` entry binds a target to a component and operation. It names key parameters, lane, environment, builds, and maximum evidence age. A verifier target must match the component alias and version. Coexistence and sync targets also name the peer path. Only matching observations verify the requested target. An omitted target leaves a gap for its declared operation.

| Rule | Checks | Does not show |
| --- | --- | --- |
| `DATA-ARTIFACTS` | Whether the scope has applicable policy and capability inputs. | Whether an authenticator or server accepts a path. |
| `DATA-CONFIG` | Whether configuration records for the same component, operation and key agree. | Whether a matching declaration proves a deployed setting. |
| `DATA-ROSTER` | Whether the recorded omission count exceeds the configured maximum. | Access or recovery for any omitted account. |
| `DATA-SOURCE` | Whether a selected file matches a narrow syntactic pattern or has uncovered forms. | Runtime values or whole-project coverage. |
| `ALG` / `ALG-INVENTORY` | Algorithm mappings, one-element offers, and unresolved key metadata in recorded inventory. | Whether a stored key still provides access. |
| `REG` | Offer versus verifier disagreements, enrollment policy and unintended fallback. | The algorithm an actual ceremony would return. |
| `VER` / `CAP` | Exact, dated verification and client compatibility evidence. | Support on an untested lane or build. |
| `LIFE` / `LIFE-PROOF` | Separate proof and lifecycle controls, and replacements awaiting evidence. | Whether a retired row proves an unsafe retirement. |
| `ACCESS` | Direct sign-in dependence in the included inventory, at the same snapshot. | Future behavior or impact on omitted accounts. |
| `REC` | Qualifying independent paths under the current policy and, separately, under modeled refusal where applicable. | Successful recovery or authorization to weaken assurance. |
| `POL` / `SESSION` | Policy timeline and continuity, ordinary retirement controls, and suspect or unresolved session authority. | Actions actually taken by a live system. |
| `SIZE` | Capacity and byte preservation for the named representations and component versions. | Fit at a different boundary, or support for an algorithm. |

Coverage divides evaluated checks by applicable and unresolved checks. Excluded and inapplicable checks stay visible outside that denominator. Findings can retain evidence gaps. `.impact`, when present, gives the affected count, denominator, unit, and unresolved count. Account, session, and credential row counts are not interchangeable. Outcomes include the rule revision, condition, scope, evidence, and retest. An evaluator error fails the run without a partial audit.

Only the optional `DATA-CONFIG` comparison permits exclusions. A waiver needs the environment, RP, component (null for RP-wide findings), rule revision, condition, reason, owner, and issue reference. Waivers require an explicit UTC `--reference-time`. A waiver expires at its expiration instant. It does not change findings or add evidence.

### Selected source inspection

The manifest declares source aliases and languages. Each `--source ALIAS=PATH` selects an approved, owner-only file. The CLI rejects symlinks and paths deeper than 32 components. Limits: 2 MiB per file, 16 MiB total, and 64 selections. The scan does not walk directories, resolve imports, load configuration or plugins, execute code or SQL, or contact a service.

The [inert TypeScript](../examples/audit-source.ts.txt) and [PostgreSQL](../examples/audit-source.sql) inputs match the bundled manifest:

```sh
run=$(mktemp -d) &&
run=$(cd -P "$run" && pwd -P) &&
(
  umask 077
  cp "$EXAMPLES/audit-source.ts.txt" "$run/source.ts" &&
    cp "$EXAMPLES/audit-source.sql" "$run/schema.sql"
) &&
latchmap audit --environment "$EXAMPLES/audit-environment.json" \
  --source "example-code=$run/source.ts" --source "example-ddl=$run/schema.sql" \
  --format json
```

The scan covers direct WebAuthn option literals, known verifier allowlists, mapped literal length guards, and mapped PostgreSQL `varchar` or `character varying` declarations. Manifest `fields` bind an identifier or table column to a component operation, representation, encoding, and unit. In JS or TS, bind `byteLength` to bytes or `length` to base64url characters. Omitting `patterns` selects all applicable named patterns. Computed values, merged namespaces, and unsupported forms stay uncovered.

JS and TS inspection checks supported syntax and lexical bindings. It treats `.mjs` and `.mts` as strict modules. It does not type-check the project or establish that the file runs. SQL inspection does not validate arbitrary SQL. A database qualifier does not prove the current database. Selected migrations that can change the same column do not establish applied order, even if only one maps it. Unselected or unsupported migrations can also affect the schema. Without `ONLY`, `ALTER TABLE` can affect descendants. Limits on possible descendants remain unresolved, as do limits affected by statements that can change an unspecified table or column.

Each selected receipt gives the digest, byte count, and pattern statuses: `matched`, `no-match`, or `uncovered`. Match spans use the declared file alias, one-based lines and UTF-16 columns, and an exclusive end. Receipts omit host paths, snippets, and selector names. A negative scan clears only the named pattern in the selected file. Source facts can flag a concern. Use observed facts to establish deployed limits or runtime values.

### Size limits

Record each boundary under a separate field alias with its representation, encoding, unit, component version, and time. Raw keys, CBOR COSE keys, encoded JSON fields, and full request bodies have different boundaries. Account for headers, queues, storage, and serialization. `characters` and `bytes` are different units. The credential ID is a separate field with a [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/#credential-id) ceiling of 1,023 bytes, not a typical or required size.

`schema-limit` is an inclusive maximum unless `constraint` is `fixed-width`. An exact measurement can fit at equality. A lower bound or partial measurement at or below the limit does not prove fit. Neither do conflicts, unknown units, or limits for a different version. Use complete measurements at the relevant registration, assertion, request, and queue boundaries. A passing field does not clear a partial component declaration. `base64url` is unpadded.

An observed `round-trip-observation` records before and after lengths, byte identity, and a leading-zero result. A length change alone does not prove truncation or its cause. Use `specimen: "inert-padding"` for synthetic probes. The bundled 3,227-character inert value tests a 2,048-character boundary, not a signature.

[RFC 9964, §5 and §8.1.1](https://www.rfc-editor.org/rfc/rfc9964.html#section-5) defines these raw ML-DSA lengths. The audit derives base64url lengths for those fields only. It assumes no COSE or WebAuthn envelope overhead.

| COSE ID | Raw key bytes | Raw signature bytes | Unpadded key characters | Unpadded signature characters |
| ---: | ---: | ---: | ---: | ---: |
| -48 | 1,312 | 2,420 | 1,750 | 3,227 |
| -49 | 1,952 | 3,309 | 2,603 | 4,412 |
| -50 | 2,592 | 4,627 | 3,456 | 6,170 |

## Command-line files

| Command | File contract |
| --- | --- |
| `validate --input PATH` | Checks one local document or [CSV directory](#csv-inventory-bundles). A standalone `manifest.json` gets declaration checks only. JSON inventories, NDJSON/JSONL, and CSV bundles get row and join checks. The summary records observed counts, coverage, snapshot, and semantic digest. `--gate FILE` can require complete coverage or a known universe. Missing or inapplicable evidence fails a required condition. A valid partial inventory is not a failed import. |
| `normalize --input PATH --out NEW_PATH` | Writes a private inventory as a new canonical line file within line-reader limits. Does not write rows to stdout, overwrite input, or evaluate access. Both `validate` and `normalize` accept multiple RP scopes. |
| `assess --inventory PATH --policy PATH` | Reads the same inventory formats, but requires one declared RP matching the policy. `ASSESSMENT_SINGLE_RP` rejects multiple RPs. `ASSESSMENT_SCOPE_MISMATCH` rejects a mismatch. `--rp` checks scope, not a subset. A private account trace requires `--rp` and `--out`. Use `--reference-time` on aggregate assessments only. It measures age at a UTC instant without moving the comparison. |
| `generate --population PATH --out PATH` | Writes a bounded synthetic line inventory to a new private file. Does not write population rows to stdout. |
| `examples --out NEW_DIRECTORY` | Copies the version-matched local examples offline into a new private directory. Does not overwrite or write success output to stdout. The CLI writes `SHA256SUMS` last. Do not use an interrupted copy missing that file. |

For an alias that starts with a hyphen, use `--rp=ALIAS` or `--explain-account=ALIAS`. See the [synthetic account trace](first-assessment.md#inspect-one-synthetic-account).

Line inventories use `.ndjson` or `.jsonl`. The first line is the [header](../schemas/v1/inventory-line-header.schema.json). Later lines contain a [table and row](../schemas/v1/inventory-line-record.schema.json). Each line must contain one strict JSON value and end with LF or CRLF. Canonical output uses LF. Blank lines, malformed tails, and invalid references fail the import.

Only scenarios accept YAML (`.yaml` or `.yml`). Equivalent JSON and YAML use the same schema and fingerprint. YAML cannot use aliases, anchors, explicit tags, or merge keys. Declare `capabilityChanges` even if empty and select `granularity`. Validation checks reference syntax and declared digests without opening the referenced files or evaluating readiness.

`validate --input` can check a saved [validation summary](../schemas/v1/validation.schema.json), including count, gate, and evidence consistency. This does not reopen the original input or make the summary independent evidence. Validation does not establish sign-in access.

Use explicit local paths, not URLs, implicit environment substitutions, or paths through symlinks. NDJSON and CSV readers process local files incrementally. No command accepts inventory on stdin, through a pipe, or through a FIFO. Keep inventories owner-only, for example `0600` for a file and `0700` for a CSV directory. Public configuration does not need inventory permissions. Permission failures include `non-private-input` and `non-private-input-directory`.
On macOS, `mktemp` can return a path through a system symlink. Use `cd -P` and `pwd -P` on the private directory you just created, as shown below.

Use Node.js 26.14.0, the exact tested runtime. Use Linux x64 with `/proc/self/fd` or native Apple Silicon macOS. Linux accepts ext2/3/4, XFS, Btrfs, tmpfs, and overlayfs with trusted local backing. On macOS, use local APFS with ownership enforced. The CLI rejects ACL grants at private boundaries. Native Windows is unsupported. Unsupported filesystems fail closed.

Use a finished export and an output directory you own that others cannot write. The CLI stages output privately beside the destination and publishes without replacement. These protections do not cover shell redirects, privileged users, backups, or snapshots. Cleanup is not secure erasure.

Set positive budgets with `--limits FILE`. Inputs are never sampled.

| Budget | Default or hard limit |
| --- | --- |
| Configuration, JSON inventory | 2 MiB and 16 MiB, respectively. |
| Stream or CSV record | 1 MiB including any delimiter. In CSV, the budget counts raw quotes, newlines, and any leading BOM. |
| Stream or CSV bundle | 4 GiB by default. A limits file can raise it to 6 GiB. |
| Rows | 10 million by default. A limits file can raise it to 12 million. Other configurable budgets can only decrease. |
| Accounts and child rows | At most two million accounts, 4,096 child records per account, and 32 MiB of normalized child rows per streamed account. |

### Exit status

Use `--format terminal` or `--format json`. By default an interactive terminal gets terminal output and a pipe receives JSON. `--out PATH` writes the complete result to a new file instead of stdout. Diagnostics go to stderr.

| Exit | Meaning and recovery |
| --- | --- |
| 0 | The command completed without a failed gate. For `check`, [read the decision even on success](#why-can-a-check-pass-with-insufficient-evidence). A gate pass does not authorize a cutoff. |
| 1 | A gate ran and returned a valid failure. Read the new result and address the threshold or evidence gap. |
| 2 | Invalid input or invocation. Read the diagnostic and correct an approved copy or fix the flags. |
| 3 | Execution failed. Check reported limits, permissions, storage, or installation. |
| 130 | The run was interrupted. |

For exits 2, 3, and 130, do not use a prior result as the current assessment.

### CSV inventory bundles

A private bundle contains `manifest.json` and its named tables. See the [manifest schema](../schemas/v1/inventory-manifest.schema.json) and [exact column layout](../schemas/v1/inventory-csv.layout.json). Headers must match exactly, in order, with no duplicates. A complete empty table needs a header-only file. A non-complete table may lack a file only if the manifest does not name one. Symlinks and hard links to bundle files fail. Keep the bundle unchanged during the run and write output outside it.

| Input | Rule |
| --- | --- |
| File bytes | UTF-8 with optional leading UTF-8 BOM. Use commas and LF or CRLF between records. The last record can end without a delimiter. Blank records fail. |
| Quotes | Double-quote each cell with a comma, quote, or newline. Double each quote inside a quoted cell. Quoted line breaks remain part of the value. |
| Aliases and enums | Use text with no added whitespace. Preserve case and leading zeroes. `0007` and `7` differ. |
| Dates, integers and booleans | Use UTC `Z` dates, base-10 integers, and `true` or `false`. Integers allow no grouping, plus signs, decimal points or exponents. Algorithm IDs are signed 32-bit integers. |
| Lists and structured facts | Encode strict JSON in the cell, then apply CSV quoting. Use `[]` for a known empty list. `key-parameter` takes an integer or `{"state":"not-applicable"}`. |
| Blank cells | `blank: "null"` means explicit JSON `null`. `"omit"` leaves the field absent. `"reject"` requires a value. Where the layout has `omitMarker`, use `\N` to omit the field instead of recording null. |
| Evidence subtype | Leave blank for non-observations. For an observation, use the matching evidence subtype. |

The CLI treats CSV text as data, not formulas or instructions. A spreadsheet can silently turn `0007` into the valid alias `7`. See the [export guide](organization-export.md) for preparing a bundle.

CSV locations use `/tables/<table>/records/<n>`. Record 1 is the header. A quoted record can span several lines. Diagnostics give the table and field, not cell text or source filenames.

| Diagnostic | Check |
| --- | --- |
| `INVALID_CSV_HEADER` | Exact column layout and header order. |
| `INVALID_CSV` | File and cell encoding rules. |
| `CSV_RECORD_LIMIT` | [Raw record byte budget](#command-line-files). |

### Streaming import scratch

`validate`, `normalize`, `assess`, and `audit` use a private SQLite index for CSV and NDJSON/JSONL. It checks identities and joins across chunks, then streams rows in canonical order. The CLI neither opens supplied databases nor executes SQL from input. A synthetic scenario can replay a verified NDJSON/JSONL expansion through the same index. Any changed row fails the match. Frozen inventory simulation reads bounded JSON.

`maxScratchBytes` defaults to 8 GiB. SQLite uses a 4 MiB page-cache target and an in-memory rollback journal for bounded write batches. `maxImportMs` defaults to 3,600,000 ms. Disk, time, record, or expansion limit failures exit 3 without a partial result.

`diagnostics.issues` gives safe codes and locations for rejected records. `count` counts recorded errors only. `diagnostics.stopped` gives the reason for an incomplete check:

- `maxImportErrors` stops the scan at 100 errors by default.
- Malformed CSV can make later records unreadable.
- Invalid rows or duplicate identities prevent joins that need the complete input.

An incomplete scan does not publish an assessment or clear unseen rows.

Use a private local temporary directory outside the input or a trusted sticky directory such as `/tmp`. The CLI rejects `TMPDIR` inside a CSV bundle. Scratch directories use mode `0700` and their indexes use `0600`. Completion or a handled interrupt removes the scratch files.

After an OS kill, `.latchmap-import-*` scratch and a sibling `.latchmap-*` output staging directory can remain. Confirm the specific run ended, you own the directories, and neither is a link. In those exact directories, remove only `inventory.sqlite`, its SQLite sidecars, or the staged `body`. Remove the empty directories. Do not use wildcards, remove another run's files, or reuse a stale index. Retry with the original approved inputs and a new output path.

## Assessment JSON

Aggregate `assess` JSON has `kind: "result"`, `schemaVersion: "1.0"`, `command: "assess"`, and `basis: "point-in-time-model"`. Check these before reading counts. A private account explanation is a different result. `assess --provider-totals` has `basis: "provider-algorithm-totals"` and `accountMetrics: null`. Credential totals cannot answer account-level questions.

| Field | Meaning |
| --- | --- |
| `.current` | Access under the supplied current policy at `.asOf`. |
| `.retireNow` | Access if the proposed refusal applies at that same snapshot. No new activity, proof, or recovery occurs between views. |
| `.transitions[from][to]` | Number of included accounts in bucket `from` in `.current` and bucket `to` in `.retireNow`. Rows are current, columns are after refusal. |
| `.loss.certain` | Included accounts with confirmed direct access now and confirmed absence of direct access after refusal. Recovery can still be eligible. |
| `.loss.possible` | Additional included accounts that may newly lose direct access. Excludes `.loss.certain`, confirmed prior absence, and confirmed access after refusal. Requires confirmed access before, confirmed absence after, or a path exposed to refusal. |
| `.loss.alreadyWithoutDirect` | Included accounts with confirmed absence of direct access now. They are not new losses. |
| `.loss.retireNowWithoutDirect` | `min` counts confirmed absence after refusal. `max` adds unknown direct outcomes after refusal. Neither field measures new losses. |
| `.scopeBounds` | Bounds for the selected RP when the full roster is not established. The minimum uses confirmed observations. When the number of omitted accounts is known, the maximum adds every omitted account to the included upper bound. Otherwise the maximum is null. |
| `.providerRequests` | Questions about the facts missing for this scope. |
| `.migration.campaignSuccess`, `.migration.campaignGainsRetainedUnderRefusal` | Denominator: known initially eligible source-bearing accounts. Eligibility requires known source presence and confirmed absence of a qualifying target at baseline. The first rate counts known gains. The second counts gains that remain under refusal. |
| `.migration.allInitiallySourceBearing` | Same gains as `campaignSuccess` over all known initially source-bearing accounts. |
| `.credentials` | Counts of stored rows and accounts with those rows. These are not counts of verified sign-ins. |
| `.disposition` | `execution: "complete"` means the command produced the report. `evidence` can still be `"partial"`. `decision: "unevaluated"` and `gate: "not-requested"` mean the report does not approve the refusal or evaluate a gate. |

Buckets: `T` means verified target access, `O` other direct access, `R` recovery only, `N` no eligible method, and `U` insufficient evidence. Each view's `.direct`, `.recovery`, and `.uncertainty` distinguish unknown direct access from unknown recovery. Recovery eligibility does not prove completion. Refusing sign-in differs from stopping new registrations.

Account counts use `.population.included`. Retain `.population.declared`, `.population.omitted`, `.population.excludedObserved`, and coverage. `null` means unavailable, not zero. Each rate has its own `numerator`, `denominator`, `reason`, and `unknownOutcomes`. If the denominator is zero, the reason is `zero-denominator`. Campaign rates can be unavailable with `missing-baseline` or `incompatible-baseline-policy`. Zero `.loss.certain` with positive `.loss.possible` means no confirmed new losses, not no losses.

An incomplete direct-method list can leave direct access unknown. In an algorithm-only refusal, missing methods alone do not establish dependence on refused credentials. Known method dependencies or incident effects can establish exposure.

Keep the snapshot time, verification age, policy history, and evidence gaps with the counts. Report creation time does not establish freshness. Even complete evidence for this assessment does not establish live readiness or authorize a policy change.

### Combine linked evidence

| Attachment | Binding and limits |
| --- | --- |
| `--environment` with `assess --inventory` | Runs an [audit](#environment-audit) over the same normalized records, policy, and proposed refusal. The RP and `asOf` must match. Explicit rules and capabilities are validated even when the manifest does not match. A valid unmatched manifest stays separate and its source files are not opened. |
| `--variant` | Up to four frozen-inventory scenarios. Each must match the inventory digest, policy digest, RP, snapshot, and start time. If the audit supplies capabilities, match the initial capabilities digest. Each scenario uses one replicate, at most 62,500,000 events, and at most 900 seconds. Local inputs must match their declared digests. A modeled forecast cannot establish access at the current snapshot. |
| `--test-evidence` | Up to eight files, with an environment. The [lab-result contract](../schemas/v1/lab-result.schema.json) accepts synthetic fixtures only. Each sample binds the RP, snapshot, inventory and policy digests, audit binding digest, and compatibility target. The binding digest covers the manifest, selected file digests, capabilities, rules, and history anchor. A sample after the snapshot, expired at the reference time, or older than the target permits is unmatched. Without a current match, the target's sample state is `untested`. Conflicts remain visible. Observed lab state stays `untested` even if a sample passes. |

`.integration` records linked and unmatched artifacts, `evidenceCut`, `referenceTime`, and `highestPriorityBlocker`. Unmatched artifacts supply no supporting evidence. A known safety blocker takes precedence over direct access loss and missing evidence. Attachments do not change the account snapshot or approve retirement.

Copy the [synthetic lab sample](../examples/assessment-lab-sample.json) and its inputs to a private directory. Set `EXAMPLES` as for the [audit](#environment-audit).

```sh
run=$(mktemp -d) &&
run=$(cd -P "$run" && pwd -P) &&
(
  umask 077
  for file in provider-inventory.json cutoff.json audit-environment.json \
      retirement-control-capabilities.json provider-inventory-scenario.yaml assessment-lab-sample.json
  do
    cp "$EXAMPLES/$file" "$run/$file" || exit 1
  done
) &&
latchmap assess --inventory "$run/provider-inventory.json" --policy "$run/cutoff.json" \
  --environment "$run/audit-environment.json" --capabilities "$run/retirement-control-capabilities.json" \
  --variant "$run/provider-inventory-scenario.yaml" --test-evidence "$run/assessment-lab-sample.json" \
  --out "$run/assessment.json"
```

The one included account loses confirmed direct access under refusal. To retest only the synthetic signature field's capacity, write a new manifest. Run the same command with `--environment "$run/expanded-capacity.json"` and `--out "$run/retest.json"`.

```sh
(umask 077; jq '(.facts[] | select(.id == "signature-text-limit") | .limit) = 4096' \
  "$run/audit-environment.json" > "$run/expanded-capacity.json")
```

The capacity check passes for the inert specimen. The changed environment digest makes the prior sample unmatched. Account counts are unchanged. Neither result approves refusal.

## Saved reports

Use `--bundle` with aggregate `assess`, `audit`, or `simulate` to save a [versioned result](../schemas/v1/result.schema.json). Without it, JSON uses the direct command format. Private per-account explanations cannot be bundled.

```sh
run=$(mktemp -d) &&
run=$(cd -P "$run" && pwd -P) &&
latchmap assess --example twelve --policy "$EXAMPLES/cutoff.json" --bundle --out "$run/cutoff.json" &&
latchmap validate --input "$run/cutoff.json" &&
latchmap report --input "$run/cutoff.json" --format terminal --no-color --detail
```

Set `EXAMPLES` as for the [audit](#environment-audit). The saved input must be owner-only. `report` does not reopen inputs or rerun the model. `--format json` returns the full validated bundle. In terminal output, `--detail` adds reason IDs and the recipe. Replace recipe placeholders with approved paths before use.

| Field | Meaning |
| --- | --- |
| `.disposition` | Original execution, evidence, decision, and gate states. `not-applicable` evidence in a model means neither complete evidence nor approval. |
| `.payload.report` | Original aggregate without its top-level disposition. Includes basis, uncertainty, denominators, assumptions, and any linked evidence. |
| `.payload.provenance` | Product version, evidence cut, resolved limits, and available semantic input digests. |
| `.payloadDigest` | Canonical `result` SHA-256 of `{disposition, payload}`. Excludes the receipt and does not change with runtime measurements. |
| `.receipt` | Runtime, build fingerprint, dates, process measurements, measured raw input digests, and a versioned recipe with path placeholders. |

The receipt lists raw digests only for measured reads. Indexed imports retain the semantic inventory digest. Built-in inputs are shipped data, not measured local files. Measured roles must match the recipe and saved input declarations. Unbundled source does not supply a build fingerprint. A fingerprint is not a signed attestation.

`validate` and `report` reject malformed, modified, or inconsistent bundles based on schema, digest, and totals. They do not replace files or prove the origin or truth of evidence. Keep bundles private because they can contain organizational aggregates and aliases. Do not apply an input coverage gate to a saved report.

### View or share the HTML report

Keep full and short HTML reports private. Review a separate limited copy before sharing.

```sh
latchmap report --input "$run/cutoff.json" --format html --out "$run/cutoff.html"
latchmap report --input "$run/cutoff.json" --format html --summary --out "$run/cutoff-summary.html"
latchmap report --input "$run/cutoff.json" --format html --share --out "$run/share.html"
```

Open the HTML from disk and use the browser's print dialog. The default file prints the full report, including evidence and the recipe. The `--summary` file prints the cutoff assessment and its caveats. Turn off browser headers and footers to omit local paths. Printing does not redact either file. `--summary` is for account assessments only and cannot be combined with `--share`.

`--share` can show one cutoff outcome table for a complete roster. By default it withholds the whole table if any positive cell is below 10. This prevents totals or neighboring counts in that table from revealing suppressed values. Use `--min-cell COUNT` with `--share` to raise the threshold. The copy omits private labels, dates, hashes, and local references. It is not anonymous or a saved result. Comparing copies can disclose information.

### Compare results and check CI thresholds

**Using the exit code to decide whether to deploy?** [Check what a pass means first](#why-can-a-check-pass-with-insufficient-evidence).

Compare two owner-only bundles. `compare` lists input roles and digest changes, including raw digests for selected audit source files, before count differences. It does not reopen source files.

For cutoff automation, rerun the assessment with the updated CLI and approved inputs before a check. Do not use results saved before the refusal isolation and WebAuthn key checks. The CLI can still read those bundles, but cannot reconstruct the original policy or keys from their digests. If you cannot rerun the assessment, leave the impact unresolved.

```sh
run=$(mktemp -d) &&
run=$(cd -P "$run" && pwd -P) &&
latchmap compare --before "$BASELINE" --after "$CANDIDATE" --format json --out "$run/comparison.json" &&
latchmap check --input "$run/comparison.json" --gate "$GATE" --format json --out "$run/check.json"
```

Use explicit local paths and new output paths. The bundled [CI script](../examples/ci-check.sh) runs both commands privately. If the comparison succeeds, it returns the check status. Open the new `check.json` privately. Do not send the full report to CI logs. Load the executable, baseline, gate, and scope from protected CI configuration. Do not run unreviewed candidate code or let it choose the gate. Treat candidate files as data and retain only reviewed synthetic artifacts. Digests check consistency, not origin or truth.

| [Comparison](../schemas/v1/comparison.schema.json) | Requirement or meaning |
| --- | --- |
| Point-in-time account differences | Same report family, source class, normalized inventory, scope, and evidence cut. Roster counts and coverage must match and be known. A new inventory digest does not identify individual changes. Read unmatched counts side by side with their coverage. |
| Paired strategies | Also require matching initial facts, policy and capability basis, observation grid, seed, draws, model, and workload assumptions. The comparison does not match individual trajectories. |
| `deltas: null` | Strict account comparison is unavailable. For ranges, `lower` and `upper` subtract corresponding endpoints, not the range of possible changes. |
| Audit findings | Match rule, revision, component, condition, RP, and environment. Check states include `introduced`, `persistent`, `resolved`, and `newly-unevaluated`. Expired waivers remain visible with their scope and underlying finding. Less evidence is not a fix. |
| Exact new-blocker count | Requires the same applicable checks and complete coverage in both audits. With partial coverage, a known lower bound can fail a maximum but cannot pass it. |

A [saved-report gate](../schemas/v1/gate.schema.json) has `target: "saved-report"` and at least one condition. Each condition needs a unique `id`, `scope`, `metric`, `operator`, `expected`, and `missing: "fail"`. Operators are `eq`, `lte`, and `gte`. Use integer counts or exact fractions such as `{ "numerator": 5, "denominator": 12 }`.

Relative conditions use `scope: "comparison"` and require `baselineDigest`. Compare the protected baseline with itself using the trusted executable. Pin `.payload.baselineDigest` from that comparison, not from candidate data. It binds the baseline facts used by the gate and the original saved result digest.

| Metric | Measured value |
| --- | --- |
| `account-coverage`, `audit-coverage` | Included accounts over declared accounts; evaluated checks over applicable, unresolved, or excluded checks. |
| `unknown-accounts`, `unknown-rate` | Unresolved outcomes among included accounts. Rates use the included roster, not the declared scope. Gate roster coverage separately. Forecasts use the maximum at the final observation across saved replicates. |
| `direct-loss-upper`, `direct-loss-rate-upper` | Upper bound on newly lost direct access, including omitted accounts when the scope bounds them. For a forecast, take the largest bound at the **final observation** of each saved replicate. This does not test the worst point during rollout. |
| `recovery-attempts`, `recovery-peak-attempts`, `recovery-backlog` | Modeled total attempts, the largest daily count, and cases still queued at the forecast end. Each uses the maximum over saved replicates; missing workload or capacity data is not zero. |
| `confirmed-findings`, `new-blockers` | Counts at or above `minimumSeverity`. A confirmed finding newly crosses the requested threshold if it was absent or below it in the matched baseline check. Confirmed critical findings block independently of requested limits. |
| `required-rule` | All applicable checks for `rule` must be evaluated. This checks coverage, not whether each check passed. Use `operator: "eq"` and `expected: true`. |
| `required-test` | An observed result is required for `target`. This reader accepts synthetic test samples only; they cannot satisfy this condition. Use `operator: "eq"` and `expected: true`. |

An unavailable observation, zero denominator, or wrong baseline cannot satisfy a required condition. The [example gate](../examples/release-gate.json) permits up to five confirmed plus additional possible new direct losses in the synthetic twelve-account assessment only.

A forecast that starts with refusal already active, such as the bundled immediate emergency, cannot establish pre-refusal access. A required direct-loss bound returns `OBSERVATION_MISSING` and exit 1 with a valid check result. To measure the change, supply a forecast with a qualifying pre-refusal baseline.

Read the worst saved direct-loss bound in the forecast report separately from the end gate. Check its time and phase. The bound does not cover time between saved observations.

#### Why can a check pass with insufficient evidence?

A limit can hold even when an account’s outcome is unknown. Try the twelve-account example from an install directory with the CLI in `node_modules`. For a built checkout, replace the first assignment with `cli="$PWD/packages/cli/dist/main.js"`.

```sh
(
  set -eu
  umask 077
  cli="$PWD/node_modules/@latchmap/cli/dist/main.js"
  run=$(mktemp -d)
  cd -P "$run"
  node "$cli" examples --out examples
  node "$cli" assess --example twelve --policy examples/cutoff.json \
    --format json --bundle --out assessment.json
  node "$cli" check --input assessment.json --gate examples/release-gate.json \
    --format json --out check.json
  node "$cli" report --input check.json --format terminal
  node "$cli" report --input assessment.json --format terminal
)
```

The assessment includes all 12 accounts. Four would lose direct sign-in and one more might. The gate allows at most five, so `check` exits 0. Read all four fields in the [check result](../schemas/v1/check-result.schema.json) together.

| Field under `.disposition` | This run | What it tells you |
| --- | --- | --- |
| `execution` | `complete` | The check ran. |
| `gate` | `pass` | The upper bound of five meets the requested limit. |
| `evidence` | `partial` | A complete roster still leaves gaps in the records. |
| `decision` | `insufficient-evidence` | Keep the rollout decision open. Review the original assessment for unknown direct access and recovery. |

With a maximum of four, the same bound fails. The check exits 1, `decision` is `blocked` and the condition gives `THRESHOLD_NOT_MET`. Missing required observations can also fail a gate. See [exit status](#exit-status) before using an output file.

Keep a threshold check separate from deployment approval. If your policy requires a complete roster and zero unresolved outcomes, require `account-coverage` equal to 1/1 and `unknown-accounts` equal to 0 alongside the loss limit. Review evidence freshness and recovery separately. Even `meets-stated-criteria` leaves authorization with the identity owner.

`report --input` renders a saved comparison or check, including a recorded failure, without rerunning it or changing its verdict. Use `--format html --out NEW_PATH` for a confidential offline report. Comparisons and checks cannot produce a share copy.
