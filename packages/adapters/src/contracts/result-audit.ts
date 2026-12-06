import {
  allowsSourcePattern,
  auditEncodings,
  auditOperations,
  auditRepresentations,
  auditRuleIds,
  auditSourceLanguages,
  auditSourcePatterns,
  auditUnits,
} from "@latchmap/core/audit-input";
import { lanes, operations } from "@latchmap/core/capabilities";
import { confidenceLevels, evidenceClasses } from "@latchmap/core/vocabulary";
import { z } from "zod";
import {
  invalidArithmetic,
  nestedDisposition,
  reportCode,
  reportText,
} from "./result-fields.ts";
import {
  algId,
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

const rule = z.enum(auditRuleIds);
const revision = z.literal("1");
const scope = { rule, revision, component: alias.nullable(), rp: alias };
const waiver = z.strictObject({
  ...scope,
  condition: reportCode.max(192),
  environment: alias,
  owner: alias,
  issue: alias,
  id: alias,
  state: z.enum(["active", "expired"]),
  expiresAt: utc,
});
const position = count.min(1);
const span = z
  .strictObject({
    startLine: position,
    startColumn: position,
    endLine: position,
    endColumn: position,
  })
  .superRefine((item, ctx) => {
    if (
      item.endLine < item.startLine ||
      (item.endLine === item.startLine && item.endColumn < item.startColumn)
    ) {
      invalidArithmetic(ctx, ["endLine"]);
    }
  });
const provenance = {
  source: alias,
  at: utc,
  version: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/)
    .nullable(),
  artifactDigest: sha256Hex.nullable(),
  span: span.optional(),
};
const provenanceKind = z.enum(["declared", "observed", "static-source"]);
const representation = {
  representation: z.enum(auditRepresentations),
  unit: z.enum(auditUnits),
  encoding: z.enum(auditEncodings),
  field: alias,
};
const sizeScope = {
  ...representation,
  id: alias,
  component: alias,
  operation: z.enum(auditOperations),
  coverage,
  provenance: z.strictObject({ ...provenance, kind: provenanceKind }),
};
const specimen = z.literal("inert-padding").optional();
const pattern = z.enum(auditSourcePatterns);
const inventoryTable = z.enum([
  "accounts",
  "credentials",
  "methods",
  "sessions",
]);
const evidence = z.discriminatedUnion("kind", [
  z.strictObject({
    ...sizeScope,
    kind: z.literal("schema-limit"),
    limit: count.nullable(),
    boundary: z.enum(["inclusive", "unknown"]),
    constraint: z.enum(["maximum", "fixed-width"]).optional(),
  }),
  z.strictObject({
    ...sizeScope,
    kind: z.literal("size-observation"),
    alg: algId.nullable(),
    length: count.nullable(),
    bound: z.enum(["measured", "lower-bound"]),
    specimen,
  }),
  z.strictObject({
    ...sizeScope,
    kind: z.literal("round-trip-observation"),
    before: count.nullable(),
    after: count.nullable(),
    integrity: z.enum(["identical", "changed", "unknown"]),
    leadingZero: z.enum(["preserved", "lost", "not-tested", "not-applicable"]),
    specimen,
  }),
  z.strictObject({
    kind: z.literal("source-pattern"),
    id: alias,
    pattern,
    matches: count,
    uncovered: count,
  }),
  z.strictObject({
    kind: z.literal("published-size"),
    id: z.literal("RFC9964"),
    alg: z.literal([-48, -49, -50]),
    representation: z.enum(["raw-public-key", "signature"]),
    encoding: z.enum(["binary", "base64url"]),
    unit: z.enum(["bytes", "characters"]),
    length: count.min(1),
  }),
  z.strictObject({
    kind: z.literal("capability-target"),
    id: alias,
    operation: z.enum(operations),
    alg: algId,
    lane: z.enum(lanes),
    required: z.enum(["observed", "documented"]),
    maxAgeMs: count.min(1),
  }),
  z.strictObject({
    kind: z.literal("policy-revision"),
    id: alias,
    effective: utc,
  }),
  z.strictObject({
    kind: z.literal("policy-incident"),
    id: alias,
    effective: utc,
  }),
  z.strictObject({
    kind: z.literal("capability"),
    id: alias,
    source: alias,
    at: utc,
    evidenceClass: z.enum(evidenceClasses),
    qualification: z
      .enum([
        "ALGORITHM_MISMATCH",
        "OPERATION_MISMATCH",
        "LANE_MISMATCH",
        "LANE_CANNOT_TEST",
        "INCOMPLETE_SCOPE",
        "INCOMPATIBLE_KEY_PARAMETERS",
        "SCOPE_MISMATCH",
        "KEY_MISMATCH",
        "PEER_MISMATCH",
        "FUTURE_EVIDENCE",
        "SUPERSEDED",
        "EXPIRED_EVIDENCE",
        "STALE_EVIDENCE",
        "SUBTYPE_MISMATCH",
        "STANDARD_ONLY",
        "EXPERIMENTAL_ONLY",
        "ASSUMPTION_ONLY",
        "IMPORTED_FACT",
        "MODELED_ONLY",
        "INCONCLUSIVE",
        "INCOMPLETE_STEPS",
        "CONTRADICTORY_STEPS",
        "DOCUMENTED_ONLY",
        "DOCUMENTED_POSITIVE",
        "DOCUMENTED_NEGATIVE",
        "OBSERVED_POSITIVE",
        "OBSERVED_NEGATIVE",
      ])
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("inventory-table"),
    id: inventoryTable,
    path: z.enum([
      "/inventory/accounts",
      "/inventory/credentials",
      "/inventory/methods",
      "/inventory/sessions",
    ]),
  }),
  z.strictObject({
    ...provenance,
    kind: z.literal("configuration"),
    id: alias,
    provenance: provenanceKind,
    coverage,
    valueGroup: count.min(1).nullable(),
  }),
]);

