import {
  hasOperationSteps,
  incompatibleCapabilityKey,
  knownKeyRules,
  isPairOperation,
  isRegistrationOperation,
  lanes,
  operations,
  requiredSteps,
  sameCapabilityClaim,
  steps,
  type CapabilityEntry,
  type CapabilityKey,
  type CapabilityPeer,
  type CapabilityScope,
} from "@latchmap/core/capabilities";
import { confidenceLevels, evidenceClasses } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { compareAliases, payloadDigest } from "./canonical.ts";
import { alias, algId, count, schemaVersion, sha256Hex, utc } from "./wire.ts";

const token = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9_.-]+$/);
const notApplicable = z.strictObject({ state: z.literal("not-applicable") });
const dimension = z.union([token, z.null(), notApplicable]);
const assertionMode = z.enum(["allowlisted", "discoverable"]).nullable();
const scope = z.strictObject({
  environment: dimension,
  browser: dimension,
  browserBuild: dimension,
  os: dimension,
  osBuild: dimension,
  provider: dimension,
  authenticator: dimension,
  firmware: dimension,
  transport: dimension,
  uv: dimension,
  discoverability: dimension,
  backupRequirement: dimension,
  assertionMode: z.union([assertionMode, notApplicable]),
  verifier: dimension,
  verifierBuild: dimension,
}) satisfies z.ZodType<CapabilityScope>;

const uint32Positive = z.int().min(1).max(0xffffffff);
const key = z.discriminatedUnion("type", [
  z.strictObject({ type: z.enum(["EC2", "OKP"]), curve: token }),
  z.strictObject({
    type: z.literal("RSA"),
    modulusBits: uint32Positive,
    exponent: uint32Positive
      .min(3)
      .refine((n) => n % 2 === 1)
      .meta({ not: { multipleOf: 2 } }),
  }),
  z.strictObject({
    type: z.literal("other"),
    family: token,
    parameterSet: token,
  }),
]) satisfies z.ZodType<CapabilityKey>;

const peer = z.strictObject({
  alg: algId,
  lane: z.enum(lanes),
  scope: scope.extend({ assertionMode }),
  key: key.nullable(),
}) satisfies z.ZodType<CapabilityPeer>;

export const auditCapabilityRequest = z
  .strictObject({
    alg: algId,
    operation: z.enum(operations),
    lane: z.enum(lanes),
    scope,
    key: key.nullable(),
    peer: peer.nullable(),
    maxAgeMs: count.min(1),
    required: z.enum(["observed", "documented"]),
  })
  .superRefine((request, ctx) => {
    if (isPairOperation(request.operation) !== (request.peer !== null))
      ctx.addIssue({ code: "custom", path: ["peer"] });
  });

const rationale = z
  .string()
  .regex(/\S/u)
  .regex(/^[\s\S]{1,256}$/u)
  .refine((s) => s.isWellFormed());
const outcomeFor = {
  completed: "positive",
  "definitive-unsupported": "negative",
  timeout: "inconclusive",
  cancelled: "inconclusive",
  "incomplete-setup": "inconclusive",
} as const satisfies Record<
  CapabilityEntry["reason"],
  CapabilityEntry["outcome"]
>;

const compatiblePath = {
  type: "object",
  allOf: Object.entries(knownKeyRules).map(([id, rule]) => ({
    if: { properties: { alg: { const: Number(id) } } },
    then: {
      properties: {
        key: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              properties: {
                type: { const: rule.type },
                ...(rule.curve && { curve: { const: rule.curve } }),
                ...(rule.minBits && {
                  modulusBits: { type: "integer", minimum: rule.minBits },
                }),
                ...(rule.family && { family: { const: rule.family } }),
                ...(rule.parameterSet && {
                  parameterSet: { const: rule.parameterSet },
                }),
              },
            },
          ],
        },
      },
    },
  })),
};

