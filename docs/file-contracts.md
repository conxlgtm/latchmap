# Public files and evidence

Every top-level file has a `kind` and a string `schemaVersion`. The current reader accepts exactly `1.0`. It rejects newer major and minor revisions without guessing or rewriting the input. A future 1.x reader must either support old bytes explicitly or convert a copy losslessly. A change in interpretation needs its own policy, registry, rule, model, event-order, or draw revision. Product versions do not select file readers.

The [v1 schemas](../schemas/v1/) are generated from the strict runtime decoders. Run `pnpm schemas:write` after changing one; `pnpm check:schemas` rejects stale exports. The header schema describes **only the header**: recognizing `kind` does not validate the body. This phase reads [inventory manifests](../fixtures/contracts/documents/valid-manifest.json) and [run receipts](../fixtures/contracts/documents/valid-receipt.json). Other names in the header vocabulary remain unsupported until their complete reader exists. Standalone schemas also describe evidence records, evidence reasons, and support states.

## Input and evidence

- Small contract documents use one UTF-8 JSON value, at most 2 MiB and 32 nested containers. No BOM, duplicate decoded keys, invalid Unicode, comments, or nonfinite numbers. A parser diagnostic reports a stable code and a JSON Pointer. An empty pointer means the document. It never includes a rejected property name or value.
- An alias is 1–96 ASCII letters, digits, underscores, or hyphens. It is case-sensitive; `01` and `1` differ. Keep RP and account aliases separate. Allowed syntax does not prove that a file is safe to share. Counts must be exact nonnegative safe integers in the original JSON: `1.000` means one, but `1.0000000000000001` is not a count. A COSE algorithm ID is a signed 32-bit integer. Never coerce strings.
- Times use UTC `Z`, seconds, and zero to three fractional digits. Decoding normalizes to three digits. Offsets, impossible dates, leap seconds, and excess precision fail. The portable schema checks syntax; the runtime also checks the calendar and chronology.
- Evidence records name one claim, subject, source, time, and scope. In each scope dimension, `null` means unknown and `{"state":"not-applicable"}` means the dimension does not apply. Neither is the string alias `not-applicable`. Observations require a physical, virtual-browser, software-protocol, server-only, or storage-only subtype. Other evidence classes require a null subtype. A high-confidence assumption is still an assumption. `complete`, `partial`, and `unknown` describe coverage. `supported`, `unsupported`, `unknown`, and `conflict` describe an operation, not an entire device.
- A manifest names each table file and its coverage. A complete table must have a file, even when it has no rows. Reject duplicate RP scopes. The account universe can remain unknown. A receipt records runtime, OS, build, timing, resource observations, raw artifact hashes, warnings, and a versioned command recipe. Input and output flags must refer to a hashed artifact in the corresponding role. Neither document authorizes an operation.

## Canonical bytes

Bounded payloads use UTF-8 [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) JSON. Object keys follow UTF-16 code-unit order. Alias sets use byte order; the reader sorts manifest scope aliases. Preserve order where it changes meaning, including command arguments and policy preferences. Normalize dates before hashing. Do not reorder arbitrary arrays or normalize Unicode text.

- Bounded payload: SHA-256 over `latchmap:payload:v1:<domain>` plus LF, canonical JSON, then LF.
- Normalized records: SHA-256 over `latchmap:records:v1:<domain>` plus LF, the canonical semantic header plus LF, then each canonical record plus LF in its declared order.
- A raw artifact hash covers the original file bytes with no prefix. Keep raw hashes and run measurements in the receipt. Do not include them in the semantic payload. A digest checks integrity against a trusted reference; it does not authenticate the source.

[Digest vectors](../fixtures/contracts/digest-vectors.json) pin the exact bytes and hashes. The [independent Python checker](../tools/reference-contract-digests.py) uses `rfc8785` 0.1.4 and `hashlib`. It checks the vectors without updating them. Independent Ajv tests run the exported draft 2020-12 schemas. Cross-field checks, such as a reversed receipt interval, still require the runtime reader.