const fact = z.enum([
  "policy-revision",
  "capability-evidence",
  "configuration",
  "observed-configuration",
  "roster-omitted-count",
  "policy-history-anchor",
  "capability-target",
  "verified-capability",
  "credential-inventory",
  "account-path-evidence",
  "replacement-proof",
  "credential-lineage",
  "session-inventory",
  "schema-limit",
  "size-observation",
  "round-trip-observation",
  "source-inspection",
]);
const missingReason = z.enum([
  "policy-absent",
  "policy-uncompiled",
  "policy-rp-mismatch",
  "policy-revision-absent",
  "capabilities-absent",
  "capability-scope-mismatch",
  "capability-outside-snapshot",
  "components-unknown",
  "operations-unknown",
  "configuration-absent",
  "configuration-value-unknown",
  "configuration-comparison-absent",
  "observed-configuration-absent",
  "inventory-absent",
  "inventory-rp-mismatch",
  "inventory-snapshot-mismatch",
  "roster-omitted-count-unknown",
  "policy-history-unverified",
  "configuration-not-current",
  "capability-target-absent",
  "capability-exact-evidence-absent",
  "capability-qualification-unknown",
  "inventory-readiness-absent",
  "inventory-readiness-mismatch",
  "credential-inventory-incomplete",
  "account-path-evidence-incomplete",
  "replacement-proof-unverified",
  "credential-lineage-unverified",
  "session-inventory-incomplete",
  "session-authority-unverified",
  "incident-algorithm-membership-unknown",
  "size-limit-absent",
  "size-limit-unknown",
  "size-limit-conflict",
  "size-observation-absent",
  "size-observation-unknown",
  "size-encoding-or-unit-unknown",
  "size-scope-version-unknown",
  "size-boundary-unknown",
  "size-lower-bound-only",
  "size-envelope-unmeasured",
  "size-round-trip-unknown",
  "audit-source-not-selected",
  "source-pattern-uncovered",
  "static-limit-not-observed",
]);
const outcomeFields = {
  ...scope,
  condition: reportCode,
  severity: z.enum(["info", "low", "medium", "high", "critical"]),
  confidence: z.strictObject({
    level: z.enum(confidenceLevels),
    reason: reportText,
  }),
  requiredFacts: z.array(fact),
  missingReasons: z.array(missingReason),
  evidence: z.array(evidence),
  impact: z
    .strictObject({
      unit: z.enum(["accounts", "credential-rows", "recorded-sessions"]),
      affected: count,
      denominator: count,
      unknown: count,
    })
    .optional(),
  limitation: reportText,
  ownerRole: z.enum([
    "Evidence owner",
    "Component owner",
    "Inventory owner",
    "Credential engineer",
    "Registration owner",
    "Verifier owner",
    "Lifecycle owner",
    "Credential lifecycle owner",
    "Identity owner",
    "Recovery owner",
    "Policy owner",
    "Incident response owner",
    "Compatibility owner",
    "Storage or transport owner",
  ]),
  remediation: reportText,
  retest: reportText,
  waiver: waiver.nullable(),
};
const outcome = z.discriminatedUnion("disposition", [
  z.strictObject({
    ...outcomeFields,
    disposition: z.literal("evaluated"),
    status: z.enum(["pass", "confirmed-finding", "potential-finding"]),
    applicability: z.literal("applicable"),
  }),
  z.strictObject({
    ...outcomeFields,
    disposition: z.literal("unresolved"),
    status: z.literal("not-evaluated"),
    applicability: z.enum(["applicable", "unknown"]),
  }),
  z.strictObject({
    ...outcomeFields,
    disposition: z.literal("excluded"),
    status: z.literal("not-evaluated"),
    applicability: z.literal("not-assessed"),
  }),
  z.strictObject({
    ...outcomeFields,
    disposition: z.literal("not-applicable"),
    status: z.literal("not-applicable"),
    applicability: z.literal("not-applicable"),
  }),
]);

