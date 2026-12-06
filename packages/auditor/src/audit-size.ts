import type {
  AuditComponent,
  AuditOperation,
  AuditRoundTrip,
  AuditSizeLimit,
  AuditSizeObservation,
} from "@latchmap/core/audit-input";
import {
  compareAlias,
  evaluated,
  notApplicable,
  unresolved,
  type AuditCheck,
  type AuditContext,
  type CompiledRule,
  type Target,
} from "./audit-check.ts";
import type { AuditEvidence, AuditMissingReason } from "./public-result.ts";

// RFC 9964, section 5, table 1 and section 8.1.1. These are not envelope sizes.
const published = [
  { alg: -48, "raw-public-key": 1312, signature: 2420 },
  { alg: -49, "raw-public-key": 1952, signature: 3309 },
  { alg: -50, "raw-public-key": 2592, signature: 4627 },
] as const;
const sizeFacts = ["schema-limit", "size-observation"] as const;
function envelopeFor(component: AuditComponent, operation: AuditOperation) {
  switch (operation) {
    case "registration":
      return "registration-envelope";
    case "authentication":
      return "assertion-envelope";
    case "transport":
      return component.kind === "queue" ? "queue-payload" : "request-body";
    default:
      return undefined;
  }
}
const sizedOperations: ReadonlySet<AuditOperation> = new Set([
  "registration",
  "authentication",
  "persistence",
  "transport",
]);
type CapacityFact = AuditSizeLimit | AuditSizeObservation;
type PublishedSize = Extract<AuditEvidence, { kind: "published-size" }>;

function hasExactLength(observation: AuditSizeObservation): boolean {
  return (
    observation.bound === "measured" && observation.coverage === "complete"
  );
}

function sameVersion(
  component: AuditComponent,
  fact: CapacityFact | AuditRoundTrip,
): boolean {
  return (
    component.version !== null && component.version === fact.provenance.version
  );
}

function metric(fact: CapacityFact) {
  // The first four parts are closed sets. The last part is an operator alias.
  return `${fact.operation}_${fact.representation}_${fact.unit}_${fact.encoding}_${fact.field}`;
}

function knownMetric({ encoding, unit }: CapacityFact | AuditRoundTrip) {
  return (
    encoding !== "unknown" &&
    unit !== "unknown" &&
    ((encoding !== "binary" && encoding !== "cbor") || unit === "bytes")
  );
}

function exactStandard(
  { representation, encoding, unit }: AuditSizeLimit,
  algorithms: readonly number[],
  observations: readonly AuditSizeObservation[],
) {
  const sizes: PublishedSize[] = [];
  if (
    (representation !== "raw-public-key" && representation !== "signature") ||
    (encoding !== "binary" && encoding !== "base64url") ||
    unit === "unknown"
  )
    return sizes;
  for (const spec of published) {
    if (
      !algorithms.includes(spec.alg) &&
      !observations.some(
        ({ alg, specimen }) => alg === spec.alg && specimen !== "inert-padding",
      )
    )
      continue;
    const bytes = spec[representation];
    sizes.push({
      kind: "published-size",
      id: "RFC9964",
      alg: spec.alg,
      representation,
      encoding,
      unit,
      length: encoding === "binary" ? bytes : Math.ceil((4 * bytes) / 3),
    });
  }
  return sizes;
}

function selectLimit(entries: readonly AuditSizeLimit[]) {
  let latest: AuditSizeLimit | undefined;
  let preferNonSource = false;
  for (const limit of entries) {
    const fromSource = limit.provenance.kind === "static-source";
    if (preferNonSource && fromSource) continue;
    if (!fromSource && !preferNonSource) {
      preferNonSource = true;
      latest = undefined;
    }
    if (
      !latest ||
      limit.provenance.at > latest.provenance.at ||
      (limit.provenance.at === latest.provenance.at &&
        limit.provenance.kind === "observed")
    )
      latest = limit;
  }
  if (!latest) return { kind: "absent" } as const;
  let known: AuditSizeLimit | undefined;
  let unknown = false;
  for (const entry of entries) {
    if (
      (preferNonSource && entry.provenance.kind === "static-source") ||
      entry.provenance.at !== latest.provenance.at ||
      (latest.provenance.kind === "observed" &&
        entry.provenance.kind !== "observed")
    )
      continue;
    if (entry.limit === null) {
      unknown = true;
      continue;
    }
    if (
      known &&
      (entry.limit !== known.limit ||
        entry.boundary !== known.boundary ||
        (entry.constraint ?? "maximum") !== (known.constraint ?? "maximum"))
    )
      return { kind: "conflict" } as const;
    known ??= entry;
  }
  if (unknown || known?.limit == null) return { kind: "unknown" } as const;
  return { kind: "known", fact: known, limit: known.limit } as const;
}

