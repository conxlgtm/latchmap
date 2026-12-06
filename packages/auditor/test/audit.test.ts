import {
  AuditEvaluationError,
  runAudit,
  type AuditInput,
} from "@latchmap/auditor/audit";
import type {
  AuditComponent,
  AuditConfigurationFact,
  AuditEnvironment,
  AuditOperation,
  AuditRuleConfiguration,
} from "@latchmap/core/audit-input";
import type {
  CapabilityEntry,
  CapabilityScope,
} from "@latchmap/core/capabilities";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { expect, test } from "vitest";

const asOf = "2026-12-01T00:00:00.000Z";
const later = "2026-12-02T00:00:00.000Z";
const before = "2026-12-01T23:59:59.999Z";
const environment: AuditEnvironment = {
  kind: "environment",
  schemaVersion: "1.0",
  id: "integration",
  rp: "store",
  asOf,
  components: [],
  sources: [],
  facts: [],
};
const ruleConfiguration: AuditRuleConfiguration = {
  kind: "rule-configuration",
  schemaVersion: "1.0",
  rules: [],
  exclusions: [],
  waivers: [],
};

function component(
  id: string,
  ...operations: AuditOperation[]
): AuditComponent {
  return {
    id,
    kind: "application",
    version: "1",
    operations,
    coverage: "complete",
  };
}

function fact(
  id: string,
  component: string,
  value: readonly number[] | null,
  kind: AuditConfigurationFact["provenance"]["kind"] = "declared",
  version: string | null = "1",
) {
  return {
    kind: "configuration",
    id,
    component,
    operation: "registration",
    key: "registration-offers",
    value,
    coverage: "partial",
    provenance: {
      source: `${id}-source`,
      at: asOf,
      kind,
      version,
      artifactDigest: null,
    },
  } as const satisfies AuditConfigurationFact;
}

function report(input: Partial<AuditInput> = {}) {
  return runAudit({ environment, gateAt: asOf, ...input });
}

const conflictingEnvironment = {
  ...environment,
  components: [component("auth", "registration")],
  sources: [
    { id: "a-source", component: "auth", language: "typescript" },
  ] as const,
  facts: [
    fact("b", "auth", [-7, -48], "observed"),
    fact("a", "auth", [-48, -7], "static-source"),
  ],
};

const policy: CompiledPolicy = {
  document: {
    kind: "policy",
    schemaVersion: "1.0",
    rp: environment.rp,
    sources: [-7],
    targets: [-48],
    profiles: [],
    revisions: [
      {
        id: "current",
        effective: asOf,
        mode: "ordinary",
        register: [-7],
        authenticate: [-7],
        deprecatedForRegistration: [],
        distrust: [],
        restrictions: [],
        eligibleCohorts: null,
        retirement: "disabled",
      },
      {
        id: "future",
        effective: later,
        mode: "ordinary",
        register: [-7, -48],
        authenticate: [-7, -48],
        deprecatedForRegistration: [],
        distrust: [],
        restrictions: [],
        eligibleCohorts: null,
        retirement: "disabled",
      },
    ],
    incidents: [],
  },
  policyDigest: "0".repeat(64),
  head: null,
  continuity: "unverified",
  branch: "prospective",
  fork: null,
};

const capabilityScope: CapabilityScope = {
  environment: environment.id,
  browser: null,
  browserBuild: null,
  os: null,
  osBuild: null,
  provider: null,
  authenticator: null,
  firmware: null,
  transport: null,
  uv: null,
  discoverability: null,
  assertionMode: null,
  backupRequirement: null,
  verifier: null,
  verifierBuild: null,
};
const capability: CapabilityEntry = {
  id: "cap-b",
  class: "observed",
  subtype: "server-only",
  source: "local-test",
  at: asOf,
  expiresAt: null,
  confidence: "medium",
  rationale: "Not report text.",
  outcome: "negative",
  reason: "definitive-unsupported",
  steps: [],
  supersedes: null,
  alg: -48,
  lane: "server-only",
  scope: capabilityScope,
  key: null,
  operation: "verify-registration",
  peer: null,
};

const inventory = {
  rp: environment.rp,
  asOf,
  included: 5,
  declared: 7,
  omitted: 2,
  coverage: "partial",
} as const;

