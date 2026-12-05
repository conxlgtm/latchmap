# Design decision: LM-D1

**LM-D1 passed technical design review.** The [human reading check](#human-reading-check) is a separate gate. [Figma decision](https://www.figma.com/design/t46GpPjXZBug0WqdNyZSX4/LatchMap?node-id=23-716) · [Review index and annotations](https://www.figma.com/design/t46GpPjXZBug0WqdNyZSX4/LatchMap?node-id=7-564) · [Live prototype](https://www.figma.com/proto/t46GpPjXZBug0WqdNyZSX4/LatchMap?node-id=5-2&scaling=scale-down).

The implementing assistant recorded the design decision at the project owner's request. LetterReader independently reviewed reading, comparison, print, and disclosure. StateReviewer independently reviewed implementation rules, evidence, and identity. Both are AI reviewers. This was not a human usability study or a product, security, or deployment sign-off.

| Review | Result on the prototype |
| --- | --- |
| Read the answer | The AI reader found the UTC cutoff, four outcomes, and the action for identity operations. It distinguished provider passkey counts from account coverage and understood the report changes no accounts. |
| Compare and check | Planned and emergency views name their basis. A forecast is not observed access. A failed check now remains failed on round trips to comparison and evidence; the immediate preview keeps its own policy and recipe. |
| Review the evidence | The reviewer traced the storage blocker to a specific field limit and retest. Missing, conflicting, virtual, and physical evidence keep distinct meanings. |
| Print and share | Reviewed all three pages at Letter and A4. The limited-share specimen contains neither private counts nor a return link to private evidence. It warns about comparison across releases. |
| Follow the lab | Walked through defer, interrupted response, status lookup, resume, wrong key, proof, expiry, retest, keep, and confirmed retirement. Expiry now preserves the last successful test time; a successful retest updates only its own history. |
| Inspect access | Reviewed narrow screens, long labels, 200% text, contrast, button targets, and reading and keyboard order. The prototype specifies control names and focus. Test native semantics with assistive technology on the built surfaces. |

**Revision identity.** The Figma link opens the editable file. The Figma API did not support saving a named history version. LM-D1 therefore identifies the reviewed canvas by its semantic SHA-256 fingerprint, not a Figma version ID. It covers the ordered node trees on Report, Lab, Review, and Library: text, layout, visible state, styles and bindings on nodes, components, annotations, reactions, and named flow starts.

```text
7cceaedff6e8f6506625725cd5fcf4045abb5a5a8f965fc9a50f3deffa4dcdd0
```

Repeat the affected review after any change. The prototype uses synthetic data throughout. It does not establish runtime behavior, release readiness, device support, or permission to share a report.

## Human reading check

**Status: not run.** No eligible reader's first-hand answers were supplied for CR-1. This is not a failed reading. Phase 2 remains on hold; the AI reviews cannot replace this check.

Give an eligible reader only the [CR-1 reading packet](evidence/reading/README.md). These are full-length PNG exports of the R01 and R02 desktop reading surfaces, not links to the mutable canvas. The reading columns retain all source text and positions. The exports freeze the reading task only, not prototype interactions.

| Frozen file | Figma source | Size in pixels | SHA-256 of the PNG bytes |
| --- | --- | --- | --- |
| [R01](evidence/reading/r01.png) | `5:2` | 1440 × 2630 | `5fa169ba39c954fb13d5a0f324de1928783aaf3cc417a215e7e6a8aef70d639a` |
| [R02](evidence/reading/r02.png) | `6:3598` | 1440 × 1579 | `be62e8db0c73a2e2f28e077917a76689ccb184950e8579abd63ae37669b2620f` |

**Facilitator only.** Accept the reader's own words. They must find the cutoff (February 1, 2027, 00:00 UTC), identify who needs recovery, and distinguish missing evidence from having no eligible method. They must recognize that the preview changes no accounts. In the provider report they must distinguish a reported zero passkeys from an unknown account impact.

With consent, record the packet ID, the date, the anonymous reader's first answers, whether they had prior exposure or help, and the result for each criterion. Retain any missed item. If a design change is needed, issue a new packet and repeat with an unbriefed reader. Do not publish personal information.