const entry = z
  .strictObject({
    id: alias,
    alg: algId,
    operation: z.enum(operations),
    lane: z.enum(lanes),
    scope,
    key: key.nullable(),
    peer: peer.nullable(),
    class: z.enum(evidenceClasses),
    subtype: z.enum(lanes).nullable(),
    source: alias,
    at: utc,
    expiresAt: utc.nullable(),
    confidence: z.enum(confidenceLevels),
    rationale,
    outcome: z.enum(["positive", "negative", "inconclusive"]),
    reason: z.enum([
      "completed",
      "definitive-unsupported",
      "timeout",
      "cancelled",
      "incomplete-setup",
    ]),
    steps: z
      .array(z.enum(steps))
      .refine(
        (list) => new Set(list).size === list.length,
        "DUPLICATE_REFERENCE",
      )
      .overwrite((list) => list.sort())
      .meta({ uniqueItems: true }),
    supersedes: z.strictObject({ id: alias, rationale }).nullable(),
  })
  .superRefine((row, ctx) => {
    if (row.outcome === "positive") {
      if (incompatibleCapabilityKey(row.alg, row.key))
        ctx.addIssue({
          code: "custom",
          path: ["key"],
          message: "INCOMPATIBLE_KEY_PARAMETERS",
        });
      if (row.peer && incompatibleCapabilityKey(row.peer.alg, row.peer.key))
        ctx.addIssue({
          code: "custom",
          path: ["peer", "key"],
          message: "INCOMPATIBLE_KEY_PARAMETERS",
        });
    }
    if (!isPairOperation(row.operation) && row.peer !== null)
      ctx.addIssue({
        code: "custom",
        path: ["peer"],
        message: "INVALID_DOCUMENT",
      });
    const modeIsInapplicable =
      row.scope.assertionMode !== null &&
      typeof row.scope.assertionMode === "object";
    if (isRegistrationOperation(row.operation) !== modeIsInapplicable)
      ctx.addIssue({
        code: "custom",
        path: ["scope", "assertionMode"],
        message: "INVALID_DOCUMENT",
      });
    if (row.expiresAt !== null && row.expiresAt <= row.at)
      ctx.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "INVALID_CHRONOLOGY",
      });
    if (outcomeFor[row.reason] !== row.outcome)
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "INVALID_DOCUMENT",
      });
    if (row.subtype !== (row.class === "observed" ? row.lane : null))
      ctx.addIssue({
        code: "custom",
        path: ["subtype"],
        message: "INVALID_DOCUMENT",
      });
    if (
      row.class === "observed"
        ? row.outcome !== "positive" &&
          hasOperationSteps(row.operation, row.steps)
        : row.steps.length !== 0
    )
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "INVALID_DOCUMENT",
      });
  })
  .meta({
    allOf: [
      {
        if: { properties: { outcome: { const: "positive" } } },
        then: {
          ...compatiblePath,
          properties: { peer: { anyOf: [{ type: "null" }, compatiblePath] } },
        },
      },
      {
        if: {
          properties: {
            operation: { enum: operations.filter(isPairOperation) },
          },
        },
        else: { properties: { peer: { type: "null" } } },
      },
      {
        if: {
          properties: {
            operation: { enum: operations.filter(isRegistrationOperation) },
          },
        },
        then: {
          properties: {
            scope: {
              type: "object",
              properties: { assertionMode: { type: "object" } },
            },
          },
        },
        else: {
          properties: {
            scope: {
              type: "object",
              properties: { assertionMode: { not: { type: "object" } } },
            },
          },
        },
      },
      {
        anyOf: Object.entries(outcomeFor).map(([reason, outcome]) => ({
          properties: {
            reason: { const: reason },
            outcome: { const: outcome },
          },
        })),
      },
      {
        if: { properties: { class: { const: "observed" } } },
        then: {
          anyOf: lanes.map((lane) => ({
            properties: { lane: { const: lane }, subtype: { const: lane } },
          })),
        },
        else: {
          properties: {
            subtype: { type: "null" },
            steps: { type: "array", maxItems: 0 },
          },
        },
      },
      ...operations.map((operation) => ({
        not: {
          properties: {
            class: { const: "observed" },
            operation: { const: operation },
            outcome: { enum: ["negative", "inconclusive"] },
            steps: {
              type: "array",
              allOf: requiredSteps[operation].map((step) => ({
                contains: { const: step },
              })),
            },
          },
        },
      })),
    ],
  }) satisfies z.ZodType<CapabilityEntry>;