function capacity(
  component: AuditComponent,
  condition: string,
  facts: CapacityFact[],
  algorithms: readonly number[],
): AuditCheck {
  const target: Target = {
    component: component.id,
    condition,
    requiredFacts: sizeFacts,
  };
  const ordered = facts.sort((a, b) => compareAlias(a.id, b.id));
  const scopedLimits: AuditSizeLimit[] = [];
  const observations: AuditSizeObservation[] = [];
  let hasLimit = false;
  let hasOtherVersion = false;
  for (const fact of ordered) {
    if (fact.kind === "schema-limit") {
      hasLimit = true;
      if (sameVersion(component, fact)) scopedLimits.push(fact);
    } else if (sameVersion(component, fact)) observations.push(fact);
    else hasOtherVersion = true;
  }
  const bound = selectLimit(scopedLimits);
  if (bound.kind === "absent")
    return unresolved(
      target,
      hasLimit
        ? "The limit does not identify the declared component version."
        : "This representation has no matching stated limit.",
      [hasLimit ? "size-scope-version-unknown" : "size-limit-absent"],
      ordered,
    );
  if (bound.kind === "conflict")
    return evaluated(
      target,
      "potential-finding",
      "medium",
      "Records for the same limit disagree at the selected version and time.",
      ordered,
      ["size-limit-conflict"],
    );
  if (bound.kind === "unknown")
    return unresolved(
      target,
      "The capacity is unknown for the selected representation.",
      ["size-limit-unknown"],
      ordered,
    );
  const { fact, limit } = bound;
  if (!knownMetric(fact))
    return unresolved(
      target,
      "The encoding or unit does not define a comparable size.",
      ["size-encoding-or-unit-unknown"],
      ordered,
    );
  const reference = exactStandard(fact, algorithms, observations);
  const evidence = reference.length ? [...ordered, ...reference] : ordered;
  const missing = new Set<AuditMissingReason>();
  if (fact.boundary === "unknown") missing.add("size-boundary-unknown");
  const staticLimit = fact.provenance.kind === "static-source";
  if (staticLimit) missing.add("static-limit-not-observed");
  if (hasOtherVersion && observations.length === 0 && reference.length === 0)
    missing.add("size-scope-version-unknown");
  const sizes: {
    oversize: number | null;
    undersize: number | null;
    fits: boolean;
  } = {
    oversize: null,
    undersize: null,
    fits: false,
  };
  function compare(length: number | null, exact: boolean) {
    if (length === null) missing.add("size-observation-unknown");
    else if (length > limit)
      sizes.oversize = Math.max(sizes.oversize ?? length, length);
    else if (!exact) missing.add("size-lower-bound-only");
    else if (fact.constraint === "fixed-width" && length < limit)
      sizes.undersize = Math.min(sizes.undersize ?? length, length);
    else sizes.fits = true;
  }
  for (const sample of observations)
    compare(sample.length, hasExactLength(sample));
  for (const size of reference) compare(size.length, true);
  const { oversize, undersize, fits } = sizes;
  if (oversize !== null || undersize !== null) {
    const reason =
      oversize !== null
        ? `A recorded or necessary length of ${oversize} ${fact.unit} exceeds the stated ${limit} ${fact.unit} limit.`
        : `A recorded or necessary length of ${undersize} ${fact.unit} is below the stated fixed width of ${limit} ${fact.unit}.`;
    return evaluated(
      target,
      fact.boundary === "inclusive" && !staticLimit
        ? "confirmed-finding"
        : "potential-finding",
      fact.boundary === "inclusive" && !staticLimit ? "high" : "medium",
      reason,
      evidence,
      [...missing],
    );
  }
  if (!fits && missing.size === 0) missing.add("size-observation-absent");
  if (missing.size > 0)
    return unresolved(
      target,
      "The size evidence does not establish fit at this boundary.",
      [...missing],
      evidence,
    );
  return evaluated(
    target,
    "pass",
    "high",
    `The evaluated exact lengths fit the stated ${limit} ${fact.unit} boundary in this representation.`,
    evidence,
  );
}

