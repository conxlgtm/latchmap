import { runAudit } from "@latchmap/auditor/audit";
import type {
  AuditComponent,
  AuditConfigurationFact,
  AuditOperation,
} from "@latchmap/core/audit-input";
import type {
  CompiledPolicy,
  PolicyRevision,
} from "@latchmap/core/policy-types";
import { expect, test } from "vitest";

const asOf = "2026-12-03T00:00:00.000Z";
const before = "2026-12-02T23:59:59.999Z";
const gateAt = "2026-12-04T00:00:00.000Z";
const component = {
  id: "auth",
  kind: "application",
  version: "1",
  coverage: "complete",
  operations: ["registration", "authentication", "retirement"],
} as const satisfies AuditComponent;
const revision: PolicyRevision = {
  id: "planned",
  effective: "2026-12-01T00:00:00.000Z",
  mode: "ordinary",
  register: [-9, -257, -48],
  authenticate: [-7, -9, -257, -48],
  deprecatedForRegistration: [],
  distrust: [],
  restrictions: [],
  eligibleCohorts: null,
  retirement: "after-proof",
};
const planned: CompiledPolicy = {
  document: {
    kind: "policy",
    schemaVersion: "1.0",
    rp: "shop",
    sources: [-7],
    targets: [-9, -257, -48],
    profiles: [],
    revisions: [revision],
    incidents: [],
  },
  policyDigest: "0".repeat(64),
  head: null,
  continuity: "verified",
  branch: "prospective",
  fork: null,
};

function policy(...revisions: PolicyRevision[]): CompiledPolicy {
  return { ...planned, document: { ...planned.document, revisions } };
}

type KeyValue<Fact = AuditConfigurationFact> =
  Fact extends AuditConfigurationFact ? Pick<Fact, "key" | "value"> : never;

function fact(
  fields: KeyValue,
  options: Partial<
    Pick<AuditConfigurationFact, "id" | "component" | "operation" | "coverage">
  > = {},
  provenance: Partial<AuditConfigurationFact["provenance"]> = {},
): AuditConfigurationFact {
  return {
    kind: "configuration",
    id: fields.key,
    component: component.id,
    operation: "registration",
    coverage: "complete",
    ...options,
    ...fields,
    provenance: {
      source: "synthetic-capture",
      at: asOf,
      kind: "observed",
      version: component.version,
      artifactDigest: null,
      ...provenance,
    },
  };
}

type Rule = "ALG" | "REG" | "LIFE" | "POL" | "DATA-CONFIG";
function inspect(
  facts: readonly AuditConfigurationFact[],
  options: {
    readonly policy?: CompiledPolicy;
    readonly components?: readonly AuditComponent[];
    readonly asOf?: string;
  } = {},
) {
  const report = runAudit({
    environment: {
      kind: "environment",
      schemaVersion: "1.0",
      id: "synthetic",
      rp: "shop",
      asOf: options.asOf ?? asOf,
      components: options.components ?? [component],
      facts,
      sources: [
        { id: "synthetic-source", component: "auth", language: "typescript" },
      ],
    },
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    gateAt,
  });
  return (rule: Rule, condition: string) =>
    report.outcomes.find(
      (outcome) => outcome.rule === rule && outcome.condition === condition,
    );
}

const offers = (value: readonly number[] | null) =>
  fact({ key: "registration-offers", value });
const allowlist = (value: readonly number[]) =>
  fact({ key: "registration-allowlist", value });

test("ALG distinguishes a complete singleton from a partially recorded request", () => {
  const singleton = offers([-9]);
  expect(inspect([singleton])("ALG", "alternative-offers")).toMatchObject({
    component: "auth",
    status: "confirmed-finding",
    evidence: [{ id: "registration-offers", provenance: "observed", at: asOf }],
  });
  expect(
    inspect([offers([-9, -257])])("ALG", "alternative-offers")?.status,
  ).toBe("pass");
  expect(
    inspect([{ ...singleton, coverage: "partial" }])(
      "ALG",
      "alternative-offers",
    ),
  ).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["configuration-value-unknown"],
  });
  const observedPartial = { ...singleton, coverage: "partial" } as const;
  const declaredComplete = {
    ...singleton,
    id: "declared-offers",
    provenance: { ...singleton.provenance, kind: "declared" as const },
  };
  expect(
    inspect([observedPartial, declaredComplete])("ALG", "alternative-offers")
      ?.status,
  ).toBe("not-evaluated");
  expect(inspect([offers(null)])("ALG", "alternative-offers")?.status).toBe(
    "not-evaluated",
  );
  expect(inspect([offers([])])("ALG", "alternative-offers")?.status).toBe(
    "not-applicable",
  );
});