test("rule, scope, and evidence order do not depend on input order", () => {
  const components = [
    component("z", "registration"),
    component("a", "registration", "authentication"),
  ];
  const facts = [
    fact("z-one", "z", [-7]),
    ...conflictingEnvironment.facts.map((record) => ({
      ...record,
      component: "a",
    })),
  ];
  const capabilities = [capability, { ...capability, id: "cap-a" }];
  const sources = [
    { id: "a-source", component: "a", language: "typescript" },
  ] as const;
  const result = report({
    environment: { ...environment, components, facts, sources },
    policy,
    capabilities,
  });
  expect(result).toEqual(
    report({
      environment: {
        ...environment,
        sources,
        components: components.toReversed().map((entry) => ({
          ...entry,
          operations: entry.operations.toReversed(),
        })),
        facts: facts.toReversed(),
      },
      policy,
      capabilities: capabilities.toReversed(),
    }),
  );
  expect(
    result.outcomes
      .filter(({ rule }) => rule.startsWith("DATA-"))
      .map(({ rule, component, condition }) => [rule, component, condition]),
  ).toEqual([
    ["DATA-ARTIFACTS", null, "scoped-artifacts"],
    ["DATA-CONFIG", "a", "configuration_authentication"],
    ["DATA-CONFIG", "a", "configuration_registration_registration-offers"],
    ["DATA-CONFIG", "z", "configuration_registration_registration-offers"],
    ["DATA-ROSTER", null, "omitted-roster-accounts"],
    ["DATA-SOURCE", "a", "source-pattern-verifier-allowlist-a-source"],
    ["DATA-SOURCE", "a", "source-pattern-webauthn-offers-a-source"],
  ]);
  expect(result.outcomes[0]?.evidence.map(({ id }) => id)).toEqual([
    "current",
    "cap-a",
    "cap-b",
  ]);
});

test("source conditions distinguish a file alias from a pattern on a shorter alias", () => {
  const result = report({
    environment: {
      ...environment,
      components: [component("a", "authentication")],
      sources: [
        { id: "app-length-guard", component: "a", language: "typescript" },
        {
          id: "app",
          component: "a",
          language: "typescript",
          patterns: ["length-guard"],
        },
      ],
    },
  });
  expect(
    result.outcomes
      .filter(({ rule }) => rule === "DATA-SOURCE")
      .map(({ condition, status }) => [condition, status]),
  ).toEqual([
    ["source-file-app-length-guard", "not-applicable"],
    ["source-pattern-length-guard-app", "not-evaluated"],
  ]);
});

test("missing artifacts, configuration scope, and roster stay unresolved", () => {
  const result = report();
  const data = result.outcomes.filter(({ rule }) => rule.startsWith("DATA-"));
  expect(data.map(({ applicability }) => applicability)).toEqual([
    "applicable",
    "unknown",
    "applicable",
    "not-applicable",
  ]);
  expect(
    data.map(({ status, missingReasons }) => [status, missingReasons]),
  ).toEqual([
    ["not-evaluated", ["policy-absent", "capabilities-absent"]],
    ["not-evaluated", ["components-unknown"]],
    ["not-evaluated", ["inventory-absent"]],
    ["not-applicable", []],
  ]);
  expect(result.coverage.byRule).toMatchObject({
    "DATA-ARTIFACTS": { evaluated: 0, applicableOrUnresolved: 1 },
    "DATA-CONFIG": { evaluated: 0, applicableOrUnresolved: 1 },
    "DATA-ROSTER": { evaluated: 0, applicableOrUnresolved: 1 },
    "DATA-SOURCE": {
      evaluated: 0,
      applicableOrUnresolved: 0,
      notApplicable: 1,
    },
  });
  expect(result.population).toBeUndefined();
});

test("artifact presence does not count records outside the RP, environment, or snapshot", () => {
  const expired = {
    ...capability,
    at: "2026-11-30T00:00:00.000Z",
    expiresAt: asOf,
  };
  const otherScope = {
    ...capability,
    scope: { ...capability.scope, environment: "other" },
  };
  const otherPolicy = {
    ...policy,
    document: { ...policy.document, rp: "other" },
  };
  expect(
    report({ policy: otherPolicy, capabilities: [otherScope] }).outcomes[0]
      ?.missingReasons,
  ).toEqual(["policy-rp-mismatch", "capability-scope-mismatch"]);
  expect(
    report({
      policy,
      capabilities: [expired, { ...capability, id: "future", at: later }],
      gateAt: later,
    }).outcomes[0],
  ).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["capability-outside-snapshot"],
    evidence: [{ id: "current" }],
  });
  expect(
    report({ policy, capabilities: [capability] }).outcomes[0]?.status,
  ).toBe("pass");
});

