# Trust boundaries

The analyst's assessment, the disposable reference lab, and release publishing have different authority. There is no route from an assessment to an account mutation. The diagram shows allowed data flow, not services to start.

```mermaid
flowchart LR
  source["Owner-prepared local export"] --> intake["1. Import"]
  intake --> cli["Offline assessment"]
  cli --> scratch["2. Private scratch"]
  cli --> output["3. Private report"]
  output --> review["Disclosure review"]
  review --> share["Limited copy"]
  output --> viewer["4. Offline report viewer"]
  labBrowser["4. Separate lab browser profile"] -->|"Fixed local origin"| rp["5. Isolated reference RP"]
  controls["6. Operator test controls"] -->|"Disposable lab only"| rp
  repo["Reviewed source and synthetic fixtures"] --> publish["7. Gated publishing"]
  publish --> package["Approved CLI package"]
```

| Boundary | Misuse | Mitigation | Test owner and acceptance check | Residual risk |
| --- | --- | --- | --- | --- |
| 1. Import | A file contains private identifiers, remote references, or an unbounded record. | The owner minimizes exports locally. Validate schema, size, and coverage; never resolve network references. Leave sources unchanged. | Offline analyst: use synthetic malformed and partial inputs. Verify no outbound traffic or source edits; reject invalid input without a success result. | An in-scope pseudonym or small cohort can still identify someone. A valid export can omit accounts. |
| 2. Scratch | An interrupted join leaves readable account rows or a partial result that looks complete. | Use a private per-run directory and bounded storage. Clean up on normal exit. Publish only complete results; specify cleanup after interruption. | Identity engineer: interrupt a synthetic run. Check permissions, leftovers, source integrity, and absence of a completed artifact. | A crash, backup, or privileged local user can retain bytes. Deletion is not secure erasure. |
| 3. Output sharing | A total, complement, hidden row, or earlier release reveals a withheld group. | Default to a private report. Build a separate limited copy from permitted aggregates only. Remove revealing totals, rates, charts, links, and embedded data. Require disclosure review. | Security reviewer: inspect the entire artifact and compare plausible prior releases. A hidden value must not remain in markup or be recoverable by subtraction. | Recipients can combine releases or outside facts. A threshold does not guarantee anonymity. |
| 4. Browser | An offline report loads a remote resource, or lab activity uses an ordinary browser profile. | Keep reports self-contained with inert input text. Give the lab a separate disposable profile, fixed local origin, and test authenticator. | Security reviewer: check the offline report for requests and escaped text. Verify profile isolation and that private keys stay in the test authenticator. | Extensions, history, screenshots, and a compromised host remain outside the report's control. Deleting a profile does not prove a device credential was deleted. |
| 5. Reference RP | Creation starts without the holder's consent, overwrites the only usable passkey, or leads to retirement on an unproved replacement. | Explain the offer and obtain the account holder's explicit opt-in **before** opening the device prompt, even when coexistence is safe. Consent cannot override the only-path guard. Bind account, RP, operation, and proof. At retirement, recheck current policy and continuity and require a separate decision for the selected credential. | Identity engineer: choose “Do this later” on an otherwise eligible offer. Expect no device prompt and no change to any credential. Also test affirmative consent with an unsafe last path: defer creation. Pending or expired proof, a refused policy, or uncertain continuity must prevent routine retirement. | Virtual evidence does not establish physical-device behavior. Once a device prompt starts, the authenticator can change before a server commit. |
| 6. Test controls | A fixture control changes real state or becomes an authentication shortcut. | Separate operator controls from user routes and normal builds. Restrict them to the isolated harness, disposable state, and fixed synthetic accounts. | Identity engineer: verify normal user routes cannot invoke controls and operators cannot target another RP or real account. | A local operator can alter their own lab; outcomes from that lab are not independent production evidence. |
| 7. Publishing | A package ships private data, internal workspaces, or bytes other than those reviewed. | Only the CLI package may become public. Review a package allowlist, unpacked artifact, notices, provenance, and immutable tested revision. Require human approval and least-privilege publishing. | Release maintainer: install the reviewed package in a clean environment, inspect its contents, and compare its digest with the candidate. | Registry or maintainer compromise and redistribution remain possible. A code release does not approve organizational policy. |

The [Supabase pilot](pilots/supabase.md) adds a read-only source-side helper before import. Only that process handles the approved database public key and row IDs. It keeps the alias key and connection profile private, rejects scope and size mismatches, and publishes only validated metadata. The installed CLI cannot load the helper or contact the database. Limited source visibility does not establish completeness, and the helper cannot detect an RP change the source did not record.

## Privacy review

Assume that an approved export, saved report or explicit local filename can contain hostile data. The operator controls the files and disclosure. The product does not defend against an administrator or another process with the same user ID.

| Risk | Priority and control |
| --- | --- |
| A malformed import changes the budget, discloses a value or leaves partial output. | High impact and plausible with mixed sources. The [strict parser](../packages/adapters/src/contracts/json.ts) bounds structure and rejects invalid encoding. The [local file boundary](../packages/adapters/src/local-files.ts) checks ownership, file identity and safe publication. |
| A saved artifact claims evidence it did not measure. | High impact. The [saved result reader](../packages/cli/src/saved-report.ts) checks the schema, digest and totals before use. A digest does not prove who supplied the artifact. Pin trusted baselines outside submitted data. |
| A private aggregate becomes identifiable after sharing. | High impact with small populations or multiple releases. The [HTML renderer](../packages/cli/src/report-html.ts) omits private detail and withholds a breakdown if a positive cell is below the threshold. Review against prior releases. |
| Lab or browser data reaches another process or service. | High impact. The [lab server](../apps/reference-rp/src/server.ts) checks the fixed origin. [PostgreSQL](../apps/reference-rp/src/database.ts) uses its private Unix socket. The [offline HTML shell](../packages/cli/src/report-html-markup.ts) uses a restrictive content policy. No report requires a hosted viewer. |

Put private files on an approved local volume. Use encrypted storage when required. File removal does not erase backups, snapshots, swap, crash dumps or redirected output. Do not record browser traces or upload raw logs. If you use a coding agent, share only an approved summary. Local execution does not keep its transcript local.

See the [phase evidence](progress.md) for tests and their limits. [Decision owners](decisions.md) approve any production use and disclosure independently of the tool.