test("ALG reports missing local mappings without asserting a lack of support", () => {
  const check = inspect([offers([-9, -999])])(
    "ALG",
    "mapping-registration-offers",
  );
  expect(check?.status).toBe("potential-finding");
  expect(check?.confidence.reason).toContain("-999");
  expect(check?.confidence.reason).toContain(
    "does not establish a lack of component support",
  );
  expect(
    inspect([offers([-9, -48])])("ALG", "mapping-registration-offers")?.status,
  ).toBe("pass");
});

test("ALG needs a scoped curve fact for a polymorphic ID, not a curve-bound ID", () => {
  const polymorphic = allowlist([-7, -999]);
  const condition = "curve-registration-allowlist";
  const omitted = inspect([polymorphic]);
  expect(omitted("ALG", condition)).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["configuration-absent"],
  });
  expect(omitted("ALG", "mapping-registration-allowlist")?.status).toBe(
    "potential-finding",
  );
  const unrecorded = fact({ key: "ec2-curve-recorded", value: false });
  const recorded = fact({ key: "ec2-curve-recorded", value: true });
  expect(inspect([polymorphic, unrecorded])("ALG", condition)?.status).toBe(
    "confirmed-finding",
  );
  expect(inspect([polymorphic, recorded])("ALG", condition)?.status).toBe(
    "pass",
  );
  const assertion = fact(
    { key: "assertion-allowlist", value: [-9] },
    { operation: "authentication" },
  );
  expect(inspect([assertion])("ALG", "curve-assertion-allowlist")?.status).toBe(
    "not-applicable",
  );
  expect(
    inspect([assertion])("ALG", "mapping-assertion-allowlist")?.status,
  ).toBe("pass");
});

test("REG treats offers as ordered preferences and the server allowlist as membership", () => {
  const options = { policy: planned };
  const server = allowlist([-48, -257, -9]);
  const reversedServer = fact(
    { key: "registration-allowlist", value: [-9, -257, -48] },
    { id: "server-second" },
  );
  const aligned = inspect(
    [offers([-9, -257]), server, reversedServer],
    options,
  );
  expect(aligned("REG", "offer-allowlist")?.status).toBe("pass");
  expect(aligned("REG", "preferred-offer-fallback")?.status).toBe("pass");
  expect(aligned("REG", "offer-allowlist")?.confidence.reason).toContain(
    "does not show which key the server accepts",
  );

  const wrongOrder = inspect(
    [offers([-257, -9]), server, reversedServer],
    options,
  );
  expect(wrongOrder("REG", "offer-allowlist")?.status).toBe("pass");
  expect(wrongOrder("REG", "preferred-offer-fallback")?.status).toBe(
    "potential-finding",
  );

  const deniedFirst = inspect([offers([-257, -9]), allowlist([-9])], options);
  expect(deniedFirst("REG", "offer-allowlist")?.status).toBe(
    "confirmed-finding",
  );
  expect(deniedFirst("REG", "preferred-offer-fallback")?.status).toBe(
    "potential-finding",
  );
  expect(
    inspect([offers([-257, -9])], options)("REG", "offer-allowlist")?.status,
  ).toBe("not-evaluated");
});

test("REG compares with the effective revision at the manifest boundary, not the gate time", () => {
  const transition: PolicyRevision = {
    ...revision,
    id: "deprecate",
    effective: asOf,
    register: [-9, -48],
    deprecatedForRegistration: [-257],
  };
  const earlierOffers = fact(
    { key: "registration-offers", value: [-9, -257] },
    {},
    { at: before },
  );
  const earlier = inspect([earlierOffers], {
    policy: policy(revision, transition),
    asOf: before,
  });
  const earlierFinding = earlier("REG", "registration-offers-policy");
  expect(earlierFinding?.status).toBe("pass");
  expect(earlierFinding?.evidence).toContainEqual({
    kind: "policy-revision",
    id: "planned",
    effective: revision.effective,
  });
  const atCutoff = inspect([offers([-9, -257])], {
    policy: policy(revision, transition),
  });
  const cutoffFinding = atCutoff("REG", "registration-offers-policy");
  expect(cutoffFinding?.status).toBe("confirmed-finding");
  expect(cutoffFinding?.confidence.reason).toContain("deprecates");
  expect(cutoffFinding?.evidence).toContainEqual({
    kind: "policy-revision",
    id: "deprecate",
    effective: asOf,
  });
  const resolved = inspect([offers([-9, -48])], {
    policy: policy(revision, transition),
  });
  expect(resolved("REG", "registration-offers-policy")?.status).toBe("pass");
  const frozen = inspect([offers([-9]), allowlist([-9])], {
    policy: policy(revision, {
      ...transition,
      id: "freeze",
      mode: "freeze",
      register: [],
    }),
  });
  expect(frozen("REG", "registration-offers-policy")?.status).toBe(
    "confirmed-finding",
  );
  expect(frozen("REG", "registration-allowlist-policy")?.status).toBe(
    "confirmed-finding",
  );
  expect(frozen("REG", "preferred-offer-fallback")?.status).toBe(
    "not-applicable",
  );
});

