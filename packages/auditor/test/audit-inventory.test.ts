import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AuditEnvironment } from "@latchmap/core/audit-input";
import { takeAccountBundles } from "@latchmap/core/inventory-model";
import { policyInstant } from "@latchmap/core/policy-history";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { expect, test } from "vitest";
import { decodeAccountInventory } from "../../adapters/src/account-model.ts";
import type { InventoryData } from "../../adapters/src/contracts/inventory-rows.ts";
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { compilePolicy } from "../../policy/src/compile.ts";
import {
  createInventoryAuditAccumulator,
  inventoryAuditRules,
} from "../src/audit-inventory.ts";
import type { AuditInventoryFacts } from "../src/public-result.ts";

const asOf = "2027-01-31T23:59:59.000Z";
const createdAt = "2027-01-20T12:00:00.000Z";
const proofAt = "2027-01-30T12:00:00.000Z";
const until = "2027-02-01T00:00:00.000Z";
const environment: AuditEnvironment = {
  kind: "environment",
  schemaVersion: "1.0",
  id: "audit-test",
  rp: "demo",
  asOf,
  components: [],
  sources: [],
  facts: [],
};

function policy(name: string) {
  const doc = decodeDocument(
    readFileSync(new URL(`../../../examples/${name}.json`, import.meta.url)),
  );
  assert(doc.kind === "policy");
  const last = doc.incidents.at(-1);
  return compilePolicy(doc, policyDigests, {
    rp: doc.rp,
    head: last ? policyDigests.incident(doc.rp, last) : null,
    policyDigest: policyDigests.policy(doc),
  });
}

const planned = policy("cutoff");
const incident = policy("emergency-policy");

type Account = InventoryData["accounts"][number];
type Credential = InventoryData["credentials"][number];
type Method = InventoryData["methods"][number];
type Session = InventoryData["sessions"][number];
type Evidence = InventoryData["evidence"][number];
type Owner = Pick<Account, "rp" | "account">;
type Rows = Pick<
  InventoryData,
  "accounts" | "credentials" | "methods" | "sessions" | "evidence"
>;

function account(name: string, options: Partial<Account> = {}): Account {
  return {
    rp: "demo",
    account: name,
    assurance: "standard",
    coverage: "inherit",
    ...options,
  };
}

function owner({ rp, account }: Owner): Owner {
  return { rp, account };
}

function witness(
  account: Owner,
  subject: string,
  claim: string,
  at: string,
  alg: Evidence["scope"]["alg"],
): Evidence {
  return {
    account: account.account,
    id: `${subject}-${claim}`,
    claim,
    subject,
    source: "audit-fixture",
    scope: { rp: account.rp, environment: "fixture-device", alg },
    at,
    expiresAt: null,
    outcome: "positive",
    confidence: "high",
    rationale: "Synthetic observation for the audit test.",
    artifactDigest: "a".repeat(64),
    class: "imported-account-fact",
    subtype: null,
  };
}

function credential(account: Owner, id: string, alg: -7 | -257) {
  const evidence = [
    witness(account, id, "independent-authority", createdAt, alg),
    witness(account, id, "persist-credential", createdAt, alg),
    witness(account, id, "reachable-credential", createdAt, alg),
    witness(account, id, "assert", proofAt, alg),
    witness(account, id, "user-verification", proofAt, alg),
    witness(account, id, "phishing-resistance", proofAt, alg),
  ];
  const row: Credential = {
    ...owner(account),
    credential: id,
    alg,
    keyType: alg === -7 ? 2 : 3,
    curve: alg === -7 ? 1 : { state: "not-applicable" },
    state: "active",
    createdAt,
    persisted: true,
    usable: "yes",
    lastAssertion: proofAt,
    authority: {
      kind: "independent",
      at: createdAt,
      evidence: `${id}-independent-authority`,
    },
    evidence: evidence.map(({ id }) => id),
  };
  return { row, evidence };
}

function method(
  account: Owner,
  kind: Method["kind"],
  algorithms: number[] = [],
) {
  const id = `${account.account}-${kind}`;
  const evidence = [
    "approve-method",
    "independent-method",
    "available-method",
    "verify-method",
    "user-verification",
    "phishing-resistance",
  ].map((claim) =>
    witness(account, id, claim, proofAt, { state: "not-applicable" }),
  );
  const row: Method = {
    ...owner(account),
    method: id,
    kind,
    status: "approved",
    independent: "yes",
    available: "yes",
    assurance: "standard",
    lastVerified: proofAt,
    algorithms,
    factors: [],
    evidence: evidence.map(({ id }) => id),
  };
  return { row, evidence };
}

