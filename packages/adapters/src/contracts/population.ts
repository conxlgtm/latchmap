import {
  maxPopulationTemplateAliasLength,
  PopulationSizeError,
  populationSize,
  type PopulationDefinition,
} from "@latchmap/core/population";
import { accountActivities } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { compareAliases } from "./canonical.ts";
import type { ContractCode } from "./error.ts";
import { algId, alias, count, coverage, schemaVersion, utc } from "./wire.ts";

const templateAlias = alias.max(maxPopulationTemplateAliasLength);
const truth = z.enum(["yes", "no", "unknown"]);
const keyParameter = z.union([
  algId,
  z.null(),
  z.strictObject({ state: z.literal("not-applicable") }),
]);
function setOf<T extends typeof alias | typeof algId>(
  item: T,
  compare: (a: z.output<T>, b: z.output<T>) => number,
) {
  return z
    .array(item)
    .refine(
      (items) => new Set(items).size === items.length,
      "DUPLICATE_REFERENCE",
    )
    .overwrite((items) => items.sort(compare))
    .meta({ uniqueItems: true });
}
const credential = z.strictObject({
  id: templateAlias,
  alg: algId.nullable(),
  keyType: keyParameter,
  curve: keyParameter,
  state: z.enum([
    "active",
    "pendingProof",
    "retired",
    "revoked",
    "quarantined",
  ]),
  persisted: z.boolean().nullable(),
  persistedAt: utc.nullable(),
  usable: truth,
  createdAt: utc.nullable(),
  lastAssertion: utc.nullable(),
  userVerified: z.boolean().nullable(),
  phishingResistant: z.boolean().nullable(),
  independentAuthority: z.boolean().nullish(),
  assurance: alias.nullable(),
});
const method = z.strictObject({
  id: templateAlias,
  kind: z.enum(["direct", "recovery"]),
  status: z.enum(["approved", "unavailable", "revoked", "unknown"]),
  assurance: alias.nullable(),
  independent: truth,
  available: truth,
  lastVerified: utc.nullable(),
  userVerified: z.boolean().nullable(),
  phishingResistant: z.boolean().nullable(),
  expiresAt: utc.nullable(),
  dependencyGroup: alias.nullable(),
  algorithms: setOf(algId, (a, b) => a - b).nullable(),
  factors: setOf(alias, compareAliases).nullable(),
});
const stratum = z.strictObject({
  id: templateAlias,
  count: count.min(1),
  activity: z.enum(accountActivities),
  lastActivity: utc.nullable(),
  device: alias.nullable(),
  environment: alias.nullable(),
  assurance: alias,
  coverage: z.strictObject({
    credentials: coverage,
    alternatives: coverage,
    recovery: coverage,
  }),
  credentials: z.array(credential),
  methods: z.array(method),
});

function byId(a: { id: string }, b: { id: string }) {
  return compareAliases(a.id, b.id);
}

export const population = z
  .strictObject({
    kind: z.literal("population"),
    schemaVersion,
    sourceClass: z.literal("synthetic"),
    aliasNamespace: alias,
    rp: alias,
    asOf: utc.describe(
      "Fixed UTC snapshot time. The generator does not use the current time.",
    ),
    accountTotal: count,
    strata: z
      .array(stratum)
      .describe(
        "Disjoint synthetic groups. Each group supplies one joint profile.",
      ),
  })
  .superRefine((definition, ctx) => {
    function issue(message: ContractCode, ...path: (string | number)[]) {
      ctx.addIssue({ code: "custom", message, path });
    }
    try {
      populationSize(definition satisfies PopulationDefinition);
    } catch (error) {
      if (!(error instanceof PopulationSizeError)) throw error;
      issue(error.code, ...error.path);
      return;
    }

    function uniqueIds(
      items: readonly { id: string }[],
      code: ContractCode,
      ...path: (string | number)[]
    ) {
      const seen = new Set<string>();
      for (const [i, { id }] of items.entries()) {
        if (seen.has(id)) issue(code, ...path, i, "id");
        seen.add(id);
      }
    }
    uniqueIds(definition.strata, "DUPLICATE_STRATUM", "strata");
    for (const [i, group] of definition.strata.entries()) {
      if (group.lastActivity !== null && group.lastActivity > definition.asOf) {
        issue("INVALID_CHRONOLOGY", "strata", i, "lastActivity");
      }
      uniqueIds(
        group.credentials,
        "DUPLICATE_CREDENTIAL",
        "strata",
        i,
        "credentials",
      );
      uniqueIds(group.methods, "DUPLICATE_METHOD", "strata", i, "methods");
      for (const [j, row] of group.credentials.entries()) {
        const { createdAt, lastAssertion } = row;
        if (createdAt !== null && createdAt > definition.asOf) {
          issue(
            "INVALID_CHRONOLOGY",
            "strata",
            i,
            "credentials",
            j,
            "createdAt",
          );
        }
        if ((row.persisted === true) !== (row.persistedAt !== null)) {
          issue(
            "MISSING_PATH_EVIDENCE",
            "strata",
            i,
            "credentials",
            j,
            "persistedAt",
          );
        }
        if (
          row.persistedAt !== null &&
          (row.persistedAt > definition.asOf ||
            (createdAt !== null && row.persistedAt < createdAt))
        ) {
          issue(
            "INVALID_CHRONOLOGY",
            "strata",
            i,
            "credentials",
            j,
            "persistedAt",
          );
        }
        if (
          lastAssertion === null &&
          (row.userVerified !== null ||
            row.phishingResistant !== null ||
            row.independentAuthority != null)
        ) {
          issue(
            "INVALID_PROOF_STATE",
            "strata",
            i,
            "credentials",
            j,
            "lastAssertion",
          );
        }
        if (lastAssertion !== null) {
          if (
            lastAssertion > definition.asOf ||
            (createdAt !== null && lastAssertion <= createdAt) ||
            (row.persistedAt !== null && lastAssertion <= row.persistedAt) ||
            (group.lastActivity !== null && lastAssertion > group.lastActivity)
          ) {
            issue(
              "INVALID_CHRONOLOGY",
              "strata",
              i,
              "credentials",
              j,
              "lastAssertion",
            );
          }
          if (
            row.state === "pendingProof" ||
            (row.state === "active" &&
              row.usable === "yes" &&
              row.persisted === false)
          ) {
            issue(
              "INVALID_PROOF_STATE",
              "strata",
              i,
              "credentials",
              j,
              "lastAssertion",
            );
          }
        }
      }
      for (const [j, row] of group.methods.entries()) {
        if (
          row.lastVerified === null &&
          (row.userVerified !== null || row.phishingResistant !== null)
        ) {
          issue(
            "INVALID_PROOF_STATE",
            "strata",
            i,
            "methods",
            j,
            "lastVerified",
          );
        }
        if (row.lastVerified !== null && row.lastVerified > definition.asOf) {
          issue(
            "INVALID_CHRONOLOGY",
            "strata",
            i,
            "methods",
            j,
            "lastVerified",
          );
        }
        if (
          row.lastVerified !== null &&
          row.expiresAt !== null &&
          row.expiresAt <= row.lastVerified
        ) {
          issue("INVALID_CHRONOLOGY", "strata", i, "methods", j, "expiresAt");
        }
      }
    }
  })
  .overwrite((definition) => {
    for (const group of definition.strata) {
      group.credentials.sort(byId);
      group.methods.sort(byId);
    }
    definition.strata.sort(byId);
    return definition;
  });