test("a conflict retains both sides without claiming deployed certainty", () => {
  const result = report({ environment: conflictingEnvironment });
  expect(result.outcomes[1]).toMatchObject({
    status: "potential-finding",
    evidence: [
      {
        id: "a",
        source: "a-source",
        provenance: "static-source",
        version: "1",
        valueGroup: 1,
      },
      {
        id: "b",
        source: "b-source",
        provenance: "observed",
        version: "1",
        valueGroup: 2,
      },
    ],
  });
  const compareObserved = (version: string, at = asOf) => {
    const second = fact("b", "auth", [-7], "observed", version);
    return report({
      environment: {
        ...conflictingEnvironment,
        facts: [
          fact("a", "auth", [-48], "observed"),
          { ...second, provenance: { ...second.provenance, at } },
        ],
      },
    }).outcomes[1]?.status;
  };
  expect(compareObserved("1")).toBe("confirmed-finding");
  expect(compareObserved("2")).toBe("potential-finding");
  expect(compareObserved("1", "2026-11-30T00:00:00.000Z")).toBe(
    "potential-finding",
  );
});

test("a finding does not erase a separate unknown configuration value", () => {
  const result = report({
    environment: {
      ...conflictingEnvironment,
      facts: [...conflictingEnvironment.facts, fact("c", "auth", null)],
    },
    policy,
    capabilities: [capability],
    inventory: {
      ...inventory,
      declared: inventory.included,
      omitted: 0,
      coverage: "complete",
    },
  });
  expect(result.coverage.byRule["DATA-CONFIG"].evaluated).toBe(1);
  expect(result.outcomes[1]).toMatchObject({
    status: "potential-finding",
    missingReasons: ["configuration-value-unknown"],
  });
  expect(result.disposition.evidence).toBe("partial");
});

test("the comparison separates operations and treats allowlists as sets", () => {
  const result = report({
    environment: {
      ...environment,
      components: [component("auth", "registration", "authentication")],
      facts: [
        { ...fact("a", "auth", [-7, -48]), key: "registration-allowlist" },
        { ...fact("b", "auth", [-48, -7]), key: "registration-allowlist" },
        {
          ...fact("c", "auth", [-7]),
          operation: "authentication",
          key: "registration-allowlist",
        },
      ],
    },
  });
  expect(
    result.outcomes
      .slice(1, 3)
      .map(({ status, missingReasons }) => [status, missingReasons]),
  ).toEqual([
    ["not-evaluated", ["configuration-comparison-absent"]],
    ["pass", []],
  ]);
});

test("an observed unknown value does not satisfy the observed evidence requirement", () => {
  const result = report({
    configuration: {
      ...ruleConfiguration,
      rules: [{ id: "DATA-CONFIG", requireObserved: true }],
    },
    environment: {
      ...conflictingEnvironment,
      facts: [
        fact("a", "auth", [-48]),
        fact("b", "auth", [-7]),
        fact("c", "auth", null, "observed"),
      ],
    },
  });
  expect(result.outcomes[1]).toMatchObject({
    status: "not-evaluated",
    requiredFacts: ["configuration", "observed-configuration"],
    missingReasons: [
      "configuration-value-unknown",
      "observed-configuration-absent",
    ],
    evidence: [
      { id: "a", valueGroup: 1 },
      { id: "b", valueGroup: 2 },
      { id: "c", valueGroup: null },
    ],
  });
  expect(result.coverage.byRule["DATA-CONFIG"].evaluated).toBe(0);
});

const waiverScope = {
  rule: "DATA-CONFIG",
  revision: "1",
  rp: environment.rp,
  component: "auth",
} as const;
const waiver = {
  ...waiverScope,
  environment: environment.id,
  id: "conflict-waiver",
  condition: "configuration_registration_registration-offers",
  owner: "owner",
  issue: "issue-1",
  reason: "private-waiver-text",
  expiresAt: later,
} as const;

test("a waiver annotates the raw finding and expires at the exact gate instant", () => {
  const configuration = {
    ...ruleConfiguration,
    waivers: [
      waiver,
      { ...waiver, id: "other-env", environment: "other" },
      { ...waiver, id: "other-rp", rp: "other" },
    ],
  };
  for (const [gateAt, state] of [
    [before, "active"],
    [later, "expired"],
    ["2026-12-03T00:00:00.000Z", "expired"],
  ] as const) {
    const result = report({
      environment: conflictingEnvironment,
      configuration,
      gateAt,
    });
    expect(result.outcomes[1]).toMatchObject({
      status: "potential-finding",
      waiver: {
        id: waiver.id,
        state,
        owner: waiver.owner,
        issue: waiver.issue,
      },
    });
    expect(result.expiredWaivers.map(({ id }) => id)).toEqual(
      state === "expired" ? [waiver.id] : [],
    );
    expect(result.coverage.byRule["DATA-CONFIG"].evaluated).toBe(1);
    expect(JSON.stringify(result)).not.toContain(waiver.reason);
  }
});

