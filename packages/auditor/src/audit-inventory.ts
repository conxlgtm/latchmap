import type { AuditEnvironment } from "@latchmap/core/audit-input";
import { knownKeyRules } from "@latchmap/core/capabilities";
import {
  contradictoryPolicyKey,
  incidentLineageMembership,
  incidentMembership,
  policyInstant,
} from "@latchmap/core/policy-history";
import type {
  CompiledPolicy,
  PolicyAssurance,
  PolicyKey,
  PolicyLineage,
} from "@latchmap/core/policy-types";
import type { Coverage } from "@latchmap/core/vocabulary";
import { decidePolicy, revisionAt } from "@latchmap/policy/actions";
import { isCompiledPolicy } from "@latchmap/policy/compile";
import {
  accountAccessWithEvidence,
  credentialPolicyKey,
  credentialPolicyLineage,
  directRefusalLoss,
  observedContext,
  type AssessmentContext,
} from "./account-view.ts";
import { prepareAssessment } from "./assessment-plan.ts";
import {
  evaluated,
  notApplicable,
  unresolved,
  type AuditCheck,
  type AuditContext,
  type CompiledRule,
  type Target,
} from "./audit-check.ts";
import type {
  AccountBundle,
  Credential,
  EvidenceLookup,
} from "./inventory-input.ts";
import {
  companion,
  credentialScope,
  currentWitness,
  environmentMatches,
  latestFact,
  linkedEvidence,
  positiveWitness,
} from "./path-evidence.ts";
import type {
  AuditEvidence,
  AuditFactKind,
  AuditInventoryFacts,
  AuditMissingReason,
} from "./public-result.ts";

type Session = AccountBundle["sessions"][number];
type FindCredential = (subject: string) => Credential | undefined;
type State = "yes" | "no" | "unknown";
type ProofWitness = Pick<PolicyAssurance, "uv" | "phishingResistant"> & {
  readonly at: string;
};

interface InventoryInput {
  readonly environment: AuditEnvironment;
  readonly inventory: AuditInventoryFacts;
  readonly policy?: CompiledPolicy;
  readonly sessionCoverage: Coverage;
  readonly useProposedCutoff?: boolean;
}

export interface AuditReadinessInventory {
  readonly inventory: AuditInventoryFacts;
  readonly policy: CompiledPolicy | undefined;
  readonly refusesSources: boolean;
  readonly reviewsSessions: boolean;
  readonly accounts: Readonly<{
    total: number;
    incompleteCredentials: number;
    sourceOnly: number;
    sourceOnlyUnknown: number;
    dormantSourceOnly: number;
    dormantSourceOnlyUnknown: number;
    directLoss: number;
    possibleDirectLoss: number;
    directLossUnknown: number;
    currentNoRecovery: number;
    currentRecoveryUnknown: number;
    refusalNoRecovery: number;
    refusalRecoveryUnknown: number;
    weakMethod: number;
    weakMethodUnknown: number;
    withMethod: number;
    incompleteSessions: number;
  }>;
  readonly credentials: Readonly<{
    total: number;
    mappingIssue: number;
    mappingUnknown: number;
    target: number;
    targetUnknown: number;
    unproven: number;
    proofUnknown: number;
    lineageReviewed: number;
    suspectLineage: number;
    lineageUnknown: number;
    lineageApplicabilityUnknown: number;
  }>;
  readonly sessions: Readonly<{
    total: number;
    expired: number;
    suspect: number;
    review: number;
  }>;
}

function mapping(row: Credential, key: PolicyKey): State {
  if (
    row.storage?.algorithm === "unrecognized-algorithm" ||
    row.storage?.algorithm === "unreadable-key" ||
    contradictoryPolicyKey(key)
  )
    return "no";
  if (
    row.alg === null ||
    (row.storage?.algorithm !== "mapped" && !knownKeyRules[row.alg]) ||
    key.type === null
  )
    return "unknown";
  if (key.type === "RSA")
    return typeof row.curve === "object" && row.curve !== null
      ? "yes"
      : "unknown";
  if (key.type === "EC2" || key.type === "OKP")
    return key.curve === null ? "unknown" : "yes";
  return row.storage?.algorithm === "mapped" ? "yes" : "unknown";
}