const controls = [
  ["registration", "separate-proof"],
  ["retirement", "retirement-proof-required"],
  ["registration", "lifecycle-tracked"],
  ["retirement", "lifecycle-tracked"],
  ["registration", "retry-ownership-bound"],
  ["retirement", "retry-ownership-bound"],
  ["registration", "pending-operations-rechecked"],
  ["retirement", "pending-operations-rechecked"],
] as const;

test.each(controls)(
  "LIFE scopes the %s %s control to the operation",
  (operation, key) => {
    const condition = `${operation}-${key}`;
    const good = fact({ key, value: true }, { operation });
    const bad = fact({ key, value: false }, { operation });
    expect(inspect([good])("LIFE", condition)?.status).toBe("pass");
    expect(inspect([bad])("LIFE", condition)?.status).toBe("confirmed-finding");
    const other: AuditOperation =
      operation === "registration" ? "retirement" : "registration";
    expect(
      inspect([{ ...good, operation: other }])("LIFE", condition),
    ).toMatchObject({
      status: "not-evaluated",
      missingReasons: ["configuration-absent"],
    });
  },
);

test("LIFE keeps older, declared, and conflicting observations distinct from current findings", () => {
  const bad = fact({ key: "separate-proof", value: false });
  const condition = "registration-separate-proof";
  const changed = fact(
    { key: "separate-proof", value: true },
    { id: "separate-observation" },
  );
  const older = { ...bad, provenance: { ...bad.provenance, at: before } };
  expect(inspect([older])("LIFE", condition)).toMatchObject({
    status: "potential-finding",
    missingReasons: ["configuration-not-current"],
  });
  expect(inspect([changed, older])("LIFE", condition)?.status).toBe("pass");
  const declared = {
    ...bad,
    provenance: { ...bad.provenance, kind: "declared" as const },
  };
  expect(inspect([declared])("LIFE", condition)).toMatchObject({
    status: "potential-finding",
    missingReasons: ["observed-configuration-absent"],
  });
  const preferred = inspect([changed, declared])("LIFE", condition);
  expect(preferred?.status).toBe("pass");
  expect(
    inspect([changed, declared])(
      "DATA-CONFIG",
      "configuration_registration_separate-proof",
    )?.status,
  ).toBe("potential-finding");
  const conflict = inspect([changed, bad])("LIFE", condition);
  expect(conflict).toMatchObject({
    status: "potential-finding",
    evidence: [
      { id: "separate-observation", provenance: "observed", valueGroup: 1 },
      { id: "separate-proof", provenance: "observed", valueGroup: 2 },
    ],
  });
  expect(inspect([bad, changed])("LIFE", condition)).toEqual(conflict);
  const wrongVersion = {
    ...bad,
    provenance: { ...bad.provenance, version: "2" },
  };
  expect(inspect([wrongVersion])("LIFE", condition)).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["configuration-not-current"],
  });
  const unknownVersion = { ...component, version: null };
  expect(
    inspect([bad], { components: [unknownVersion] })("LIFE", condition)?.status,
  ).toBe("potential-finding");
});

test("an observed forbidden registration ID remains a finding when documentation disagrees", () => {
  const evidence = [
    fact(
      { key: "registration-allowlist", value: [-9] },
      { id: "a-document" },
      { kind: "declared" },
    ),
    fact(
      { key: "registration-allowlist", value: [-9, -257] },
      { id: "z-observation" },
    ),
  ];
  const result = inspect(evidence, {
    policy: policy({
      ...revision,
      register: [-9, -48],
      deprecatedForRegistration: [-257],
    }),
  });
  const finding = result("REG", "registration-allowlist-policy");
  expect(finding?.status).toBe("confirmed-finding");
  expect(finding?.evidence.map(({ id }) => id)).toEqual([
    "a-document",
    "z-observation",
    "planned",
  ]);
  expect(
    result("DATA-CONFIG", "configuration_registration_registration-allowlist")
      ?.status,
  ).toBe("potential-finding");
});

