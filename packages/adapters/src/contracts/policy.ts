import { checkPolicyDocument } from "@latchmap/core/policy-history";
import {
  policyActions,
  type PolicyDigests,
  type PolicyDocument,
  type PolicyIncident,
} from "@latchmap/core/policy-types";
import { z } from "zod";
import { canonicalJson, compareAliases, payloadDigest } from "./canonical.ts";
import { validated } from "./checked.ts";
import { alias, algId, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

export const policyHistoryAnchor = z.strictObject({
  kind: z.literal("policy-history-anchor"),
  schemaVersion,
  rp: alias,
  head: sha256Hex.nullable(),
  policyDigest: sha256Hex,
});

const algorithms = z.array(algId).meta({ uniqueItems: true });
const cohorts = z.array(alias).min(1).meta({ uniqueItems: true }).nullable();
const requirement = z.strictObject({
  requireUV: z.boolean(),
  requirePhishingResistance: z.boolean(),
  maxAgeMs: count.min(1),
});
const profile = z.strictObject({
  id: alias,
  requirements: z.strictObject({
    register: requirement,
    authenticate: requirement,
    proof: requirement,
    "enroll-authority": requirement,
    "sensitive-session": requirement,
    retire: requirement,
    recover: requirement,
  }),
});
const restriction = z.strictObject({
  alg: algId,
  actions: z.array(z.enum(policyActions)).min(1).meta({ uniqueItems: true }),
  cohorts,
  from: utc.nullable(),
  until: utc.nullable(),
  requireUV: z.boolean(),
});
const revision = z.strictObject({
  id: alias,
  effective: utc,
  mode: z.enum(["ordinary", "freeze", "retirement-only"]),
  register: algorithms,
  authenticate: algorithms,
  deprecatedForRegistration: algorithms,
  distrust: algorithms,
  restrictions: z.array(restriction),
  eligibleCohorts: cohorts,
  retirement: z.enum(["after-proof", "disabled"]),
});
const incident = z.strictObject({
  id: alias,
  effective: utc,
  suspectedSince: utc.nullable(),
  selector: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("algorithm"), alg: algId }),
    z.strictObject({
      kind: z.literal("key-family"),
      keyType: z.enum(["EC2", "RSA", "OKP"]),
      curve: alias.nullable(),
      algorithms,
      unresolvedAlgorithms: algorithms,
    }),
  ]),
  priorDigest: sha256Hex.nullable(),
  rationale: z
    .string()
    .regex(/\S/u)
    .regex(/^[\s\S]{1,256}$/u)
    .refine((text) => text.isWellFormed()),
}) satisfies z.ZodType<PolicyIncident>;
const policyWire = z.strictObject({
  kind: z.literal("policy"),
  schemaVersion,
  rp: alias,
  sources: algorithms,
  targets: algorithms,
  profiles: z.array(profile).min(1),
  revisions: z.array(revision).min(1),
  incidents: z.array(incident),
}) satisfies z.ZodType<PolicyDocument>;

function numeric(a: number, b: number) {
  return a - b;
}

function normalizeIncident(entry: z.output<typeof incident>) {
  if (entry.selector.kind === "key-family") {
    entry.selector.algorithms.sort(numeric);
    entry.selector.unresolvedAlgorithms.sort(numeric);
  }
  return entry;
}

// Zod owns these arrays. Keep preferences, revisions and incidents in wire order.
function normalizePolicy(doc: z.output<typeof policyWire>) {
  doc.sources.sort(numeric);
  doc.targets.sort(numeric);
  doc.profiles.sort((a, b) => compareAliases(a.id, b.id));
  for (const r of doc.revisions) {
    r.authenticate.sort(numeric);
    r.deprecatedForRegistration.sort(numeric);
    r.distrust.sort(numeric);
    r.eligibleCohorts?.sort();
    for (const rule of r.restrictions) {
      rule.cohorts?.sort();
      rule.actions.sort(
        (a, b) => policyActions.indexOf(a) - policyActions.indexOf(b),
      );
    }
    if (r.restrictions.length > 1) {
      const keyed = r.restrictions.map((rule) => ({
        rule,
        key: canonicalJson(rule),
      }));
      keyed.sort((a, b) => compareAliases(a.key, b.key));
      for (const [i, { rule }] of keyed.entries()) r.restrictions[i] = rule;
    }
  }
  for (const entry of doc.incidents) normalizeIncident(entry);
  return doc;
}

export function policyDigest(document: PolicyDocument): string {
  return payloadDigest(
    "policy",
    normalizePolicy(validated(policyWire, document)),
  );
}

export function incidentDigest(rp: string, entry: PolicyIncident): string {
  return payloadDigest("policy", {
    purpose: "incident",
    rp: validated(alias, rp),
    entry: normalizeIncident(validated(incident, entry)),
  });
}

export const policyDigests: PolicyDigests = {
  policy: policyDigest,
  incident: incidentDigest,
};

export const policy = policyWire
  .superRefine((doc, ctx) => {
    if (ctx.issues.length !== 0) return;
    const issue = checkPolicyDocument(doc, policyDigests);
    if (issue)
      ctx.addIssue({
        code: "custom",
        path: [...issue.path],
        message: issue.code,
      });
  })
  .transform(normalizePolicy);