function incidentAuthority(
  context: AssessmentContext,
  key: PolicyKey,
  lineage: PolicyLineage,
  usedAt: number,
): State {
  const invalidKey = contradictoryPolicyKey(key);
  const hasInvalidLink = lineage.links.some((link) =>
    contradictoryPolicyKey(link.key),
  );
  const scoped = hasInvalidLink
    ? {
        ...lineage,
        complete: false,
        links: lineage.links.map((link) =>
          contradictoryPolicyKey(link.key) ? { ...link, key: null } : link,
        ),
      }
    : lineage;
  let unsure =
    invalidKey ||
    !scoped.complete ||
    (context.incidents.length > 0 && context.policy.continuity !== "verified");
  for (const incident of context.incidents) {
    const member = invalidKey
      ? null
      : incidentMembership(incident.selector, key);
    const inherited = incidentLineageMembership(incident, scoped, usedAt);
    if (member === true || inherited === true) return "no";
    unsure ||= member === null || inherited === null;
  }
  return unsure ? "unknown" : "yes";
}

function separateProof(
  row: Credential,
  evidence: EvidenceLookup,
  now: number,
):
  | { status: "no" }
  | { status: "unknown" }
  | { status: "yes"; witnesses: readonly ProofWitness[] } {
  if (row.state === "pendingProof" || row.persisted === false)
    return { status: "no" } as const;
  if (row.persisted !== true || row.lastAssertion === null)
    return { status: "unknown" } as const;
  const assertionAt = policyInstant(row.lastAssertion);
  const creation =
    row.createdAt ??
    (row.authority?.kind !== "unknown" ? row.authority?.at : null);
  const origin = creation == null ? -Infinity : policyInstant(creation);
  if (assertionAt <= origin) return { status: "no" } as const;
  const linked = linkedEvidence(row, evidence, credentialScope, false);
  const witnesses: ProofWitness[] = [];
  let denied = false;
  let unsure = false;
  for (const record of linked) {
    if (!positiveWitness(record, "assert", assertionAt)) continue;
    const scope = environmentMatches(record.scope.environment);
    const assert = latestFact(linked, "assert", now, scope);
    const persisted = latestFact(
      linked,
      "persist-credential",
      now,
      scope,
      origin,
    );
    const prior = latestFact(
      linked,
      "persist-credential",
      now,
      scope,
      origin,
      assertionAt,
    );
    if (
      assert.status === "no" ||
      persisted.status === "no" ||
      prior.status === "no"
    ) {
      denied = true;
    } else if (
      assert.status === "yes" &&
      assert.at === assertionAt &&
      currentWitness(record, now) &&
      persisted.status === "yes" &&
      prior.status === "yes"
    ) {
      witnesses.push({
        at: record.at,
        uv: companion(record, "user-verification", linked, now),
        phishingResistant: companion(
          record,
          "phishing-resistance",
          linked,
          now,
        ),
      });
    } else unsure = true;
  }
  return witnesses.length
    ? ({ status: "yes", witnesses } as const)
    : ({ status: denied && !unsure ? "no" : "unknown" } as const);
}

function replacementProof(
  bundle: AccountBundle,
  row: Credential,
  key: PolicyKey,
  lineage: PolicyLineage,
  context: AssessmentContext,
  witnesses: readonly ProofWitness[],
): State {
  let unsure = false;
  const subject = { rp: row.rp, account: row.account, subject: row.credential };
  for (const witness of witnesses) {
    const decision = decidePolicy(context.policy, {
      ...subject,
      action: "proof",
      mode: "model",
      profile: bundle.account.assurance,
      cohort: bundle.account.cohort ?? null,
      at: witness.at,
      key,
      lifecycle: "pendingProof",
      authority: lineage,
      assurance: { ...subject, ...witness, approved: null, independent: null },
      verifier: null,
      use: { kind: "fresh" },
      authorizer: null,
      retirement: null,
    });
    if (decision.verdict === "allow") return "yes";
    unsure ||= decision.verdict === "indeterminate";
  }
  return unsure ? "unknown" : "no";
}

