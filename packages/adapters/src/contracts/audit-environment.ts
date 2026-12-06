import {
  algorithmConfigurationKeys,
  allowsSourcePattern,
  auditComponentKinds,
  auditEncodings,
  auditOperations,
  auditRepresentations,
  auditSourceLanguages,
  auditSourcePatterns,
  auditUnits,
  booleanConfigurationKeys,
  capabilityAuditOperations,
} from "@latchmap/core/audit-input";
import { isVerificationOperation } from "@latchmap/core/capabilities";
import { z } from "zod";
import { canonicalJson, compareAliases } from "./canonical.ts";
import { auditCapabilityRequest } from "./capabilities.ts";
import {
  algId,
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

const version = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/);
const operation = z.enum(auditOperations);
const component = z.strictObject({
  id: alias,
  kind: z.enum(auditComponentKinds),
  version: version.nullable(),
  coverage,
  operations: z
    .array(operation)
    .max(auditOperations.length)
    .meta({ uniqueItems: true }),
});
const representation = {
  representation: z.enum(auditRepresentations),
  unit: z.enum(auditUnits),
  encoding: z.enum(auditEncodings),
  field: alias,
};
const sourceDimensions = { ...representation, operation };
const sourceField = z.discriminatedUnion("kind", [
  z.strictObject({
    ...sourceDimensions,
    kind: z.literal("identifier"),
    name: alias.regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  }),
  z.strictObject({
    ...sourceDimensions,
    kind: z.literal("column"),
    schema: alias.optional(),
    table: alias,
    column: alias,
  }),
]);
const source = z.strictObject({
  id: alias,
  component: alias,
  language: z.enum(auditSourceLanguages),
  patterns: z
    .array(z.enum(auditSourcePatterns))
    .min(1)
    .max(auditSourcePatterns.length)
    .meta({ uniqueItems: true })
    .optional(),
  fields: z.array(sourceField).max(64).optional(),
});
const compatibilityTarget = z.strictObject({
  id: alias,
  component: alias,
  request: auditCapabilityRequest,
});
const factScope = {
  id: alias,
  component: alias,
  operation,
  coverage,
  provenance: z.strictObject({
    source: alias,
    at: utc,
    kind: z.enum(["declared", "observed", "static-source"]),
    version: version.nullable(),
    artifactDigest: sha256Hex.nullable(),
  }),
};
const algorithms = z
  .array(algId)
  .max(256)
  .superRefine((values, ctx) => {
    const seen = new Set<number>();
    for (const [index, value] of values.entries()) {
      if (seen.has(value)) ctx.addIssue({ code: "custom", path: [index] });
      seen.add(value);
    }
  })
  .meta({ uniqueItems: true });
const fact = z.union([
  z.strictObject({
    ...factScope,
    kind: z.literal("configuration"),
    key: z.enum(algorithmConfigurationKeys),
    value: algorithms.nullable(),
  }),
  z.strictObject({
    ...factScope,
    kind: z.literal("configuration"),
    key: z.enum(booleanConfigurationKeys),
    value: z.boolean().nullable(),
  }),
  z.strictObject({
    ...factScope,
    ...representation,
    kind: z.literal("schema-limit"),
    limit: count.nullable(),
    boundary: z.enum(["inclusive", "unknown"]),
    constraint: z.enum(["maximum", "fixed-width"]).default("maximum"),
  }),
  z.strictObject({
    ...factScope,
    ...representation,
    kind: z.literal("size-observation"),
    alg: algId.nullable(),
    length: count.nullable(),
    bound: z.enum(["measured", "lower-bound"]),
    specimen: z.literal("inert-padding").optional(),
  }),
  z
    .strictObject({
      ...factScope,
      ...representation,
      kind: z.literal("round-trip-observation"),
      before: count.nullable(),
      after: count.nullable(),
      integrity: z.enum(["identical", "changed", "unknown"]),
      leadingZero: z.enum([
        "preserved",
        "lost",
        "not-tested",
        "not-applicable",
      ]),
      specimen: z.literal("inert-padding").optional(),
    })
    .superRefine(({ before, after, integrity, leadingZero }, ctx) => {
      if (
        integrity === "identical" &&
        ((before !== null && after !== null && before !== after) ||
          leadingZero === "lost")
      )
        ctx.addIssue({ code: "custom", path: ["integrity"] });
      if (
        before === 0 &&
        (leadingZero === "preserved" || leadingZero === "lost")
      )
        ctx.addIssue({ code: "custom", path: ["leadingZero"] });
    }),
]);

const byId = (a: { id: string }, b: { id: string }) =>
  compareAliases(a.id, b.id);