function roundTrip(
  component: AuditComponent,
  fact: AuditRoundTrip,
): AuditCheck {
  const target = {
    component: component.id,
    condition: `round-trip-${fact.id}`,
    requiredFacts: ["round-trip-observation"],
  } as const;
  const evidence = [fact];
  if (!sameVersion(component, fact))
    return unresolved(
      target,
      "The round trip does not identify the declared component version.",
      ["size-scope-version-unknown"],
      evidence,
    );
  const missing: AuditMissingReason[] = [];
  if (!knownMetric(fact)) missing.push("size-encoding-or-unit-unknown");
  if (
    fact.coverage !== "complete" ||
    fact.before === null ||
    fact.after === null ||
    fact.integrity === "unknown" ||
    fact.leadingZero === "not-tested"
  )
    missing.push("size-round-trip-unknown");
  const differentLengths =
    fact.before !== null && fact.after !== null && fact.before !== fact.after;
  if (
    fact.leadingZero === "lost" ||
    fact.integrity === "changed" ||
    (knownMetric(fact) && differentLengths)
  ) {
    const confirmed =
      fact.leadingZero === "lost" ||
      fact.integrity === "changed" ||
      fact.coverage === "complete";
    const reason =
      fact.leadingZero === "lost"
        ? "The recorded round trip lost a leading zero octet."
        : knownMetric(fact) && differentLengths
          ? `The recorded length changed from ${fact.before} to ${fact.after} ${fact.unit}. The record does not establish the cause.`
          : "The recorded round trip changed the value without establishing the cause.";
    return evaluated(
      target,
      confirmed ? "confirmed-finding" : "potential-finding",
      confirmed ? "high" : "medium",
      reason,
      evidence,
      missing,
    );
  }
  return missing.length
    ? unresolved(
        target,
        "The evidence does not establish length and byte preservation for this round trip.",
        missing,
        evidence,
      )
    : evaluated(
        target,
        "pass",
        "high",
        "The recorded round trip preserved this specimen in the stated representation.",
        evidence,
      );
}

function evaluate({ input: { environment, policy } }: AuditContext) {
  const { components, facts, rp } = environment;
  const checks: AuditCheck[] = [];
  if (components.length === 0)
    return {
      checks: [
        unresolved(
          {
            component: null,
            condition: "size-scope",
            requiredFacts: sizeFacts,
          },
          "The manifest identifies no components.",
          ["components-unknown"],
          [],
          "unknown",
        ),
      ],
    };
  const algorithms = policy?.document.rp === rp ? policy.document.targets : [];
  const results = new Map(
    components.map((component) => [
      component.id,
      {
        component,
        groups: new Map<string, CapacityFact[]>(),
        measuredEnvelopes: new Set<AuditOperation>(),
        sized: new Set<AuditOperation>(),
        checks: 0,
      },
    ]),
  );
  for (const fact of facts) {
    if (fact.kind === "configuration") continue;
    const result = results.get(fact.component);
    if (!result) continue;
    if (fact.kind === "round-trip-observation") {
      checks.push(roundTrip(result.component, fact));
      result.checks++;
      continue;
    }
    const key = metric(fact);
    const group = result.groups.get(key);
    if (group) group.push(fact);
    else result.groups.set(key, [fact]);
    result.sized.add(fact.operation);
    if (
      fact.representation === envelopeFor(result.component, fact.operation) &&
      fact.kind === "size-observation" &&
      hasExactLength(fact) &&
      fact.length !== null &&
      knownMetric(fact) &&
      sameVersion(result.component, fact)
    )
      result.measuredEnvelopes.add(fact.operation);
  }
  for (const {
    component,
    groups,
    sized,
    measuredEnvelopes,
    checks: count,
  } of results.values()) {
    for (const [key, group] of groups)
      checks.push(capacity(component, `capacity-${key}`, group, algorithms));
    let included = groups.size > 0 || count > 0;
    for (const operation of component.operations) {
      if (!sizedOperations.has(operation)) continue;
      included = true;
      if (!sized.has(operation))
        checks.push(
          unresolved(
            {
              component: component.id,
              condition: `limits-${operation}`,
              requiredFacts: sizeFacts,
            },
            "No size boundary or measurement is named for this operation.",
            ["size-limit-absent"],
          ),
        );
      const representation = envelopeFor(component, operation);
      if (representation && !measuredEnvelopes.has(operation))
        checks.push(
          unresolved(
            {
              component: component.id,
              condition: `envelope-${operation}`,
              requiredFacts: ["size-observation"],
            },
            `The complete ${representation} is unmeasured. A field length cannot establish its size.`,
            ["size-envelope-unmeasured"],
          ),
        );
    }
    if (!included || component.coverage !== "complete") {
      const target = {
        component: component.id,
        condition: "size-scope",
        requiredFacts: sizeFacts,
      };
      checks.push(
        component.coverage === "complete"
          ? notApplicable(
              target,
              "The complete component declaration names no operation with a size boundary.",
            )
          : unresolved(
              target,
              "The partial declaration does not establish the relevant size boundaries.",
              ["operations-unknown"],
              [],
              "unknown",
            ),
      );
    }
  }
  return { checks };
}

export const sizeAuditRule: CompiledRule = {
  revision: "1",
  severity: "high",
  ownerRole: "Storage or transport owner",
  remediation:
    "Change the actual limiting field or message boundary. Preserve opaque bytes and use the correct encoding and unit.",
  retest:
    "Repeat the full round trip at one unit below, exactly at, and one unit above the stated inclusive boundary. Check leading zeroes and the complete envelope separately.",
  limitation:
    "The audit compares scoped evidence and published lengths, not a live deployment. Inert padding tests size and storage only, not cryptographic support.",
  evaluate,
};