function sessionState(
  session: Session,
  find: FindCredential,
  evidence: EvidenceLookup,
  context: AssessmentContext,
): "expired" | "suspect" | "review" | "clear" {
  const until = session.until === null ? null : policyInstant(session.until);
  if (until !== null && until <= context.now) return "expired";
  if (
    context.incidents.length === 0 ||
    until === null ||
    session.since === null
  )
    return "review";
  const since = policyInstant(session.since);
  const origin =
    session.authority === null ? undefined : find(session.authority);
  if (!origin) return "review";
  const key = credentialPolicyKey(origin);
  // Evidence remains current at the audit clock. Lineage must precede issuance.
  const lineage = credentialPolicyLineage(origin, find, evidence, context, key);
  const authority = incidentAuthority(context, key, lineage, since);
  if (authority === "no") return "suspect";
  // The exposure label does not identify a policy incident.
  return authority === "unknown" || session.incidentExposure === "known-exposed"
    ? "review"
    : "clear";
}

/** Count each validated RP bundle once before calling finish. No account data survives count. */
export function createInventoryAuditAccumulator({
  environment,
  inventory,
  policy,
  sessionCoverage,
  useProposedCutoff = false,
}: InventoryInput) {
  const at = policyInstant(environment.asOf);
  const admitted =
    inventory.rp === environment.rp && policyInstant(inventory.asOf) === at;
  const selected =
    admitted && isCompiledPolicy(policy) && policy.document.rp === inventory.rp
      ? observedContext(policy, inventory.asOf)
      : undefined;
  const revision = selected?.revision;
  const context = revision ? selected : undefined;
  const reviewsSessions =
    context !== undefined &&
    (context.incidents.length > 0 || context.policy.continuity !== "verified");
  const sources = new Set(context?.policy.document.sources);
  const targets = new Set(context?.policy.document.targets);
  const requested = useProposedCutoff
    ? undefined
    : revision?.authenticate.filter((alg) => sources.has(alg));
  const candidate =
    context && (useProposedCutoff || requested?.length)
      ? prepareAssessment(
          context.policy,
          { asOf: context.asOf, scope: [inventory.rp] },
          requested === undefined
            ? undefined
            : { kind: "planned", refused: requested },
        )
      : undefined;
  const refusal = candidate?.change.refused.size ? candidate : undefined;
  const accounts = {
    total: 0,
    incompleteCredentials: 0,
    sourceOnly: 0,
    sourceOnlyUnknown: 0,
    dormantSourceOnly: 0,
    dormantSourceOnlyUnknown: 0,
    directLoss: 0,
    possibleDirectLoss: 0,
    directLossUnknown: 0,
    currentNoRecovery: 0,
    currentRecoveryUnknown: 0,
    refusalNoRecovery: 0,
    refusalRecoveryUnknown: 0,
    weakMethod: 0,
    weakMethodUnknown: 0,
    withMethod: 0,
    incompleteSessions: 0,
  };
  const credentials = {
    total: 0,
    mappingIssue: 0,
    mappingUnknown: 0,
    target: 0,
    targetUnknown: 0,
    unproven: 0,
    proofUnknown: 0,
    lineageReviewed: 0,
    suspectLineage: 0,
    lineageUnknown: 0,
    lineageApplicabilityUnknown: 0,
  };
  const sessions = { total: 0, expired: 0, suspect: 0, review: 0 };

  function count(bundle: AccountBundle, evidence: EvidenceLookup): void {
    if (!admitted || bundle.account.rp !== inventory.rp) return;
    accounts.total++;
    const incomplete = bundle.coverage.credentials !== "complete";
    if (incomplete) accounts.incompleteCredentials++;
    let source = false;
    let other = false;
    let unknown = incomplete;
    let bySubject: Map<string, Credential> | undefined;
    const find: FindCredential = (subject) => {
      if (!bySubject) {
        bySubject = new Map();
        for (const row of bundle.credentials)
          bySubject.set(row.credential, row);
      }
      return bySubject.get(subject);
    };
    for (const row of bundle.credentials) {
      credentials.total++;
      const key = credentialPolicyKey(row);
      const mapped = mapping(row, key);
      if (mapped === "no") credentials.mappingIssue++;
      else if (mapped === "unknown") credentials.mappingUnknown++;
      if (!context) continue;
      if (row.alg === null) unknown = true;
      else if (sources.has(row.alg)) source = true;
      else other = true;
      if (row.state !== "active" && row.state !== "pendingProof") continue;
      if (row.alg === null && targets.size > 0) {
        credentials.targetUnknown++;
      } else if (row.alg !== null && targets.has(row.alg)) {
        credentials.target++;
        const proof = separateProof(row, evidence, context.now);
        if (proof.status === "no") credentials.unproven++;
        else if (proof.status === "unknown") {
          credentials.proofUnknown++;
          credentials.lineageApplicabilityUnknown++;
        } else {
          credentials.lineageReviewed++;
          const lineage = credentialPolicyLineage(
            row,
            find,
            evidence,
            context,
            key,
          );
          const authority = incidentAuthority(
            context,
            key,
            lineage,
            context.now,
          );
          if (authority === "no") credentials.suspectLineage++;
          else if (authority === "unknown") credentials.lineageUnknown++;
          const qualified = replacementProof(
            bundle,
            row,
            key,
            lineage,
            context,
            proof.witnesses,
          );
          if (qualified === "no") credentials.unproven++;
          else if (qualified === "unknown") credentials.proofUnknown++;
        }
      }
    }
    if (!context) return;
    if (!other && sources.size > 0) {
      const activity =
        "activity" in bundle.account ? bundle.account.activity : undefined;
      if (unknown) {
        accounts.sourceOnlyUnknown++;
        if (activity !== "active") accounts.dormantSourceOnlyUnknown++;
      } else if (source) {
        accounts.sourceOnly++;
        if (activity === "dormant") accounts.dormantSourceOnly++;
        else if (activity !== "active") accounts.dormantSourceOnlyUnknown++;
      }
    }
    let weak = false;
    let weakUnknown =
      bundle.coverage.alternatives !== "complete" ||
      bundle.coverage.recovery !== "complete";
    if (bundle.methods.length > 0) accounts.withMethod++;
    const before = accountAccessWithEvidence(bundle, evidence, context, {
      ...(refusal ? { change: refusal.change } : {}),
      onPath(path) {
        if (path.pathType !== "method") return;
        weak ||= path.status === "no" && path.reason === "ASSURANCE_NOT_MET";
        weakUnknown ||= path.status === "unknown";
      },
    });
    if (weak) accounts.weakMethod++;
    else if (weakUnknown) accounts.weakMethodUnknown++;
    if (before.recovery === "no") accounts.currentNoRecovery++;
    else if (before.recovery === "unknown") accounts.currentRecoveryUnknown++;
    if (refusal) {
      const after = accountAccessWithEvidence(
        bundle,
        evidence,
        refusal.retireNow,
        {},
      );
      const loss = directRefusalLoss(before, after);
      if (loss === "certain") accounts.directLoss++;
      else if (loss === "possible") accounts.possibleDirectLoss++;
      else if (before.direct === "unknown" && after.direct !== "yes")
        accounts.directLossUnknown++;
      if (after.recovery === "no") accounts.refusalNoRecovery++;
      else if (after.recovery === "unknown") accounts.refusalRecoveryUnknown++;
    }

    if (!reviewsSessions) return;
    if (
      sessionCoverage !== "complete" &&
      !(
        "sessionCoverage" in bundle.account &&
        bundle.account.sessionCoverage === "complete"
      )
    )
      accounts.incompleteSessions++;
    for (const row of bundle.sessions) {
      sessions.total += row.count;
      const state = sessionState(row, find, evidence, context);
      if (state !== "clear") sessions[state] += row.count;
    }
  }

  return {
    count,
    finish(): AuditReadinessInventory {
      return {
        inventory,
        policy: context?.policy,
        refusesSources: refusal !== undefined,
        reviewsSessions,
        accounts: { ...accounts },
        credentials: { ...credentials },
        sessions: { ...sessions },
      };
    },
  };
}