test("LIFE uses selected static evidence as a concern, never as an observation", () => {
  const selected = fact(
    { key: "separate-proof", value: false },
    {},
    { kind: "static-source", source: "synthetic-source" },
  );
  const condition = "registration-separate-proof";
  expect(inspect([selected])("LIFE", condition)).toMatchObject({
    status: "potential-finding",
    missingReasons: ["observed-configuration-absent"],
    evidence: [{ provenance: "static-source", source: "synthetic-source" }],
  });
  const unselected = {
    ...selected,
    provenance: { ...selected.provenance, source: "not-selected" },
  };
  expect(inspect([unselected])("LIFE", condition)).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["configuration-absent"],
    evidence: [],
  });
});

test("POL distinguishes an absent effective revision, an unverified anchor, and a mismatch", () => {
  const future = policy({ ...revision, effective: gateAt });
  const missing = inspect([], { policy: future });
  expect(missing("POL", "effective-revision")).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["policy-revision-absent"],
  });
  expect(missing("POL", "routine-retirement-plan")?.status).toBe(
    "not-evaluated",
  );
  expect(inspect([])("POL", "effective-revision")?.missingReasons).toEqual([
    "policy-absent",
  ]);
  const unverified = inspect([], {
    policy: { ...planned, continuity: "unverified" },
  });
  expect(unverified("POL", "history-anchor")).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["policy-history-unverified"],
  });
  const mismatch = inspect([], {
    policy: { ...planned, continuity: "mismatch" },
  });
  expect(mismatch("POL", "history-anchor")?.status).toBe("confirmed-finding");
  const verified = inspect([], { policy: planned });
  expect(verified("POL", "history-anchor")?.status).toBe("pass");
  expect(verified("POL", "effective-revision")?.status).toBe("pass");
  expect(verified("POL", "history-anchor")?.confidence.reason).toContain(
    "does not establish authority",
  );
});

test("POL checks routine retirement even when the component declares it during a freeze", () => {
  const frozen: PolicyRevision = {
    ...revision,
    id: "freeze",
    effective: asOf,
    mode: "freeze",
    register: [],
    retirement: "disabled",
  };
  const disabled = inspect([], { policy: policy(revision, frozen) });
  expect(disabled("POL", "routine-retirement-plan")).toMatchObject({
    status: "confirmed-finding",
    evidence: [{ kind: "policy-revision", id: "freeze", effective: asOf }],
  });
  const noTarget = inspect([], {
    policy: policy({ ...revision, authenticate: [-7] }),
  });
  expect(noTarget("POL", "routine-retirement-plan")?.status).toBe(
    "confirmed-finding",
  );
  expect(
    inspect([], { policy: planned })("POL", "routine-retirement-plan")?.status,
  ).toBe("pass");
});

test("incidents effective after the current revision still constrain its enrollment and retirement lists", () => {
  const withIncident = (alg: number): CompiledPolicy => ({
    ...planned,
    document: {
      ...planned.document,
      incidents: [
        {
          id: "current-distrust",
          effective: asOf,
          suspectedSince: before,
          selector: { kind: "algorithm", alg },
          priorDigest: null,
          rationale: "Synthetic trust declaration.",
        },
      ],
    },
  });
  const previous = inspect(
    [fact({ key: "registration-offers", value: [-9] }, {}, { at: before })],
    { policy: withIncident(-9), asOf: before },
  );
  expect(previous("REG", "registration-offers-policy")?.status).toBe("pass");
  const after = inspect([offers([-9])], { policy: withIncident(-9) });
  const currentFinding = after("REG", "registration-offers-policy");
  expect(currentFinding?.status).toBe("confirmed-finding");
  expect(currentFinding?.evidence).toContainEqual({
    kind: "policy-incident",
    id: "current-distrust",
    effective: asOf,
  });
  expect(
    inspect([], { policy: withIncident(-7) })("POL", "routine-retirement-plan")
      ?.status,
  ).toBe("confirmed-finding");
});

test.each([
  ["ALG", "algorithm-scope"],
  ["REG", "registration-scope"],
  ["LIFE", "lifecycle-scope"],
  ["POL", "retirement-scope"],
] as const)("%s does not assume undeclared operations", (rule, condition) => {
  const transport = { ...component, operations: ["transport"] } as const;
  expect(
    inspect([], { components: [transport], policy: planned })(rule, condition)
      ?.status,
  ).toBe("not-applicable");
  const partial = { ...transport, coverage: "partial" } as const;
  expect(
    inspect([], { components: [partial], policy: planned })(rule, condition),
  ).toMatchObject({
    status: "not-evaluated",
    applicability: "unknown",
    missingReasons: ["operations-unknown"],
  });
});