function session(account: Owner, options: Partial<Session> = {}): Session {
  return {
    ...owner(account),
    authority: null,
    count: 1,
    since: proofAt,
    until,
    incidentExposure: "unknown",
    evidence: [],
    ...options,
  };
}

function report(
  rows: Partial<Rows>,
  selectPolicy: CompiledPolicy | null = planned,
  sessionCoverage: "complete" | "partial" | "unknown" = "complete",
) {
  const accounts = rows.accounts ?? [];
  const scope = [...new Set(["demo", ...accounts.map(({ rp }) => rp)])];
  const data = decodeAccountInventory(
    Buffer.from(
      JSON.stringify({
        kind: "inventory",
        schemaVersion: "1.0",
        snapshot: {
          asOf,
          scope,
          sourceClass: "synthetic",
          mappingRevision: "test-v1",
          aliasNamespace: "audit-tests",
          accountUniverse: accounts.length,
          coverage: {
            accounts: "complete",
            credentials: "complete",
            methods: "complete",
            evidence: "complete",
            sessions: sessionCoverage,
          },
        },
        accounts,
        credentials: [],
        methods: [],
        sessions: [],
        evidence: [],
        ...rows,
      }),
    ),
  );
  const graph = takeAccountBundles(data);
  const included = graph.accounts.filter(
    ({ account }) => account.rp === "demo",
  ).length;
  const inventory: AuditInventoryFacts = {
    asOf,
    rp: "demo",
    included,
    declared: included,
    omitted: 0,
    coverage: "complete",
  };
  const selection = selectPolicy ? { policy: selectPolicy } : {};
  const accumulator = createInventoryAuditAccumulator({
    environment,
    inventory,
    sessionCoverage,
    ...selection,
  });
  const evidence = new Map(graph.evidence.map((record) => [record.id, record]));
  for (const bundle of graph.accounts) accumulator.count(bundle, evidence);
  const readiness = accumulator.finish();
  return (rule: keyof typeof inventoryAuditRules, condition: string) => {
    const { checks } = inventoryAuditRules[rule].evaluate({
      input: { environment, inventory, readiness, gateAt: until, ...selection },
      at: policyInstant(asOf),
      configExclusions: new Set(),
    });
    const result = checks.find((entry) => entry.condition === condition);
    assert(result);
    return result;
  };
}

test("stored key audit separates missing parameters from reported unreadable keys", () => {
  const a = account("mapping");
  const key = credential(a, "mapped", -7);
  const result = report(
    { accounts: [a], credentials: [key.row], evidence: key.evidence },
    null,
  );
  expect(result("ALG-INVENTORY", "stored-key-mapping")).toMatchObject({
    status: "pass",
    impact: {
      unit: "credential-rows",
      affected: 0,
      denominator: 1,
      unknown: 0,
    },
    evidence: [
      {
        kind: "inventory-table",
        id: "credentials",
        path: "/inventory/credentials",
      },
    ],
  });
  expect(
    report({
      accounts: [a],
      credentials: [{ ...key.row, curve: null }],
      evidence: key.evidence,
    })("ALG-INVENTORY", "stored-key-mapping"),
  ).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 1, unknown: 1 },
  });
  const unreadable: Credential = {
    ...key.row,
    alg: null,
    curve: null,
    keyType: null,
    persisted: null,
    usable: "unknown",
    lastAssertion: null,
    authority: null,
    evidence: [],
    storage: { algorithm: "unreadable-key", lastUsedAt: null },
  };
  expect(
    report({ accounts: [a], credentials: [unreadable] })(
      "ALG-INVENTORY",
      "stored-key-mapping",
    ),
  ).toMatchObject({
    status: "confirmed-finding",
    impact: { affected: 1, denominator: 1, unknown: 0 },
  });
  expect(
    report({ accounts: [a] })("ALG-INVENTORY", "stored-key-mapping").status,
  ).toBe("not-applicable");
});