const tables = {
  accounts: {
    kind: "inventory-table",
    id: "accounts",
    path: "/inventory/accounts",
  },
  credentials: {
    kind: "inventory-table",
    id: "credentials",
    path: "/inventory/credentials",
  },
  methods: {
    kind: "inventory-table",
    id: "methods",
    path: "/inventory/methods",
  },
  sessions: {
    kind: "inventory-table",
    id: "sessions",
    path: "/inventory/sessions",
  },
} as const satisfies Record<string, AuditEvidence>;

type Table = keyof typeof tables;
type Unit = NonNullable<AuditCheck["impact"]>["unit"];
interface InventoryCheck {
  readonly condition: string;
  readonly facts: readonly AuditFactKind[];
  readonly tables: readonly Table[];
  readonly unit: Unit;
  readonly finding?: "confirmed-finding" | "potential-finding";
  readonly findingReason?: string;
  readonly passReason: string;
  readonly missing: AuditMissingReason;
  readonly missingReason: string;
  readonly emptyReason: string;
  readonly counts: (readiness: AuditReadinessInventory) => {
    readonly applicable: boolean;
    readonly affected: number;
    readonly unknown: number;
    readonly incomplete?: boolean;
    readonly possibleReason?: string;
  };
}

function inventoryChecks(
  context: AuditContext,
  ...checks: readonly InventoryCheck[]
) {
  const {
    input: { environment, inventory, policy, readiness },
    at,
  } = context;
  const revision =
    policy && isCompiledPolicy(policy) && policy.document.rp === environment.rp
      ? revisionAt(policy, at)
      : undefined;
  return checks.map((check): AuditCheck => {
    const target: Target = {
      component: null,
      condition: check.condition,
      requiredFacts: check.facts,
    };
    if (!inventory)
      return unresolved(
        target,
        "No inventory is selected.",
        ["inventory-absent"],
        [],
        "unknown",
      );
    if (inventory.rp !== environment.rp)
      return unresolved(
        target,
        "The inventory names a different RP.",
        ["inventory-rp-mismatch"],
        [],
        "unknown",
      );
    if (policyInstant(inventory.asOf) !== at)
      return unresolved(
        target,
        "The inventory names a different snapshot.",
        ["inventory-snapshot-mismatch"],
        [],
        "unknown",
      );
    const evidence: AuditEvidence[] = check.tables.map(
      (table) => tables[table],
    );
    const needsPolicy = check.facts.includes("policy-revision");
    if (needsPolicy) {
      if (!policy)
        return unresolved(
          target,
          "No policy is selected.",
          ["policy-absent"],
          evidence,
          "unknown",
        );
      if (!isCompiledPolicy(policy))
        return unresolved(
          target,
          "The policy was not compiled.",
          ["policy-uncompiled"],
          evidence,
          "unknown",
        );
      if (policy.document.rp !== environment.rp)
        return unresolved(
          target,
          "The policy names a different RP.",
          ["policy-rp-mismatch"],
          evidence,
          "unknown",
        );
      if (!revision)
        return unresolved(
          target,
          "No policy revision applies at the snapshot.",
          ["policy-revision-absent"],
          evidence,
          "unknown",
        );
      evidence.push({
        kind: "policy-revision",
        id: revision.id,
        effective: revision.effective,
      });
    }
    if (!readiness)
      return unresolved(
        target,
        "The selected inventory was not evaluated.",
        ["inventory-readiness-absent"],
        evidence,
        "unknown",
      );
    if (
      readiness.inventory.rp !== inventory.rp ||
      policyInstant(readiness.inventory.asOf) !== at ||
      readiness.inventory.included !== inventory.included ||
      readiness.inventory.declared !== inventory.declared ||
      readiness.inventory.omitted !== inventory.omitted ||
      readiness.inventory.coverage !== inventory.coverage ||
      readiness.accounts.total !== inventory.included ||
      (needsPolicy && readiness.policy !== policy)
    )
      return unresolved(
        target,
        "The inventory counts do not match the selected inputs.",
        ["inventory-readiness-mismatch"],
        evidence,
        "unknown",
      );
    const { applicable, affected, unknown, incomplete, possibleReason } =
      check.counts(readiness);
    const denominator =
      check.unit === "accounts"
        ? readiness.accounts.total
        : check.unit === "credential-rows"
          ? readiness.credentials.total
          : readiness.sessions.total;
    const impact = { unit: check.unit, affected, unknown, denominator };
    const missing = unknown > 0 || incomplete ? [check.missing] : [];
    if (affected > 0 && check.finding && check.findingReason)
      return {
        ...evaluated(
          target,
          check.finding,
          check.finding === "confirmed-finding" ? "high" : "medium",
          check.findingReason,
          evidence,
          missing,
        ),
        impact,
      };
    if (possibleReason)
      return {
        ...evaluated(
          target,
          "potential-finding",
          "low",
          possibleReason,
          evidence,
          missing,
        ),
        impact,
      };
    if (missing.length > 0)
      return {
        ...unresolved(
          target,
          check.missingReason,
          missing,
          evidence,
          applicable ? "applicable" : "unknown",
        ),
        impact,
      };
    if (!applicable) return notApplicable(target, check.emptyReason, evidence);
    return {
      ...evaluated(target, "pass", "high", check.passReason, evidence),
      impact,
    };
  });
}

