import type {
  AuditComponent,
  AuditConfigurationFact,
  AuditOperation,
} from "@latchmap/core/audit-input";
import { knownKeyRules } from "@latchmap/core/capabilities";
import {
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type {
  PolicyDocument,
  PolicyIncident,
  PolicyRevision,
} from "@latchmap/core/policy-types";
import { revisionAt } from "@latchmap/policy/actions";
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

type Key = AuditConfigurationFact["key"];
type ConfigValue = Exclude<AuditConfigurationFact["value"], null>;
type Evidence = Extract<AuditEvidence, { kind: "configuration" }>;

type Selection = {
  readonly value: ConfigValue | null;
  readonly complete: boolean;
  readonly observed: boolean;
  readonly evidence: readonly Evidence[];
  readonly gap?: AuditMissingReason;
  readonly conflict: boolean;
};

type Scope = {
  readonly component: AuditComponent;
  readonly operation: AuditOperation;
  readonly at: number;
  readonly records: ReadonlyMap<Key, AuditConfigurationFact[]> | undefined;
};

const configFacts = ["configuration", "observed-configuration"] as const;
const revisionFacts = ["policy-revision"] as const;
const configAndRevision = [...configFacts, ...revisionFacts] as const;
const historyFacts = ["policy-history-anchor"] as const;
const registration = ["registration"] as const;
const retirement = ["retirement"] as const;
const replacement = ["registration", "retirement"] as const;

function target(
  component: string | null,
  condition: string,
  requiredFacts: Target["requiredFacts"],
): Target {
  return { component, condition, requiredFacts };
}

function scoped(
  { input: { environment }, at }: AuditContext,
  operations: readonly AuditOperation[],
  condition: string,
  requiredFacts: Target["requiredFacts"],
  inspect: (scope: Scope) => AuditCheck[],
): AuditCheck[] {
  if (environment.components.length === 0)
    return [
      unresolved(
        target(null, condition, requiredFacts),
        "The manifest identifies no components.",
        ["components-unknown"],
        [],
        "unknown",
      ),
    ];
  type ConfigurationByKey = Map<Key, AuditConfigurationFact[]>;
  const records = new Map<string, Map<AuditOperation, ConfigurationByKey>>();
  if (requiredFacts.includes("configuration")) {
    const selected = new Map(
      environment.sources.map(({ id, component }) => [id, component]),
    );
    for (const fact of environment.facts) {
      if (fact.kind !== "configuration" || !operations.includes(fact.operation))
        continue;
      if (
        fact.provenance.kind === "static-source" &&
        selected.get(fact.provenance.source) !== fact.component
      )
        continue;
      let byOperation = records.get(fact.component);
      if (!byOperation) {
        byOperation = new Map();
        records.set(fact.component, byOperation);
      }
      let byKey = byOperation.get(fact.operation);
      if (!byKey) {
        byKey = new Map();
        byOperation.set(fact.operation, byKey);
      }
      const rows = byKey.get(fact.key);
      if (rows) rows.push(fact);
      else byKey.set(fact.key, [fact]);
    }
  }
  const checks: AuditCheck[] = [];
  for (const component of environment.components) {
    let relevant = false;
    for (const operation of operations) {
      if (!component.operations.includes(operation)) continue;
      relevant = true;
      checks.push(
        ...inspect({
          component,
          operation,
          at,
          records: records.get(component.id)?.get(operation),
        }),
      );
    }
    if (relevant) continue;
    const item = target(component.id, condition, requiredFacts);
    checks.push(
      component.coverage === "complete"
        ? notApplicable(
            item,
            "The complete component declaration lists no relevant operations.",
          )
        : unresolved(
            item,
            "The manifest does not establish whether this component has a relevant operation.",
            ["operations-unknown"],
            [],
            "unknown",
          ),
    );
  }
  return checks;
}

function comparable(key: Key, value: ConfigValue): string {
  if (typeof value === "boolean") return String(value);
  return key === "registration-offers"
    ? value.join(",")
    : [...value].sort((a, b) => a - b).join(",");
}

function select({ component, at, records }: Scope, key: Key): Selection {
  const rows = records?.get(key);
  if (!rows)
    return {
      value: null,
      complete: false,
      observed: false,
      evidence: [],
      gap: "configuration-absent",
      conflict: false,
    };

  // Historical records can support a concern, but never a current observation.
  let latest = -Infinity;
  const version = component.version;
  for (const { provenance } of rows) {
    const when = policyInstant(provenance.at);
    if (
      when <= at &&
      (version === null ||
        provenance.version === null ||
        provenance.version === version)
    ) {
      latest = Math.max(latest, when);
    }
  }
  const selected = Number.isFinite(latest);

  const groups = new Map<string, number>();
  const evidence: Evidence[] = [];
  let value: ConfigValue | null = null;
  let chosenGroup: number | null = null;
  let complete = false;
  let observed = false;
  let conflict = false;
  rows.sort((a, b) => compareAlias(a.id, b.id));
  for (const fact of rows) {
    const {
      source,
      at: time,
      kind: provenance,
      artifactDigest,
      span,
    } = fact.provenance;
    const factVersion = fact.provenance.version;
    if (
      selected &&
      (policyInstant(time) !== latest ||
        (version !== null && factVersion !== null && factVersion !== version))
    )
      continue;
    const groupKey = fact.value === null ? null : comparable(key, fact.value);
    const group = groupKey === null ? undefined : groups.get(groupKey);
    const valueGroup = groupKey === null ? null : (group ?? groups.size + 1);
    if (groupKey !== null && valueGroup !== null && group === undefined)
      groups.set(groupKey, valueGroup);
    evidence.push({
      kind: "configuration",
      id: fact.id,
      source,
      at: time,
      provenance,
      version: factVersion,
      artifactDigest,
      ...(span === undefined ? {} : { span }),
      coverage: fact.coverage,
      valueGroup,
    });
    if (!selected || fact.value === null) continue;
    const observation =
      latest === at &&
      version !== null &&
      factVersion === version &&
      provenance === "observed";
    if (observation && !observed) {
      // Compare the observed value to policy. Keep other records as evidence.
      observed = true;
      chosenGroup = null;
      value = null;
      complete = false;
      conflict = false;
    }
    if (observed !== observation) continue;
    conflict ||= chosenGroup !== null && chosenGroup !== valueGroup;
    chosenGroup ??= valueGroup;
    value ??= fact.value;
    complete ||= fact.coverage === "complete";
  }
  const gap =
    !selected || latest !== at
      ? "configuration-not-current"
      : value === null || conflict
        ? "configuration-value-unknown"
        : !observed
          ? "observed-configuration-absent"
          : undefined;
  return {
    value: conflict ? null : value,
    complete,
    observed: observed && !conflict,
    evidence,
    ...(gap === undefined ? {} : { gap }),
    conflict,
  };
}

function list(selection: Selection): readonly number[] | null {
  return typeof selection.value === "boolean" ? null : selection.value;
}

function collected(...selections: readonly Selection[]): AuditEvidence[] {
  const evidence: AuditEvidence[] = [];
  let offset = 0;
  for (const selection of selections) {
    let max = offset;
    for (const item of selection.evidence) {
      const valueGroup =
        item.valueGroup === null ? null : offset + item.valueGroup;
      if (valueGroup !== null) max = Math.max(max, valueGroup);
      evidence.push({ ...item, valueGroup });
    }
    offset = max;
  }
  return evidence;
}

function configCheck(
  item: Target,
  selections: readonly Selection[],
  result: "pass" | "finding" | "unknown",
  reason: string,
  policyEvidence: readonly AuditEvidence[] = [],
  forcePotential = false,
): AuditCheck {
  const evidence = collected(...selections);
  evidence.push(...policyEvidence);
  const missing = [
    ...new Set(selections.flatMap(({ gap }) => (gap ? [gap] : []))),
  ];
  const current = selections.every(({ observed }) => observed);
  if (selections.some(({ conflict }) => conflict))
    return evaluated(
      item,
      "potential-finding",
      "medium",
      "Configuration records disagree. They do not establish the current value.",
      evidence,
      missing,
    );
  if (result === "finding") {
    return current && !forcePotential
      ? evaluated(item, "confirmed-finding", "high", reason, evidence)
      : evaluated(
          item,
          "potential-finding",
          "medium",
          current
            ? reason
            : `${reason} The records do not establish the current value.`,
          evidence,
          missing,
        );
  }
  if (result === "unknown")
    return unresolved(
      item,
      reason,
      missing.length === 0 ? ["configuration-value-unknown"] : missing,
      evidence,
    );
  return current
    ? evaluated(item, "pass", "high", reason, evidence)
    : unresolved(
        item,
        "The records do not establish this configuration at the manifest time.",
        missing,
        evidence,
      );
}

function offerCount(scope: Scope): AuditCheck {
  const item = target(scope.component.id, "alternative-offers", configFacts);
  const offers = select(scope, "registration-offers");
  const ids = list(offers);
  if (!ids || (ids.length < 2 && !offers.complete))
    return configCheck(
      item,
      [offers],
      "unknown",
      "The records do not establish which alternative algorithms the request offers.",
    );
  if (ids.length === 0)
    return offers.observed
      ? notApplicable(
          item,
          "The observed list offers no algorithms.",
          collected(offers),
        )
      : configCheck(
          item,
          [offers],
          "unknown",
          "The records do not establish whether the current request offers any algorithms.",
        );
  return ids.length === 1
    ? configCheck(
        item,
        [offers],
        "finding",
        "The scoped registration list offers only one algorithm.",
      )
    : configCheck(
        item,
        [offers],
        "pass",
        "The scoped registration list offers more than one algorithm.",
      );
}

function mapping(scope: Scope, key: Key): AuditCheck[] {
  const item = target(scope.component.id, `mapping-${key}`, configFacts);
  const selection = select(scope, key);
  const ids = list(selection);
  const curveItem = target(scope.component.id, `curve-${key}`, configFacts);
  if (!ids)
    return [
      configCheck(
        item,
        [selection],
        "unknown",
        "The records do not identify the algorithm list.",
      ),
      configCheck(
        curveItem,
        [selection],
        "unknown",
        "The records do not establish whether the list includes a polymorphic EC2 algorithm.",
      ),
    ];
  const unmapped = ids.filter((id) => knownKeyRules[id] === undefined);
  let keyCheck: AuditCheck;
  if (unmapped.length !== 0) {
    unmapped.sort((a, b) => a - b);
    const examples = unmapped.slice(0, 4).join(", ");
    keyCheck = configCheck(
      item,
      [selection],
      "finding",
      `The local key rules do not map these listed IDs: ${examples}${unmapped.length > 4 ? ", and more" : ""}. This does not establish a lack of component support.`,
      [],
      true,
    );
  } else {
    keyCheck = selection.complete
      ? configCheck(
          item,
          [selection],
          "pass",
          "The listed IDs have local key rules.",
        )
      : configCheck(
          item,
          [selection],
          "unknown",
          "The records do not establish the complete algorithm list.",
        );
  }
  const polymorphic = ids.some((id) => {
    const rule = knownKeyRules[id];
    return rule?.type === "EC2" && rule.curve === undefined;
  });
  if (!polymorphic)
    return [
      keyCheck,
      selection.complete && selection.observed
        ? notApplicable(
            curveItem,
            "The observed list has no polymorphic EC2 algorithm known to the local key rules.",
            collected(selection),
          )
        : configCheck(
            curveItem,
            [selection],
            "unknown",
            "The records do not establish whether the current list includes a polymorphic EC2 algorithm.",
          ),
    ];
  const curve = select(scope, "ec2-curve-recorded");
  const inputs = [selection, curve];
  if (curve.value === false)
    return [
      keyCheck,
      configCheck(
        curveItem,
        inputs,
        "finding",
        "The scoped mapping lists a polymorphic EC2 algorithm but does not record its curve separately.",
      ),
    ];
  return [
    keyCheck,
    curve.value === true
      ? configCheck(
          curveItem,
          inputs,
          "pass",
          "The scoped mapping records the EC2 curve separately.",
        )
      : configCheck(
          curveItem,
          inputs,
          "unknown",
          "The algorithm ID alone does not identify the curve. No separate curve fact establishes the mapping.",
        ),
  ];
}

type PolicyBasis =
  | { readonly missing: AuditMissingReason; readonly reason: string }
  | {
      readonly document: PolicyDocument;
      readonly revision: PolicyRevision;
      readonly incidents: readonly PolicyIncident[];
      readonly evidence: readonly AuditEvidence[];
    };

function policyBasis({
  input: { environment, policy },
  at,
}: AuditContext): PolicyBasis {
  if (!policy)
    return { missing: "policy-absent", reason: "No policy was supplied." };
  if (policy.document.rp !== environment.rp)
    return {
      missing: "policy-rp-mismatch",
      reason: "The policy belongs to a different relying party.",
    };
  const revision = revisionAt(policy, at);
  if (!revision)
    return {
      missing: "policy-revision-absent",
      reason: "No policy revision is effective at the manifest time.",
    };
  const incidents = policy.document.incidents.filter(
    ({ effective }) => policyInstant(effective) <= at,
  );
  return {
    document: policy.document,
    revision,
    incidents,
    evidence: [
      {
        kind: "policy-revision",
        id: revision.id,
        effective: revision.effective,
      },
      ...incidents.map(({ id, effective }) => ({
        kind: "policy-incident" as const,
        id,
        effective,
      })),
    ],
  };
}

type EffectivePolicy = Exclude<PolicyBasis, { missing: string }>;

function distrusts(
  { revision, incidents }: EffectivePolicy,
  alg: number,
): boolean | null {
  if (revision.distrust.includes(alg)) return true;
  const key = {
    alg,
    type: null,
    curve: null,
    modulusBits: null,
    exponent: null,
  };
  let unresolved = false;
  for (const incident of incidents) {
    const membership = incidentMembership(incident.selector, key);
    if (membership === true) return true;
    if (membership === null) unresolved = true;
  }
  return unresolved ? null : false;
}

function allowsEnrollment(basis: EffectivePolicy, alg: number): boolean | null {
  const { document, revision } = basis;
  if (
    revision.mode !== "ordinary" ||
    !document.targets.includes(alg) ||
    !revision.register.includes(alg) ||
    revision.deprecatedForRegistration.includes(alg)
  )
    return false;
  const distrust = distrusts(basis, alg);
  return distrust === null ? null : !distrust;
}

function incidentGap(item: Target, evidence: readonly AuditEvidence[]) {
  return unresolved(
    item,
    "Algorithm IDs alone do not establish membership in an active incident scope.",
    ["incident-algorithm-membership-unknown"],
    evidence,
  );
}

function requestedVsAllowed(
  scope: Scope,
  offers: Selection,
  allowed: Selection,
): AuditCheck {
  const item = target(scope.component.id, "offer-allowlist", configFacts);
  const inputs = [offers, allowed];
  const requested = list(offers);
  const server = list(allowed);
  if (!requested || !server || !allowed.complete)
    return configCheck(
      item,
      inputs,
      "unknown",
      "The records do not establish the requested list and full registration allowlist.",
    );
  if (requested.some((id) => !server.includes(id)))
    return configCheck(
      item,
      inputs,
      "finding",
      "The scoped request offers an ID outside the registration allowlist.",
    );
  return offers.complete
    ? configCheck(
        item,
        inputs,
        "pass",
        "Each scoped offer appears in the registration allowlist. This does not show which key the server accepts.",
      )
    : configCheck(
        item,
        inputs,
        "unknown",
        "The records do not establish the complete ordered offer list.",
      );
}

function registrationPolicy(
  scope: Scope,
  basis: PolicyBasis,
  key: "registration-offers" | "registration-allowlist",
  selection: Selection,
): AuditCheck {
  const item = target(scope.component.id, `${key}-policy`, configAndRevision);
  if ("missing" in basis)
    return unresolved(
      item,
      basis.reason,
      [basis.missing],
      collected(selection),
    );
  const ids = list(selection);
  if (!ids)
    return configCheck(
      item,
      [selection],
      "unknown",
      "The records do not identify the algorithm list.",
      basis.evidence,
    );
  if (ids.some((id) => allowsEnrollment(basis, id) === false)) {
    const reason =
      basis.revision.mode !== "ordinary"
        ? "The scoped list is not empty, but the effective revision does not permit enrollment."
        : ids.some((id) =>
              basis.revision.deprecatedForRegistration.includes(id),
            )
          ? "The scoped list contains an ID that the effective revision deprecates for registration."
          : "The scoped list contains an ID outside the effective enrollment policy.";
    return configCheck(item, [selection], "finding", reason, basis.evidence);
  }
  if (ids.some((id) => allowsEnrollment(basis, id) === null))
    return incidentGap(item, [...collected(selection), ...basis.evidence]);
  return selection.complete
    ? configCheck(
        item,
        [selection],
        "pass",
        "The scoped list agrees with the effective enrollment policy's algorithm bounds.",
        basis.evidence,
      )
    : configCheck(
        item,
        [selection],
        "unknown",
        "The records do not establish the complete algorithm list.",
        basis.evidence,
      );
}

function fallback(
  scope: Scope,
  basis: PolicyBasis,
  offers: Selection,
  allowed: Selection,
): AuditCheck {
  const item = target(
    scope.component.id,
    "preferred-offer-fallback",
    configAndRevision,
  );
  const inputs = [offers, allowed];
  if ("missing" in basis)
    return unresolved(
      item,
      basis.reason,
      [basis.missing],
      collected(...inputs),
    );
  if (basis.revision.mode !== "ordinary")
    return notApplicable(
      item,
      "The effective revision freezes enrollment. The enrollment list checks still apply.",
      basis.evidence,
    );
  const requested = list(offers);
  const server = list(allowed);
  if (!requested || !server || !offers.complete || !allowed.complete)
    return configCheck(
      item,
      inputs,
      "unknown",
      "The records do not establish the ordered offers and complete registration allowlist.",
      basis.evidence,
    );
  const first = requested[0];
  if (first === undefined)
    return offers.observed
      ? notApplicable(item, "The observed list has no preferred offer.", [
          ...collected(offers),
          ...basis.evidence,
        ])
      : configCheck(
          item,
          [offers],
          "unknown",
          "The records do not establish whether the current request has a preferred offer.",
          basis.evidence,
        );
  let preferred: number | undefined;
  for (const id of basis.revision.register) {
    if (!requested.includes(id) || !server.includes(id)) continue;
    const eligible = allowsEnrollment(basis, id);
    if (eligible === null)
      return incidentGap(item, [...collected(...inputs), ...basis.evidence]);
    if (eligible) {
      preferred = id;
      break;
    }
  }
  if (preferred === undefined)
    return configCheck(
      item,
      inputs,
      "finding",
      "No requested ID appears in both the registration allowlist and the effective enrollment policy.",
      basis.evidence,
    );
  if (preferred !== first)
    return configCheck(
      item,
      inputs,
      "finding",
      "The first offer differs from the policy-preferred common ID. Registration may select a different ID.",
      basis.evidence,
      true,
    );
  return configCheck(
    item,
    inputs,
    "pass",
    "The first offer matches the policy-preferred common ID. The returned key remains unverified.",
    basis.evidence,
  );
}

const sharedControls = [
  [
    "lifecycle-tracked",
    "The scoped control does not track credential lifecycle state.",
  ],
  [
    "retry-ownership-bound",
    "The scoped control does not bind a retry to its owner.",
  ],
  [
    "pending-operations-rechecked",
    "The scoped control does not recheck pending operations.",
  ],
] as const;

const lifecycleControls = {
  registration: [
    [
      "separate-proof",
      "The scoped control does not require proof separate from registration.",
    ],
    ...sharedControls,
  ],
  retirement: [
    [
      "retirement-proof-required",
      "The scoped control does not require proof before retirement.",
    ],
    ...sharedControls,
  ],
} as const;

function lifecycle(scope: Scope): AuditCheck[] {
  if (scope.operation !== "registration" && scope.operation !== "retirement")
    return [];
  return lifecycleControls[scope.operation].map(([key, reason]) => {
    const item = target(
      scope.component.id,
      `${scope.operation}-${key}`,
      configFacts,
    );
    const control = select(scope, key);
    if (control.value === false)
      return configCheck(item, [control], "finding", reason);
    return control.value === true
      ? configCheck(
          item,
          [control],
          "pass",
          "The scoped configuration records this control as required.",
        )
      : configCheck(
          item,
          [control],
          "unknown",
          "The records do not establish whether this control is required.",
        );
  });
}

function policyHistory(
  { input: { environment, policy } }: AuditContext,
  basis: PolicyBasis,
): AuditCheck {
  const item = target(null, "history-anchor", historyFacts);
  if (!policy)
    return unresolved(item, "No policy was supplied.", ["policy-absent"]);
  if (policy.document.rp !== environment.rp)
    return unresolved(
      item,
      "The policy belongs to a different relying party.",
      ["policy-rp-mismatch"],
    );
  const evidence = "evidence" in basis ? basis.evidence : [];
  if (policy.continuity === "mismatch")
    return evaluated(
      item,
      "confirmed-finding",
      "high",
      "The compiled policy does not match the supplied history anchor.",
      evidence,
    );
  if (policy.continuity === "unverified")
    return unresolved(
      item,
      "No verified history anchor establishes policy continuity.",
      ["policy-history-unverified"],
      evidence,
    );
  return evaluated(
    item,
    "pass",
    "high",
    "The compiled policy verifies continuity against the supplied history anchor. This does not establish authority to act.",
    evidence,
  );
}

function routineRetirement(scope: Scope, basis: PolicyBasis): AuditCheck {
  const item = target(
    scope.component.id,
    "routine-retirement-plan",
    revisionFacts,
  );
  if ("missing" in basis)
    return unresolved(item, basis.reason, [basis.missing]);
  const { document, revision, evidence } = basis;
  const sources = document.sources.map((id) => distrusts(basis, id));
  const destinations = document.targets
    .filter((id) => revision.authenticate.includes(id))
    .map((id) => distrusts(basis, id));
  const gap =
    revision.retirement === "disabled"
      ? "The effective revision disables routine retirement."
      : revision.eligibleCohorts?.length === 0
        ? "The effective revision identifies no cohorts eligible for routine retirement."
        : sources.every((distrusted) => distrusted === true)
          ? "The effective policy leaves no source ID outside its active distrust."
          : destinations.every((distrusted) => distrusted === true)
            ? "The effective policy lists no target ID for authentication outside its active distrust."
            : undefined;
  if (gap) return evaluated(item, "confirmed-finding", "high", gap, evidence);
  if (!sources.includes(false) || !destinations.includes(false))
    return incidentGap(item, evidence);
  return evaluated(
    item,
    "pass",
    "high",
    "The effective revision lists routine retirement after proof. This does not establish that any account meets the retirement criteria.",
    evidence,
  );
}

export const policyAuditRules = {
  ALG: {
    revision: "1",
    severity: "medium",
    ownerRole: "Credential engineer",
    remediation:
      "Record the scoped algorithm lists and stored key parameters. Review unmapped IDs and single-algorithm dependencies.",
    retest:
      "Test a second ID in the same authorized lab scope. Check the returned ID and recorded key parameters.",
    limitation:
      "The local key rules are not a full registry or a test of component support.",
    evaluate(context) {
      return {
        checks: scoped(
          context,
          ["registration", "authentication"],
          "algorithm-scope",
          configFacts,
          (scope) =>
            scope.operation === "registration"
              ? [
                  offerCount(scope),
                  ...mapping(scope, "registration-offers"),
                  ...mapping(scope, "registration-allowlist"),
                ]
              : mapping(scope, "assertion-allowlist"),
        ),
      };
    },
  },
  REG: {
    revision: "1",
    severity: "medium",
    ownerRole: "Registration owner",
    remediation:
      "Align the ordered offers and registration allowlist with the effective enrollment policy.",
    retest:
      "In an authorized lab, check the returned ID and key parameters against the intended registration policy.",
    limitation:
      "List membership does not prove runtime support, acceptance, or authority to enroll.",
    evaluate(context) {
      const basis = policyBasis(context);
      return {
        checks: scoped(
          context,
          registration,
          "registration-scope",
          configAndRevision,
          (scope) => {
            const offers = select(scope, "registration-offers");
            const allowed = select(scope, "registration-allowlist");
            return [
              requestedVsAllowed(scope, offers, allowed),
              registrationPolicy(scope, basis, "registration-offers", offers),
              registrationPolicy(
                scope,
                basis,
                "registration-allowlist",
                allowed,
              ),
              fallback(scope, basis, offers, allowed),
            ];
          },
        ),
      };
    },
  },
  LIFE: {
    revision: "1",
    severity: "high",
    ownerRole: "Lifecycle owner",
    remediation:
      "Track lifecycle state, store proof separately, bind retry ownership, and recheck pending operations.",
    retest:
      "In an authorized lab, check the recorded state and proof after an interrupted registration or retirement.",
    limitation:
      "A configuration fact does not establish completed proof, valid consent, or a retirement decision.",
    evaluate(context) {
      return {
        checks: scoped(
          context,
          replacement,
          "lifecycle-scope",
          configFacts,
          lifecycle,
        ),
      };
    },
  },
  POL: {
    revision: "1",
    severity: "high",
    ownerRole: "Policy owner",
    remediation:
      "Supply the reviewed policy revision and its history anchor. Check that the routine retirement plan requires proof.",
    retest:
      "Check the selected revision immediately before and at the effective time. Compare the history anchor separately.",
    limitation:
      "This audit assesses the declared timeline and routine plan. It does not authorize an operation or assess emergency response.",
    evaluate(context) {
      const basis = policyBasis(context);
      const item = target(null, "effective-revision", revisionFacts);
      const revision =
        "missing" in basis
          ? unresolved(item, basis.reason, [basis.missing])
          : evaluated(
              item,
              "pass",
              "high",
              "The policy has an effective revision at the manifest time.",
              basis.evidence,
            );
      return {
        checks: [
          revision,
          policyHistory(context, basis),
          ...scoped(
            context,
            retirement,
            "retirement-scope",
            revisionFacts,
            (scope) => [routineRetirement(scope, basis)],
          ),
        ],
      };
    },
  },
} satisfies Readonly<Record<"ALG" | "REG" | "LIFE" | "POL", CompiledRule>>;
