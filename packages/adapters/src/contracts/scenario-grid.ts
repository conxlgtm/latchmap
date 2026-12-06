import { z } from "zod";
import { compareAliases } from "./canonical.ts";
import { validated } from "./checked.ts";
import { alias, count, schemaVersion, sha256Hex } from "./wire.ts";

const scenarioReference = z.strictObject({
  file: z
    .string()
    .max(128)
    .regex(
      /^(?!(?:[Cc][Oo][Nn]|[Pp][Rr][Nn]|[Aa][Uu][Xx]|[Nn][Uu][Ll]|[Cc][Oo][Mm][1-9]|[Ll][Pp][Tt][1-9])\.)[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.(?:json|yaml|yml)$/,
    ),
  digest: sha256Hex,
});

const limits = z.strictObject({
  maxRuns: count.min(1).max(256),
  maxAccountRuns: count.min(1).max(16_000_000),
  maxExecutedEvents: count.min(1).max(250_000_000),
  maxWallSeconds: count.min(1).max(3600),
});

export function scenarioGridIntegerPath(
  path: readonly (string | number)[],
): string | undefined {
  const [parent, field] = path;
  if (
    path.length === 2 &&
    parent === "limits" &&
    typeof field === "string" &&
    Object.hasOwn(limits.shape, field)
  ) {
    return `/limits/${field}`;
  }
  return undefined;
}

export const scenarioGrid = z
  .strictObject({
    kind: z.literal("scenario-grid"),
    schemaVersion,
    id: alias,
    seeds: z.array(alias).min(1).max(128).meta({ uniqueItems: true }),
    settings: z
      .array(
        z.strictObject({
          id: alias,
          control: scenarioReference,
          variant: scenarioReference.optional(),
        }),
      )
      .min(1)
      .max(32),
    limits,
  })
  .superRefine((doc, ctx) => {
    const seeds = new Set<string>();
    for (const [index, seed] of doc.seeds.entries()) {
      if (seeds.has(seed)) {
        ctx.addIssue({
          code: "custom",
          path: ["seeds", index],
          message: "DUPLICATE_REFERENCE",
        });
        return;
      }
      seeds.add(seed);
    }
    const settings = new Set<string>();
    let arms = 0;
    for (const [index, setting] of doc.settings.entries()) {
      if (settings.has(setting.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["settings", index, "id"],
          message: "DUPLICATE_REFERENCE",
        });
        return;
      }
      settings.add(setting.id);
      arms += setting.variant === undefined ? 1 : 2;
    }
    if (arms * doc.seeds.length > doc.limits.maxRuns) {
      ctx.addIssue({ code: "custom", path: ["limits", "maxRuns"] });
    }
  })
  .overwrite((doc) => {
    for (const setting of doc.settings) {
      if (setting.variant === undefined) delete setting.variant;
    }
    doc.settings.sort((a, b) => compareAliases(a.id, b.id));
    return doc;
  });

export type ScenarioGridDocument = z.output<typeof scenarioGrid>;

export function validateScenarioGrid(value: unknown): ScenarioGridDocument {
  return validated(scenarioGrid, value);
}