test("source-only rows and dormancy are not a loss of access", () => {
  const a = account("dependent");
  const dormant = account("sleeping", { activity: "dormant" });
  const foreign = account("other-owner", { rp: "other" });
  const source = credential(dormant, "sleeping-source", -7);
  const alt = method(a, "direct", [-7]);
  const outside = method(foreign, "direct", [-7]);
  const rows = {
    accounts: [a, dormant, foreign],
    credentials: [{ ...source.row, state: "retired" as const }],
    methods: [alt.row, outside.row],
    evidence: [...source.evidence, ...alt.evidence, ...outside.evidence],
  };
  const audit = report(rows);
  expect(audit("ACCESS", "source-refusal-loss")).toMatchObject({
    status: "confirmed-finding",
    impact: { unit: "accounts", affected: 1, denominator: 2, unknown: 0 },
  });
  for (const condition of [
    "source-only-on-file",
    "dormant-source-only-on-file",
  ])
    expect(audit("ACCESS", condition)).toMatchObject({
      status: "potential-finding",
      impact: { affected: 1, denominator: 2, unknown: 0 },
    });
  const independent = report({
    ...rows,
    methods: [{ ...alt.row, algorithms: [] }, outside.row],
  });
  expect(independent("ACCESS", "source-refusal-loss").status).toBe("pass");
  const partial = {
    ...a,
    coverage: {
      credentials: "complete",
      alternatives: "partial",
      recovery: "complete",
    },
  } as const;
  expect(
    report({ ...rows, accounts: [partial, dormant, foreign] })(
      "ACCESS",
      "source-refusal-loss",
    ),
  ).toMatchObject({
    status: "potential-finding",
    impact: { affected: 0, denominator: 2, unknown: 1 },
  });
  expect(report(rows, incident)("ACCESS", "source-refusal-loss").status).toBe(
    "not-applicable",
  );
});

test("replacement proof follows persistence and does not establish lineage by itself", () => {
  const a = account("replacement");
  const target = credential(a, "saved-target", -257);
  const rows = {
    accounts: [a],
    credentials: [target.row],
    evidence: target.evidence,
  };
  for (const condition of ["replacement-proof", "replacement-lineage"])
    expect(report(rows)("LIFE-PROOF", condition).status).toBe("pass");
  const sameTime = report({
    ...rows,
    evidence: target.evidence.map((record) =>
      record.claim === "persist-credential"
        ? { ...record, at: proofAt }
        : record,
    ),
  });
  expect(sameTime("LIFE-PROOF", "replacement-proof")).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 1, unknown: 1 },
  });
  const unknownLineage = report({
    ...rows,
    credentials: [{ ...target.row, authority: { kind: "unknown" } }],
  });
  expect(unknownLineage("LIFE-PROOF", "replacement-proof").status).toBe("pass");
  expect(unknownLineage("LIFE-PROOF", "replacement-lineage")).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 1, unknown: 1 },
  });
  const unproven: Credential = {
    ...target.row,
    lastAssertion: null,
    evidence: target.row.evidence.filter((id) => id !== "saved-target-assert"),
  };
  const active = report({ ...rows, credentials: [unproven] });
  expect(active("LIFE-PROOF", "replacement-proof")).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 1, unknown: 1 },
  });
  const pending = report({
    ...rows,
    credentials: [{ ...unproven, state: "pendingProof" }],
  });
  expect(pending("LIFE-PROOF", "replacement-proof")).toMatchObject({
    status: "potential-finding",
    impact: { affected: 1, denominator: 1, unknown: 0 },
  });
  expect(
    report({ ...rows, credentials: [{ ...target.row, state: "retired" }] })(
      "LIFE-PROOF",
      "replacement-proof",
    ).status,
  ).toBe("not-applicable");
});

test("recovery counts actual weak assurance separately from partial method coverage", () => {
  const a = account("recovery");
  const m = method(a, "recovery");
  const rows = { accounts: [a], methods: [m.row], evidence: m.evidence };
  expect(report(rows)("REC", "independent-recovery-current").status).toBe(
    "pass",
  );
  expect(report(rows)("REC", "independent-recovery-under-refusal").status).toBe(
    "pass",
  );
  expect(report(rows)("REC", "weak-method-assurance").status).toBe("pass");
  const weakRows = {
    ...rows,
    evidence: m.evidence.map((record): Evidence =>
      record.claim === "user-verification"
        ? { ...record, outcome: "negative" }
        : record,
    ),
  };
  const weak = report(weakRows);
  for (const condition of [
    "independent-recovery-current",
    "independent-recovery-under-refusal",
    "weak-method-assurance",
  ])
    expect(weak("REC", condition)).toMatchObject({
      status: "confirmed-finding",
      impact: { affected: 1, denominator: 1, unknown: 0 },
    });
  const partial = {
    ...a,
    coverage: {
      credentials: "complete",
      alternatives: "complete",
      recovery: "partial",
    },
  } as const;
  const unknown = report({ ...weakRows, accounts: [partial] });
  expect(unknown("REC", "independent-recovery-under-refusal")).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 1, unknown: 1 },
  });
  expect(unknown("REC", "weak-method-assurance").status).toBe(
    "confirmed-finding",
  );
  expect(report({})("REC", "independent-recovery-current").status).toBe(
    "not-applicable",
  );
});