test("a readiness waiver applies only to its rule and keeps the confirmed finding", () => {
  const configuration: AuditRuleConfiguration = {
    ...ruleConfiguration,
    waivers: [
      {
        ...waiver,
        rule: "ALG",
        condition: "alternative-offers",
        component: "auth",
      },
      {
        ...waiver,
        id: "wrong-rule",
        rule: "LIFE",
        condition: "alternative-offers",
        component: "auth",
      },
    ],
  };
  const result = report({
    configuration,
    gateAt: before,
    environment: {
      ...conflictingEnvironment,
      facts: [
        {
          ...fact("singleton", "auth", [-7], "observed"),
          coverage: "complete",
        },
      ],
    },
  });
  expect(
    result.outcomes.find(
      ({ rule, condition }) =>
        rule === "ALG" && condition === "alternative-offers",
    ),
  ).toMatchObject({
    status: "confirmed-finding",
    waiver: { id: waiver.id, state: "active" },
  });
});

test("coverage distinguishes excluded checks from unknown and inapplicable checks", () => {
  const result = report({
    environment: {
      ...conflictingEnvironment,
      components: [
        ...conflictingEnvironment.components,
        component("closed"),
        { ...component("unknown"), coverage: "unknown" },
      ],
    },
    configuration: {
      ...ruleConfiguration,
      exclusions: [{ ...waiverScope, reason: "excluded only for auth" }],
      waivers: [waiver],
    },
    gateAt: later,
  });
  expect(
    result.outcomes
      .slice(1, 4)
      .map(({ disposition, evidence, waiver }) => [
        disposition,
        evidence,
        waiver,
      ]),
  ).toEqual([
    ["excluded", [], null],
    ["not-applicable", [], null],
    ["unresolved", [], null],
  ]);
  expect(result.expiredWaivers.map(({ id }) => id)).toEqual([waiver.id]);
  expect(result.coverage.byRule["DATA-CONFIG"]).toEqual({
    evaluated: 0,
    applicableOrUnresolved: 1,
    excluded: 1,
    notApplicable: 1,
  });
  expect(result.coverage.global).toMatchObject({ excluded: 1 });
  expect(result.disposition.evidence).toBe("partial");
});

test("roster thresholds use only known, scoped roster counts", () => {
  const configuration = {
    ...ruleConfiguration,
    rules: [{ id: "DATA-ROSTER", maxOmittedAccounts: 2 }],
  } as const;
  const scoped: Partial<AuditInput> = {
    environment: { ...environment, components: [component("closed")] },
    policy,
    capabilities: [capability],
    configuration,
  };
  const roster = (result: ReturnType<typeof report>) =>
    result.outcomes.find(({ rule }) => rule === "DATA-ROSTER");
  const pass = report({ ...scoped, inventory });
  expect(pass.population).toEqual(inventory);
  expect(roster(pass)?.status).toBe("pass");
  expect(pass.disposition.evidence).toBe("partial");
  const covered = {
    ...inventory,
    declared: inventory.included,
    omitted: 0,
    coverage: "complete",
  } as const;
  const completeRoster = report({ ...scoped, inventory: covered });
  expect(completeRoster.population).toEqual(covered);
  expect(roster(completeRoster)?.status).toBe("pass");
  expect(completeRoster.disposition.evidence).toBe("partial");
  expect(
    report({ ...scoped, inventory: { ...inventory, coverage: "complete" } })
      .disposition.evidence,
  ).toBe("partial");
  expect(roster(report({ inventory }))?.status).toBe("confirmed-finding");
  expect(
    roster(
      report({
        inventory: { ...inventory, declared: null, omitted: null },
        configuration,
      }),
    )?.missingReasons,
  ).toEqual(["roster-omitted-count-unknown"]);
  expect(
    report({ inventory: { ...inventory, rp: "other" } }).population,
  ).toBeUndefined();
  expect(
    roster(
      report({
        inventory: { ...inventory, asOf: later },
        gateAt: later,
      }),
    )?.missingReasons,
  ).toEqual(["inventory-snapshot-mismatch"]);
});

test("an evaluator exception fails the whole audit with safe rule metadata", () => {
  const failingEnvironment = {
    ...environment,
    components: conflictingEnvironment.components,
    get facts(): AuditEnvironment["facts"] {
      throw new Error("/private/location");
    },
  };
  try {
    report({ environment: failingEnvironment });
    expect.unreachable("Evaluator errors must stop the audit.");
  } catch (error) {
    expect(error).toBeInstanceOf(AuditEvaluationError);
    expect(error).toMatchObject({
      code: "AUDIT_EVALUATION_FAILED",
      rule: "DATA-CONFIG",
      revision: "1",
      message: "Could not evaluate audit rule DATA-CONFIG.",
    });
    expect(error).not.toHaveProperty("cause");
  }
});