export const environment = z
  .strictObject({
    kind: z.literal("environment"),
    schemaVersion,
    id: alias,
    rp: alias,
    asOf: utc,
    components: z.array(component).max(256),
    facts: z.array(fact).max(4096),
    compatibility: z.array(compatibilityTarget).max(64).optional(),
    sources: z.array(source).max(64),
  })
  .superRefine((doc, ctx) => {
    const components = new Map<
      string,
      {
        readonly operations: ReadonlySet<string>;
        readonly version: string | null;
      }
    >();
    for (const [index, item] of doc.components.entries()) {
      if (components.has(item.id))
        ctx.addIssue({ code: "custom", path: ["components", index, "id"] });
      const operations = new Set(item.operations);
      if (operations.size !== item.operations.length)
        ctx.addIssue({
          code: "custom",
          path: ["components", index, "operations"],
        });
      components.set(item.id, { operations, version: item.version });
    }
    const sources = new Map<string, string>();
    for (const [index, item] of doc.sources.entries()) {
      if (sources.has(item.id))
        ctx.addIssue({ code: "custom", path: ["sources", index, "id"] });
      const declared = components.get(item.component);
      if (!declared)
        ctx.addIssue({ code: "custom", path: ["sources", index, "component"] });
      const seenPatterns = new Set<string>();
      for (const [i, pattern] of (item.patterns ?? []).entries()) {
        if (
          seenPatterns.has(pattern) ||
          !allowsSourcePattern(
            item.language,
            pattern,
            declared?.operations.has("registration") ?? false,
          )
        )
          ctx.addIssue({
            code: "custom",
            path: ["sources", index, "patterns", i],
          });
        seenPatterns.add(pattern);
      }
      const fields = new Set<string>();
      const targets = new Set<string>();
      for (const [i, field] of (item.fields ?? []).entries()) {
        const target =
          field.kind === "identifier"
            ? field.name
            : `${field.schema ?? ""}/${field.table}/${field.column}`;
        if (
          fields.has(field.field) ||
          targets.has(target) ||
          !declared?.operations.has(field.operation) ||
          (item.language === "postgresql") !== (field.kind === "column")
        )
          ctx.addIssue({
            code: "custom",
            path: ["sources", index, "fields", i],
          });
        fields.add(field.field);
        targets.add(target);
      }
      sources.set(item.id, item.component);
    }
    const targetIds = new Set<string>();
    const claims = new Set<string>();
    for (const [index, { component, id, request }] of (
      doc.compatibility ?? []
    ).entries()) {
      const location = ["compatibility", index];
      if (targetIds.has(id))
        ctx.addIssue({ code: "custom", path: [...location, "id"] });
      targetIds.add(id);
      const declared = components.get(component);
      if (
        !declared?.operations.has(capabilityAuditOperations[request.operation])
      )
        ctx.addIssue({ code: "custom", path: [...location, "component"] });
      if (request.scope.environment !== doc.id)
        ctx.addIssue({
          code: "custom",
          path: [...location, "request", "scope", "environment"],
        });
      if (declared && isVerificationOperation(request.operation)) {
        if (request.scope.verifier !== component)
          ctx.addIssue({
            code: "custom",
            path: [...location, "request", "scope", "verifier"],
          });
        if (request.scope.verifierBuild !== declared.version)
          ctx.addIssue({
            code: "custom",
            path: [...location, "request", "scope", "verifierBuild"],
          });
      }
      const claim = canonicalJson([
        component,
        request.alg,
        request.operation,
        request.lane,
        request.scope,
        request.key,
        request.peer,
      ]);
      if (claims.has(claim)) ctx.addIssue({ code: "custom", path: location });
      claims.add(claim);
    }
    const ids = new Set<string>();
    for (const [index, item] of doc.facts.entries()) {
      if (ids.has(item.id))
        ctx.addIssue({ code: "custom", path: ["facts", index, "id"] });
      ids.add(item.id);
      const operations = components.get(item.component)?.operations;
      if (!operations) {
        ctx.addIssue({ code: "custom", path: ["facts", index, "component"] });
      } else if (!operations.has(item.operation)) {
        ctx.addIssue({ code: "custom", path: ["facts", index, "operation"] });
      }
      const { provenance } = item;
      if (provenance.at > doc.asOf)
        ctx.addIssue({
          code: "custom",
          path: ["facts", index, "provenance", "at"],
          message: "INVALID_CHRONOLOGY",
        });
      if (
        provenance.kind === "static-source" &&
        sources.get(provenance.source) !== item.component
      )
        ctx.addIssue({
          code: "custom",
          path: ["facts", index, "provenance", "source"],
        });
    }
  })
  .overwrite((doc) => {
    doc.components.sort(byId);
    doc.facts.sort(byId);
    doc.sources.sort(byId);
    for (const item of doc.sources) {
      item.patterns?.sort(compareAliases);
      item.fields?.sort((a, b) => compareAliases(a.field, b.field));
    }
    doc.compatibility?.sort(byId);
    for (const item of doc.components) item.operations.sort(compareAliases);
    for (const item of doc.facts) {
      if (
        item.kind === "configuration" &&
        item.key !== "registration-offers" &&
        Array.isArray(item.value)
      )
        item.value.sort((a, b) => a - b);
    }
    return doc;
  });

export type EnvironmentDocument = z.output<typeof environment>;