const entries = z.array(entry).superRefine((rows, ctx) => {
  const byId = new Map<string, CapabilityEntry>();
  for (const [i, row] of rows.entries()) {
    if (byId.has(row.id))
      ctx.addIssue({
        code: "custom",
        path: [i, "id"],
        message: "DUPLICATE_EVIDENCE",
      });
    else byId.set(row.id, row);
  }
  const replaced = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (row.supersedes === null) continue;
    const target = byId.get(row.supersedes.id);
    const path = [i, "supersedes", "id"];
    if (!target)
      ctx.addIssue({ code: "custom", path, message: "UNKNOWN_EVIDENCE" });
    else if (!sameCapabilityClaim(row, target))
      ctx.addIssue({
        code: "custom",
        path,
        message: "EVIDENCE_SCOPE_MISMATCH",
      });
    else if (row.at <= target.at)
      ctx.addIssue({ code: "custom", path, message: "INVALID_CHRONOLOGY" });
    else if (replaced.has(target.id))
      ctx.addIssue({ code: "custom", path, message: "DUPLICATE_REFERENCE" });
    else replaced.add(target.id);
  }
});

export const capabilities = z.strictObject({
  kind: z.literal("capabilities"),
  schemaVersion,
  revision: token,
  entries,
});
export type CapabilitiesDocument = z.output<typeof capabilities>;

// References are citations, never file names or network targets.
const reference = z
  .string()
  .max(512)
  .regex(
    /^(?:project:[A-Za-z0-9_-]{1,96}|https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:[/?#][A-Za-z0-9_~.!$&'()*+,;=:@/?#%-]*)?)$/,
  );
const registryPayload = z.strictObject({
  revision: token,
  sources: z.array(z.strictObject({ id: alias, reference })),
  algorithms: z.array(
    z.strictObject({ alg: algId, label: token, source: alias }),
  ),
  capabilities: entries,
});
type RegistryPayload = z.output<typeof registryPayload>;

function normalizedDigest({
  revision,
  sources,
  algorithms,
  capabilities,
}: RegistryPayload) {
  return payloadDigest("registry", {
    revision,
    sources: sources.toSorted((a, b) => compareAliases(a.id, b.id)),
    algorithms: algorithms.toSorted((a, b) => a.alg - b.alg),
    capabilities: capabilities.toSorted((a, b) => compareAliases(a.id, b.id)),
  });
}

export function registryDigest({
  revision,
  sources,
  algorithms,
  capabilities,
}: RegistryPayload): string {
  // Decode dates and step sets before hashing. Header and digest are not content.
  return normalizedDigest(
    registryPayload.parse({ revision, sources, algorithms, capabilities }),
  );
}

export const registry = registryPayload
  .extend({
    kind: z.literal("registry"),
    schemaVersion,
    contentDigest: sha256Hex,
  })
  .superRefine((snapshot, ctx) => {
    const sources = new Set<string>();
    for (const [i, row] of snapshot.sources.entries()) {
      if (sources.has(row.id))
        ctx.addIssue({
          code: "custom",
          path: ["sources", i, "id"],
          message: "DUPLICATE_REFERENCE",
        });
      sources.add(row.id);
    }
    const algorithms = new Set<number>();
    for (const [i, row] of snapshot.algorithms.entries()) {
      if (algorithms.has(row.alg))
        ctx.addIssue({
          code: "custom",
          path: ["algorithms", i, "alg"],
          message: "DUPLICATE_REFERENCE",
        });
      algorithms.add(row.alg);
      if (!sources.has(row.source))
        ctx.addIssue({
          code: "custom",
          path: ["algorithms", i, "source"],
          message: "INVALID_DOCUMENT",
        });
    }
    for (const [i, row] of snapshot.capabilities.entries()) {
      if (!algorithms.has(row.alg))
        ctx.addIssue({
          code: "custom",
          path: ["capabilities", i, "alg"],
          message: "INVALID_DOCUMENT",
        });
      if (row.peer !== null && !algorithms.has(row.peer.alg))
        ctx.addIssue({
          code: "custom",
          path: ["capabilities", i, "peer", "alg"],
          message: "INVALID_DOCUMENT",
        });
      if (!sources.has(row.source))
        ctx.addIssue({
          code: "custom",
          path: ["capabilities", i, "source"],
          message: "INVALID_DOCUMENT",
        });
    }
    if (
      ctx.issues.length === 0 &&
      snapshot.contentDigest !== normalizedDigest(snapshot)
    )
      ctx.addIssue({
        code: "custom",
        path: ["contentDigest"],
        message: "INVALID_DOCUMENT",
      });
  });
export type RegistryDocument = z.output<typeof registry>;
