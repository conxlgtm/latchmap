import { z } from "zod";
import { compareAliases } from "./canonical.ts";
import { alias, schemaVersion, sha256Hex, utc } from "./wire.ts";

const labTest = z
  .discriminatedUnion("status", [
    z.strictObject({
      target: alias,
      status: z.enum(["passed", "failed"]),
      at: utc,
      expiresAt: utc,
    }),
    z.strictObject({
      target: alias,
      status: z.literal("unrun"),
      at: z.null(),
      expiresAt: z.null(),
    }),
  ])
  .superRefine((test, ctx) => {
    if (test.status !== "unrun" && test.expiresAt <= test.at) {
      ctx.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "INVALID_CHRONOLOGY",
      });
    }
  });

export const labResult = z
  .strictObject({
    kind: z.literal("lab-result"),
    schemaVersion,
    id: alias,
    basis: z.literal("synthetic-fixture"),
    scope: z.strictObject({
      rp: alias,
      environment: alias,
      asOf: utc,
      inventoryDigest: sha256Hex,
      policyDigest: sha256Hex,
      environmentDigest: sha256Hex,
    }),
    tests: z.array(labTest).min(1).max(128).meta({ uniqueItems: true }),
  })
  .superRefine((doc, ctx) => {
    const targets = new Set<string>();
    for (const [index, test] of doc.tests.entries()) {
      if (targets.has(test.target)) {
        ctx.addIssue({
          code: "custom",
          path: ["tests", index, "target"],
          message: "DUPLICATE_REFERENCE",
        });
        return;
      }
      targets.add(test.target);
    }
  })
  .overwrite((doc) => {
    doc.tests.sort((a, b) => compareAliases(a.target, b.target));
    return doc;
  });

export type LabResultDocument = z.output<typeof labResult>;
