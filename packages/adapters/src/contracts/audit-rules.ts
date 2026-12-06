import { auditRuleIds } from "@latchmap/core/audit-input";
import { aliasPattern } from "@latchmap/core/vocabulary";
import { z } from "zod";
import { compareAliases } from "./canonical.ts";
import { alias, count, schemaVersion, utc } from "./wire.ts";

const rules = z.discriminatedUnion("id", [
  z.strictObject({ id: z.literal("DATA-ARTIFACTS") }),
  z.strictObject({
    id: z.literal("DATA-CONFIG"),
    requireObserved: z.boolean(),
  }),
  z.strictObject({ id: z.literal("DATA-ROSTER"), maxOmittedAccounts: count }),
]);
const scope = {
  rule: z.literal("DATA-CONFIG"),
  rp: alias,
  component: alias,
  revision: z.literal("1"),
};
const reason = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[ -~]+$/)
  .regex(/\S/);
const condition = z.string().min(1).max(128).regex(aliasPattern);
const exclusion = z.strictObject({ ...scope, reason });
const waiver = z.strictObject({
  rule: z.enum(auditRuleIds),
  rp: alias,
  component: alias.nullable(),
  revision: z.literal("1"),
  environment: alias,
  id: alias,
  condition,
  owner: alias,
  issue: alias,
  reason,
  expiresAt: utc,
});

function compareScopes(
  a: { rp: string; component: string | null },
  b: { rp: string; component: string | null },
) {
  return (
    compareAliases(a.rp, b.rp) ||
    compareAliases(a.component ?? "", b.component ?? "")
  );
}

export const ruleConfiguration = z
  .strictObject({
    kind: z.literal("rule-configuration"),
    schemaVersion,
    rules: z.array(rules).max(rules.options.length),
    exclusions: z.array(exclusion).max(512),
    waivers: z.array(waiver).max(512),
  })
  .superRefine((doc, ctx) => {
    if (doc.exclusions.length + doc.waivers.length > 512)
      ctx.addIssue({ code: "custom", path: ["waivers"] });
    const ruleIds = new Set<string>();
    for (const [index, item] of doc.rules.entries()) {
      if (ruleIds.has(item.id))
        ctx.addIssue({ code: "custom", path: ["rules", index, "id"] });
      ruleIds.add(item.id);
    }
    const exclusions = new Set<string>();
    for (const [index, item] of doc.exclusions.entries()) {
      const key = `${item.rp}/${item.component}`;
      if (exclusions.has(key))
        ctx.addIssue({ code: "custom", path: ["exclusions", index] });
      exclusions.add(key);
    }
    const waivers = new Set<string>();
    const waiverIds = new Set<string>();
    for (const [index, item] of doc.waivers.entries()) {
      if (waiverIds.has(item.id))
        ctx.addIssue({ code: "custom", path: ["waivers", index, "id"] });
      waiverIds.add(item.id);
      const key = `${item.environment}/${item.rule}/${item.rp}/${item.component ?? ""}/${item.condition}`;
      if (waivers.has(key))
        ctx.addIssue({ code: "custom", path: ["waivers", index] });
      waivers.add(key);
    }
  })
  .overwrite((doc) => {
    doc.rules.sort((a, b) => compareAliases(a.id, b.id));
    doc.exclusions.sort(compareScopes);
    doc.waivers.sort(
      (a, b) =>
        compareAliases(a.environment, b.environment) ||
        compareAliases(a.rule, b.rule) ||
        compareScopes(a, b) ||
        compareAliases(a.condition, b.condition),
    );
    return doc;
  });

export type RuleConfigurationDocument = z.output<typeof ruleConfiguration>;