const sourceFields = {
  id: alias,
  component: alias,
  language: z.enum(auditSourceLanguages),
};
const sourceReceipt = z.discriminatedUnion("state", [
  z.strictObject({ ...sourceFields, state: z.literal("not-selected") }),
  z.strictObject({
    ...sourceFields,
    state: z.literal("inspected"),
    bytes: count,
    sha256: sha256Hex,
    patterns: z
      .array(
        z.strictObject({
          pattern,
          status: z.enum(["matched", "no-match", "uncovered"]),
          matches: count,
          gaps: z.array(
            z.strictObject({
              reason: z.enum([
                "parse-error",
                "unsupported-syntax",
                "dynamic-value",
                "ambiguous-order",
                "unbound-field",
                "invalid-utf8",
              ]),
              span: span.nullable(),
            }),
          ),
        }),
      )
      .max(auditSourcePatterns.length),
  }),
]);
const checkCounts = z.strictObject({
  evaluated: count,
  applicableOrUnresolved: count,
  excluded: count,
  notApplicable: count,
});
const auditFields = z.strictObject({
  kind: z.literal("result"),
  schemaVersion,
  command: z.literal("audit"),
  basis: z.literal("declared-evidence"),
  catalogVersion: revision,
  asOf: utc,
  rp: alias,
  environment: alias,
  gateAt: utc,
  outcomes: z.array(outcome),
  coverage: z.strictObject({
    global: checkCounts,
    byRule: z.record(rule, checkCounts),
  }),
  population: z
    .strictObject({
      asOf: utc,
      rp: alias,
      included: count,
      declared: count.nullable(),
      omitted: count.nullable(),
      coverage,
    })
    .optional(),
  expiredWaivers: z.array(waiver).max(512),
  inputDigests: z.strictObject({
    environment: sha256Hex,
    inventory: sha256Hex.nullable(),
    policy: sha256Hex.nullable(),
    historyAnchor: sha256Hex.nullable(),
    capabilities: sha256Hex.nullable(),
    rules: sha256Hex.nullable(),
  }),
  sources: z.array(sourceReceipt).max(64),
});

type AuditFields = z.infer<typeof auditFields>;
type Outcome = z.infer<typeof outcome>;
type Waiver = z.infer<typeof waiver>;
type Counts = z.infer<typeof checkCounts>;

function emptyCounts(): Counts {
  return {
    evaluated: 0,
    applicableOrUnresolved: 0,
    excluded: 0,
    notApplicable: 0,
  };
}

function tally(totals: Counts, disposition: Outcome["disposition"]) {
  if (disposition === "evaluated") totals.evaluated++;
  if (disposition === "evaluated" || disposition === "unresolved")
    totals.applicableOrUnresolved++;
  if (disposition === "excluded") totals.excluded++;
  if (disposition === "not-applicable") totals.notApplicable++;
}

function sameCounts(a: Counts, b: Counts) {
  return (
    a.evaluated === b.evaluated &&
    a.applicableOrUnresolved === b.applicableOrUnresolved &&
    a.excluded === b.excluded &&
    a.notApplicable === b.notApplicable
  );
}