const algorithm: InventoryCheck = {
  condition: "stored-key-mapping",
  facts: ["credential-inventory"],
  tables: ["credentials"],
  unit: "credential-rows",
  finding: "confirmed-finding",
  findingReason:
    "The inventory reports unreadable keys, unmapped IDs, or contradictory key parameters.",
  passReason:
    "The recorded keys have readable algorithm and key type mappings.",
  missing: "credential-inventory-incomplete",
  missingReason:
    "Some keys or key parameters are not recorded or mapped in the supplied evidence.",
  emptyReason: "The included accounts have no credential rows.",
  counts: ({ accounts, credentials }) => ({
    applicable: credentials.total > 0,
    affected: credentials.mappingIssue,
    unknown: credentials.mappingUnknown,
    incomplete: accounts.incompleteCredentials > 0,
  }),
};

const proof: InventoryCheck = {
  condition: "replacement-proof",
  facts: ["policy-revision", "credential-inventory", "replacement-proof"],
  tables: ["credentials"],
  unit: "credential-rows",
  finding: "potential-finding",
  findingReason:
    "Some pending or active targets lack qualifying separate proof after persistence. A pending target does not show premature retirement.",
  passReason:
    "Recorded pending or active targets have qualifying separate proof after persistence.",
  missing: "replacement-proof-unverified",
  missingReason:
    "The recorded target, proof, or persistence evidence is incomplete.",
  emptyReason: "No pending or active target is recorded.",
  counts: ({ accounts, credentials, policy }) => ({
    applicable: credentials.target > 0,
    affected: credentials.unproven,
    unknown: credentials.proofUnknown + credentials.targetUnknown,
    incomplete:
      (policy?.document.targets.length ?? 0) > 0 &&
      accounts.incompleteCredentials > 0,
  }),
};