test("an already refused source does not relabel baseline recovery as a projection", () => {
  const result = report({ accounts: [account("without-recovery")] }, incident);
  expect(result("REC", "independent-recovery-current")).toMatchObject({
    status: "confirmed-finding",
    impact: { affected: 1, denominator: 1, unknown: 0 },
  });
  expect(
    result("REC", "independent-recovery-current").confidence.reason,
  ).toContain("current policy");
  expect(result("REC", "independent-recovery-under-refusal").status).toBe(
    "not-applicable",
  );
});

test("session counts keep suspect authority, unknown windows, and missing coverage apart", () => {
  const a = account("sessions");
  const origin = credential(a, "source-key", -7);
  const target = credential(a, "target-key", -257);
  const derived = {
    ...target.row,
    authority: {
      ...owner(a),
      kind: "credential" as const,
      credential: "source-key",
      at: createdAt,
    },
  };
  const live = session(a, {
    authority: "target-key",
    count: 3,
    incidentExposure: "known-clear",
  });
  const expired = session(a, {
    authority: "source-key",
    until: asOf,
    count: 5,
  });
  const review = session(a, { authority: "source-key", until: null, count: 2 });
  const rows = {
    accounts: [a],
    credentials: [origin.row, derived],
    sessions: [live, expired, review],
    evidence: [...origin.evidence, ...target.evidence],
  };
  const audit = report(rows, incident, "partial");
  expect(audit("SESSION", "incident-session-authority")).toMatchObject({
    status: "confirmed-finding",
    impact: {
      unit: "recorded-sessions",
      affected: 3,
      denominator: 10,
      unknown: 2,
    },
  });
  expect(audit("SESSION", "incident-session-coverage")).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["session-inventory-incomplete"],
    impact: { unit: "accounts", affected: 0, denominator: 1, unknown: 1 },
  });
  const fixed = { ...rows, credentials: [origin.row, target.row] };
  expect(
    report(fixed, incident)("SESSION", "incident-session-authority"),
  ).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 10, unknown: 2 },
  });
  expect(
    report({ ...fixed, sessions: [live, expired] }, incident)(
      "SESSION",
      "incident-session-authority",
    ),
  ).toMatchObject({
    status: "pass",
    impact: { affected: 0, denominator: 8, unknown: 0 },
  });
  expect(report(rows)("SESSION", "incident-session-authority").status).toBe(
    "not-applicable",
  );
  const unverified = compilePolicy(planned.document, policyDigests);
  expect(
    report({ ...fixed, sessions: [live, expired] }, unverified)(
      "SESSION",
      "incident-session-authority",
    ),
  ).toMatchObject({
    status: "not-evaluated",
    impact: { affected: 0, denominator: 8, unknown: 3 },
  });
});

test("a contradictory lineage link does not hide a known suspect ancestor", () => {
  const a = account("mixed-lineage");
  const origin = credential(a, "incident-source", -7);
  const intermediate = credential(a, "intermediate", -257);
  const leaf = credential(a, "leaf", -257);
  function authority(credential: string): NonNullable<Credential["authority"]> {
    return { ...owner(a), kind: "credential", credential, at: createdAt };
  }
  const rows = {
    accounts: [a],
    credentials: [
      origin.row,
      {
        ...intermediate.row,
        keyType: 2,
        curve: 1,
        authority: authority("incident-source"),
      },
      { ...leaf.row, authority: authority("intermediate") },
    ],
    sessions: [session(a, { authority: "leaf" })],
    evidence: [...origin.evidence, ...intermediate.evidence, ...leaf.evidence],
  };
  expect(
    report(rows, incident)("SESSION", "incident-session-authority"),
  ).toMatchObject({
    status: "confirmed-finding",
    impact: { affected: 1, denominator: 1, unknown: 0 },
  });
});