function scopeKey(item: Pick<Outcome, "rule" | "component" | "condition">) {
  return `${item.rule}/${item.component ?? ""}/${item.condition}`;
}

export function auditHasVisibleEvidenceGap(report: AuditFields) {
  const {
    population,
    sources,
    outcomes,
    coverage: { global },
  } = report;
  return (
    sources.length > 0 ||
    global.excluded > 0 ||
    global.evaluated < global.applicableOrUnresolved ||
    outcomes.some((item) => item.missingReasons.length > 0) ||
    (population !== undefined &&
      (population.coverage !== "complete" ||
        population.declared === null ||
        population.omitted !== 0))
  );
}

function checkAudit(report: AuditFields, ctx: z.RefinementCtx) {
  const { asOf, rp, gateAt, environment, population, inputDigests } = report;
  const reject = (path: (string | number)[]) => invalidArithmetic(ctx, path);
  if (gateAt < asOf) reject(["gateAt"]);
  if ((population === undefined) !== (inputDigests.inventory === null))
    reject(["population"]);
  if (
    population &&
    (population.rp !== rp ||
      population.asOf !== asOf ||
      (population.coverage === "complete" &&
        population.omitted !== null &&
        population.omitted > 0) ||
      (population.declared === null
        ? population.omitted !== null
        : population.declared < population.included ||
          population.omitted !== population.declared - population.included))
  )
    reject(["population"]);

  const expiredIds = new Set<string>();
  const expiredByScope = new Map<string, Waiver>();
  function waiverInScope(item: Waiver) {
    return (
      inputDigests.rules !== null &&
      item.rp === rp &&
      item.environment === environment &&
      item.state === (item.expiresAt <= gateAt ? "expired" : "active")
    );
  }
  for (const [index, item] of report.expiredWaivers.entries()) {
    const key = scopeKey(item);
    if (
      item.state !== "expired" ||
      !waiverInScope(item) ||
      expiredIds.has(item.id) ||
      expiredByScope.has(key)
    ) {
      reject(["expiredWaivers", index]);
    }
    expiredIds.add(item.id);
    expiredByScope.set(key, item);
  }

  const sources = new Map<string, z.infer<typeof sourceReceipt>>();
  const pendingPatterns = new Map<string, [number, number]>();
  for (const [index, source] of report.sources.entries()) {
    if (sources.has(source.id)) reject(["sources", index, "id"]);
    sources.set(source.id, source);
    if (source.state !== "inspected") continue;
    for (const [j, result] of source.patterns.entries()) {
      const key = `${source.id}/${result.pattern}`;
      const expected = result.gaps.length
        ? "uncovered"
        : result.matches
          ? "matched"
          : "no-match";
      if (
        !allowsSourcePattern(source.language, result.pattern, true) ||
        result.status !== expected ||
        pendingPatterns.has(key)
      ) {
        reject(["sources", index, "patterns", j]);
      }
      pendingPatterns.set(key, [index, j]);
    }
  }

  const global = emptyCounts();
  const byRule = new Map<Outcome["rule"], Counts>();
  const seenScopes = new Set<string>();
  const activeIds = new Set<string>();
  const denominators = new Map<string, number>();
  for (const [i, item] of report.outcomes.entries()) {
    const path = ["outcomes", i];
    const key = scopeKey(item);
    if (item.rp !== rp || seenScopes.has(key)) reject(path);
    seenScopes.add(key);
    tally(global, item.disposition);
    let ruleCounts = byRule.get(item.rule);
    if (!ruleCounts) {
      ruleCounts = emptyCounts();
      byRule.set(item.rule, ruleCounts);
    }
    tally(ruleCounts, item.disposition);

    if (
      (item.disposition === "excluded" &&
        (item.rule !== "DATA-CONFIG" ||
          item.component === null ||
          inputDigests.rules === null ||
          item.evidence.length > 0)) ||
      ((item.disposition === "excluded" ||
        item.disposition === "not-applicable") &&
        item.missingReasons.length > 0)
    ) {
      reject([...path, "disposition"]);
    }
    if (item.impact) {
      const { unit, denominator, unknown, affected } = item.impact;
      const prior = denominators.get(unit);
      if (
        affected > denominator ||
        unknown > denominator ||
        population === undefined ||
        (unit === "accounts" && denominator !== population.included) ||
        (prior !== undefined && prior !== denominator) ||
        item.component !== null ||
        (item.disposition !== "evaluated" && item.disposition !== "unresolved")
      ) {
        reject([...path, "impact"]);
      }
      denominators.set(unit, denominator);
    }
    const expired = expiredByScope.get(key);
    const finding =
      item.status === "confirmed-finding" ||
      item.status === "potential-finding";
    const attached = item.waiver;
    if (attached) {
      if (
        !finding ||
        scopeKey(attached) !== key ||
        !waiverInScope(attached) ||
        (attached.state === "expired"
          ? !expired ||
            attached.id !== expired.id ||
            attached.expiresAt !== expired.expiresAt ||
            attached.owner !== expired.owner ||
            attached.issue !== expired.issue
          : expired !== undefined ||
            expiredIds.has(attached.id) ||
            activeIds.has(attached.id))
      ) {
        reject([...path, "waiver"]);
      }
      if (attached.state === "active") activeIds.add(attached.id);
    } else if (finding && expired !== undefined) reject([...path, "waiver"]);

    for (const [j, entry] of item.evidence.entries()) {
      const where = [...path, "evidence", j];
      switch (entry.kind) {
        case "policy-revision":
        case "policy-incident":
          if (entry.effective > asOf || inputDigests.policy === null)
            reject(where);
          break;
        case "capability":
          if (
            entry.at > asOf !== (entry.qualification === "FUTURE_EVIDENCE") ||
            inputDigests.capabilities === null
          )
            reject(where);
          break;
        case "capability-target":
          if (
            (item.rule !== "CAP" && item.rule !== "VER") ||
            item.component === null ||
            item.condition !== `target-${entry.id}`
          )
            reject(where);
          break;
        case "inventory-table":
          if (
            entry.path !== `/inventory/${entry.id}` ||
            population === undefined
          )
            reject(where);
          break;
        case "source-pattern": {
          const source = sources.get(entry.id);
          const result =
            source?.state === "inspected"
              ? source.patterns.find((row) => row.pattern === entry.pattern)
              : undefined;
          const patternKey = `${entry.id}/${entry.pattern}`;
          if (
            !result ||
            source?.component !== item.component ||
            item.rule !== "DATA-SOURCE" ||
            item.condition !== `source-pattern-${entry.pattern}-${entry.id}` ||
            !pendingPatterns.delete(patternKey) ||
            result.matches !== entry.matches ||
            result.gaps.length !== entry.uncovered ||
            item.disposition !==
              (result.status === "uncovered" ? "unresolved" : "evaluated") ||
            (item.disposition === "evaluated" && item.status !== "pass")
          )
            reject(where);
          break;
        }
        case "configuration":
          if (entry.at > asOf || item.component === null) reject(where);
          break;
        case "round-trip-observation":
        case "schema-limit":
        case "size-observation":
          if (
            entry.kind === "round-trip-observation" &&
            ((entry.integrity === "identical" &&
              ((entry.before !== null &&
                entry.after !== null &&
                entry.before !== entry.after) ||
                entry.leadingZero === "lost")) ||
              (entry.before === 0 &&
                (entry.leadingZero === "lost" ||
                  entry.leadingZero === "preserved")))
          )
            reject(where);
          if (
            entry.provenance.at > asOf ||
            item.rule !== "SIZE" ||
            entry.component !== item.component
          )
            reject(where);
          break;
      }
    }
  }
  for (const [index, j] of pendingPatterns.values())
    reject(["sources", index, "patterns", j]);
  if (!sameCounts(report.coverage.global, global))
    reject(["coverage", "global"]);
  const empty = emptyCounts();
  for (const id of auditRuleIds) {
    if (!sameCounts(report.coverage.byRule[id], byRule.get(id) ?? empty))
      reject(["coverage", "byRule", id]);
  }
}

export const auditPayload = auditFields.superRefine(checkAudit);
export const auditReport = auditFields
  .extend({ disposition: nestedDisposition })
  .superRefine((report, ctx) => {
    checkAudit(report, ctx);
    if (
      report.disposition.evidence === "complete" &&
      auditHasVisibleEvidenceGap(report)
    ) {
      invalidArithmetic(ctx, ["disposition", "evidence"]);
    }
  });