const lineage: InventoryCheck = {
  condition: "replacement-lineage",
  facts: ["policy-revision", "replacement-proof", "credential-lineage"],
  tables: ["credentials"],
  unit: "credential-rows",
  finding: "potential-finding",
  findingReason:
    "An active incident affects authority for a target with separate proof.",
  passReason:
    "The recorded lineage is complete and has no known incident exposure for targets with separate proof.",
  missing: "credential-lineage-unverified",
  missingReason:
    "The evidence does not establish lineage or incident independence for some targets.",
  emptyReason: "No target has separate proof to assess with lineage.",
  counts: ({ accounts, credentials, policy }) => ({
    applicable: credentials.lineageReviewed > 0,
    affected: credentials.suspectLineage,
    unknown:
      credentials.lineageUnknown +
      credentials.targetUnknown +
      credentials.lineageApplicabilityUnknown,
    incomplete:
      (policy?.document.targets.length ?? 0) > 0 &&
      accounts.incompleteCredentials > 0,
  }),
};

const loss: InventoryCheck = {
  condition: "source-refusal-loss",
  facts: ["policy-revision", "account-path-evidence"],
  tables: ["accounts", "credentials", "methods"],
  unit: "accounts",
  finding: "confirmed-finding",
  findingReason:
    "The assessed refusal leaves some included accounts without a qualifying direct path in the model.",
  passReason:
    "The same-snapshot comparison shows no loss of direct access attributable to refusal.",
  missing: "account-path-evidence-incomplete",
  missingReason:
    "Direct access is unresolved. The model cannot establish dependence on the refused sources.",
  emptyReason:
    "No current source algorithm can be refused for the included accounts.",
  counts: ({ accounts, refusesSources }) => ({
    applicable: accounts.total > 0 && refusesSources,
    affected: accounts.directLoss,
    unknown: accounts.possibleDirectLoss + accounts.directLossUnknown,
    ...(accounts.possibleDirectLoss > 0
      ? {
          possibleReason:
            "Refusal may remove direct access. Current path evidence does not establish the loss.",
        }
      : {}),
  }),
};

