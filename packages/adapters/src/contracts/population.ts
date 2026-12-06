import {
  maxPopulationSessionCount,
  maxPopulationTemplateAliasLength,
  PopulationSizeError,
  populationSize,
  type PopulationDefinition,
} from "@latchmap/core/population";
import { accountActivities } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { compareAliases, payloadDigest } from "./canonical.ts";
import { validated } from "./checked.ts";
import { assumedOverlapIssue, cohortMarginals } from "./cohort-marginals.ts";
import type { ContractCode } from "./error.ts";
import {
  algId,
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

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
  authority: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("credential"),
        credential: templateAlias,
        at: utc,
      }),
      z.strictObject({ kind: z.literal("independent"), at: utc }),
    ])
    .optional(),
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
const session = z.strictObject({
  id: templateAlias,
  authority: templateAlias.nullable(),
  count: count.min(1).max(maxPopulationSessionCount),
  since: utc.nullable(),
  until: utc.nullable(),
});
const stratum = z.strictObject({
  id: templateAlias,
  count: count.min(1),
  activity: z.enum(accountActivities),
  lastActivity: utc.nullable(),
  device: alias.nullable(),
  environment: alias.nullable(),
  assurance: alias,
  criticality: alias.nullish(),
  operationalGroup: alias.nullish(),
  coverage: z.strictObject({
    credentials: coverage,
    alternatives: coverage,
    recovery: coverage,
  }),
  credentials: z.array(credential),
  methods: z.array(method),
  sessions: z
    .array(session)
    .optional()
    .describe("Complete grouped session inventory. Omit if unknown."),
});

function byId(a: { id: string }, b: { id: string }) {
  return compareAliases(a.id, b.id);
}

type Issue = (code: ContractCode, ...path: (string | number)[]) => void;
type Credential = z.output<typeof credential>;

function uniqueIds<T extends { id: string }>(
  items: readonly T[],
  code: ContractCode,
  issue: Issue,
  ...path: (string | number)[]
) {
  const seen = new Map<string, T>();
  for (const [i, item] of items.entries()) {
    if (seen.has(item.id)) issue(code, ...path, i, "id");
    else seen.set(item.id, item);
  }
  return seen;
}

function checkAuthority(
  rows: readonly Credential[],
  credentials: ReadonlyMap<string, Credential>,
  asOf: string,
  issue: Issue,
  stratumIndex: number,
) {
  let parents: Map<string, { origin: string; index: number }> | undefined;
  function invalid(code: ContractCode, index: number, field?: string) {
    const path = ["strata", stratumIndex, "credentials", index, "authority"];
    if (field !== undefined) path.push(field);
    issue(code, ...path);
  }
  for (const [i, row] of rows.entries()) {
    const { authority, createdAt, independentAuthority } = row;
    if (authority === undefined) continue;
    if (createdAt === null || authority.at > createdAt || authority.at > asOf) {
      invalid("INVALID_CHRONOLOGY", i, "at");
    }
    if (authority.kind === "independent") {
      if (independentAuthority === false) invalid("INVALID_AUTHORITY", i);
    } else {
      if (independentAuthority === true) invalid("INVALID_AUTHORITY", i);
      const origin = credentials.get(authority.credential);
      if (!origin || origin.id === row.id) {
        invalid("INVALID_AUTHORITY", i, "credential");
      } else {
        if (origin.createdAt !== null && origin.createdAt > authority.at) {
          invalid("INVALID_CHRONOLOGY", i, "at");
        }
        parents ??= new Map();
        parents.set(row.id, { origin: origin.id, index: i });
      }
    }
  }
  if (!parents) return;
  const visited = new Map<string, string>();
  for (const start of parents.keys()) {
    let current = start;
    while (!visited.has(current)) {
      visited.set(current, start);
      const edge = parents.get(current);
      if (edge === undefined) break;
      if (visited.get(edge.origin) === start) {
        invalid("AUTHORITY_CYCLE", edge.index, "credential");
        break;
      }
      current = edge.origin;
    }
  }
}

function checkSessions(
  rows: readonly z.output<typeof session>[],
  credentials: ReadonlyMap<string, Credential>,
  asOf: string,
  issue: Issue,
  stratumIndex: number,
) {
  uniqueIds(
    rows,
    "DUPLICATE_REFERENCE",
    issue,
    "strata",
    stratumIndex,
    "sessions",
  );
  for (const [i, { authority, since, until }] of rows.entries()) {
    const origin = authority === null ? undefined : credentials.get(authority);
    const earliest = origin?.createdAt ?? null;
    if (authority !== null && origin === undefined) {
      issue(
        "INVALID_AUTHORITY",
        "strata",
        stratumIndex,
        "sessions",
        i,
        "authority",
      );
    }
    if (
      since !== null &&
      (since > asOf || (earliest !== null && since < earliest))
    ) {
      issue(
        "INVALID_CHRONOLOGY",
        "strata",
        stratumIndex,
        "sessions",
        i,
        "since",
      );
    }
    if (
      until !== null &&
      ((since !== null && until <= since) ||
        (earliest !== null && until <= earliest))
    ) {
      issue(
        "INVALID_CHRONOLOGY",
        "strata",
        stratumIndex,
        "sessions",
        i,
        "until",
      );
    }
  }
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
    identity: z.literal("decimal-ordinal").optional(),
    allocation: z
      .strictObject({
        kind: z.literal("assumed-pair-overlap"),
        marginalsDigest: sha256Hex,
        report: cohortMarginals,
        left: alias,
        right: alias,
        overlap: count,
      })
      .optional(),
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
    if (ctx.issues.length !== 0) return;
    const { allocation } = definition;
    if (
      allocation &&
      payloadDigest("cohort-marginals", allocation.report) !==
        allocation.marginalsDigest
    ) {
      issue(
        "COHORT_MARGINALS_DIGEST_MISMATCH",
        "allocation",
        "marginalsDigest",
      );
      return;
    }
    let size: ReturnType<typeof populationSize>;
    try {
      size = populationSize(definition satisfies PopulationDefinition);
    } catch (error) {
      if (!(error instanceof PopulationSizeError)) throw error;
      issue(error.code, ...error.path);
      return;
    }
    if (allocation && size.allocationReceipt) {
      const problem = assumedOverlapIssue(
        allocation.report,
        size.allocationReceipt,
      );
      if (problem) issue(problem, "allocation", "overlap");
    }

    uniqueIds(definition.strata, "DUPLICATE_STRATUM", issue, "strata");
    for (const [i, group] of definition.strata.entries()) {
      if (group.lastActivity !== null && group.lastActivity > definition.asOf) {
        issue("INVALID_CHRONOLOGY", "strata", i, "lastActivity");
      }
      const credentials = uniqueIds(
        group.credentials,
        "DUPLICATE_CREDENTIAL",
        issue,
        "strata",
        i,
        "credentials",
      );
      uniqueIds(
        group.methods,
        "DUPLICATE_METHOD",
        issue,
        "strata",
        i,
        "methods",
      );
      checkAuthority(group.credentials, credentials, definition.asOf, issue, i);
      if (group.sessions !== undefined) {
        checkSessions(group.sessions, credentials, definition.asOf, issue, i);
      }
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
      group.sessions?.sort(byId);
    }
    definition.strata.sort(byId);
    return definition;
  });

export function validatePopulationDefinition(
  value: unknown,
): PopulationDefinition {
  return validated(population, value);
}