function onFile(dormant: boolean): InventoryCheck {
  return {
    condition: dormant ? "dormant-source-only-on-file" : "source-only-on-file",
    facts: ["policy-revision", "credential-inventory"],
    tables: ["accounts", "credentials"],
    unit: "accounts",
    finding: "potential-finding",
    findingReason: dormant
      ? "Some dormant accounts have only source credentials on file. The rows do not establish a loss of direct access."
      : "Some included accounts have only source credentials on file. The rows do not establish a loss of direct access.",
    passReason: dormant
      ? "The recorded credentials show no dormant source-only accounts."
      : "The recorded credentials show no source-only accounts.",
    missing: "account-path-evidence-incomplete",
    missingReason: dormant
      ? "Some credential lists, algorithm IDs, or activity states are unknown."
      : "Some credential lists or algorithm IDs are unknown.",
    emptyReason:
      "The policy lists no source algorithms, or there are no included accounts.",
    counts: ({ accounts, policy }) => ({
      applicable:
        accounts.total > 0 && (policy?.document.sources.length ?? 0) > 0,
      affected: dormant ? accounts.dormantSourceOnly : accounts.sourceOnly,
      unknown: dormant
        ? accounts.dormantSourceOnlyUnknown
        : accounts.sourceOnlyUnknown,
    }),
  };
}
const sourceOnly = onFile(false);
const dormantSourceOnly = onFile(true);

function recovery(projected: boolean): InventoryCheck {
  const basis = projected
    ? "under the modeled source refusal"
    : "under the current policy";
  return {
    condition: projected
      ? "independent-recovery-under-refusal"
      : "independent-recovery-current",
    facts: ["policy-revision", "account-path-evidence"],
    tables: ["accounts", "methods"],
    unit: "accounts",
    finding: "confirmed-finding",
    findingReason: `Some included accounts have no qualifying independent recovery path ${basis}.`,
    passReason: `Each included account has a qualifying independent recovery path ${basis}.`,
    missing: "account-path-evidence-incomplete",
    missingReason: `The supplied evidence does not establish independent recovery for some included accounts ${basis}.`,
    emptyReason: projected
      ? "No included account or no current source algorithm to refuse."
      : "No account is included.",
    counts: ({ accounts, refusesSources }) => ({
      applicable: accounts.total > 0 && (!projected || refusesSources),
      affected: projected
        ? accounts.refusalNoRecovery
        : accounts.currentNoRecovery,
      unknown: projected
        ? accounts.refusalRecoveryUnknown
        : accounts.currentRecoveryUnknown,
    }),
  };
}

const currentRecovery = recovery(false);
const projectedRecovery = recovery(true);

const weakMethod: InventoryCheck = {
  condition: "weak-method-assurance",
  facts: ["policy-revision", "account-path-evidence"],
  tables: ["accounts", "methods"],
  unit: "accounts",
  finding: "confirmed-finding",
  findingReason:
    "Observed method assurance fails the current policy requirement for some included accounts.",
  passReason: "No evaluated method has an observed assurance failure.",
  missing: "account-path-evidence-incomplete",
  missingReason: "Some method lists or observations are incomplete.",
  emptyReason: "The included accounts have no recorded methods.",
  counts: ({ accounts }) => ({
    applicable: accounts.withMethod > 0,
    affected: accounts.weakMethod,
    unknown: accounts.weakMethodUnknown,
  }),
};

const sessions: InventoryCheck = {
  condition: "incident-session-authority",
  facts: ["policy-revision", "session-inventory", "credential-lineage"],
  tables: ["sessions", "credentials"],
  unit: "recorded-sessions",
  finding: "confirmed-finding",
  findingReason:
    "Under the selected policy, an active incident affects recorded authority for sessions with live validity windows.",
  passReason:
    "No known incident affects authority for the recorded live sessions.",
  missing: "session-authority-unverified",
  missingReason:
    "Some recorded sessions lack a known validity window, verified authority, or verified incident history.",
  emptyReason: "No recorded session is in scope for the incident check.",
  counts: ({ sessions }) => ({
    applicable: sessions.total > sessions.expired,
    affected: sessions.suspect,
    unknown: sessions.review,
  }),
};

const sessionCoverage: InventoryCheck = {
  condition: "incident-session-coverage",
  facts: ["policy-revision", "session-inventory"],
  tables: ["accounts", "sessions"],
  unit: "accounts",
  passReason:
    "The inventory reports complete session coverage for the included accounts.",
  missing: "session-inventory-incomplete",
  missingReason:
    "Session inventory coverage is incomplete for some included accounts. The number of unrecorded sessions is unknown.",
  emptyReason:
    "No session inventory coverage check applies to the included accounts.",
  counts: ({ reviewsSessions, accounts }) => ({
    applicable: accounts.total > 0 && reviewsSessions,
    affected: 0,
    unknown: accounts.incompleteSessions,
  }),
};

export const inventoryAuditRules = {
  "ALG-INVENTORY": {
    revision: "1",
    severity: "medium",
    ownerRole: "Inventory owner",
    remediation:
      "Record the actual algorithm and key parameters for each stored credential.",
    retest:
      "Repeat the inventory of stored keys and check the mappings against the recorded parameters.",
    limitation:
      "Storage metadata does not establish verifier support or successful use.",
    evaluate: (context) => ({ checks: inventoryChecks(context, algorithm) }),
  },
  "LIFE-PROOF": {
    revision: "1",
    severity: "high",
    ownerRole: "Credential lifecycle owner",
    remediation:
      "Record persistence and later proof separately. Verify the replacement lineage before considering retirement.",
    retest:
      "Check the records for an interrupted enrollment and for a later successful proof.",
    limitation:
      "A retired row does not show whether retirement was safe. This check does not authorize retirement.",
    evaluate: (context) => ({
      checks: inventoryChecks(context, proof, lineage),
    }),
  },
  ACCESS: {
    revision: "1",
    severity: "high",
    ownerRole: "Identity owner",
    remediation:
      "Verify an independent direct path for affected accounts or defer planned source retirement.",
    retest:
      "Compare direct access with and without source refusal on the same scoped snapshot.",
    limitation:
      "The model includes only the reported accounts. It does not perform refusal or prove that a user lost access.",
    evaluate: (context) => ({
      checks: inventoryChecks(context, loss, sourceOnly, dormantSourceOnly),
    }),
  },
  REC: {
    revision: "1",
    severity: "medium",
    ownerRole: "Recovery owner",
    remediation:
      "Verify recovery availability, assurance, and independence from refused sources and active incidents.",
    retest:
      "Repeat the scoped audit with current method evidence and complete method coverage.",
    limitation:
      "Evidence of recovery eligibility does not show a completed recovery.",
    evaluate: (context) => ({
      checks: inventoryChecks(
        context,
        currentRecovery,
        projectedRecovery,
        weakMethod,
      ),
    }),
  },
  SESSION: {
    revision: "1",
    severity: "high",
    ownerRole: "Incident response owner",
    remediation:
      "Review session authority, lineage, and unknown coverage under the current incident policy.",
    retest:
      "Record a scoped authority review and confirm refusal in an approved test.",
    limitation:
      "Inventory records do not show actual session re-evaluation or unauthorized acceptance.",
    evaluate: (context) => ({
      checks: inventoryChecks(context, sessions, sessionCoverage),
    }),
  },
} satisfies Readonly<
  Record<
    "ALG-INVENTORY" | "LIFE-PROOF" | "ACCESS" | "REC" | "SESSION",
    CompiledRule
  >
>;
