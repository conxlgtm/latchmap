import { z } from "zod";
import {
  alias,
  count,
  coverage,
  schemaVersion,
  sha256Hex,
  utc,
} from "./wire.ts";

const tables = [
  "accounts",
  "credentials",
  "methods",
  "evidence",
  "sessions",
] as const;

// A basename must work on Windows too. Device names stay reserved with an extension.
const csvName = z
  .string()
  .regex(
    /^(?!(?:[Cc][Oo][Nn]|[Pp][Rr][Nn]|[Aa][Uu][Xx]|[Nn][Uu][Ll]|[Cc][Oo][Mm][1-9]|[Ll][Pp][Tt][1-9])\.)[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.csv$/,
  );
// Zod owns the decoded array. ASCII code-unit order equals byte order.
const scope = z
  .array(alias)
  .min(1)
  .superRefine((aliases, ctx) => {
    const seen = new Set<string>();
    for (const [index, value] of aliases.entries()) {
      if (seen.has(value)) {
        ctx.addIssue({
          code: "custom",
          message: "DUPLICATE_SCOPE",
          path: [index],
        });
      }
      seen.add(value);
    }
  })
  .overwrite((aliases) => aliases.sort())
  .meta({ uniqueItems: true });

export const inventoryManifest = z
  .strictObject({
    kind: z.literal("inventory-manifest"),
    schemaVersion,
    snapshot: z.strictObject({
      asOf: utc,
      scope,
      sourceClass: z.enum(["synthetic", "authorized-export"]),
      accountUniverse: count
        .nullable()
        .describe(
          "Declared population in scope. Null means the source did not declare a total.",
        ),
      coverage: z.strictObject({
        accounts: coverage,
        credentials: coverage,
        methods: coverage,
        evidence: coverage,
        sessions: coverage,
      }),
      mappingRevision: alias,
      aliasNamespace: alias,
    }),
    files: z.strictObject({
      accounts: csvName,
      credentials: csvName.optional(),
      methods: csvName.optional(),
      evidence: csvName.optional(),
      sessions: csvName.optional(),
    }),
  })
  .superRefine(({ files, snapshot }, ctx) => {
    const seen = new Set<string>();
    for (const table of tables) {
      const file = files[table];
      if (file === undefined) {
        if (snapshot.coverage[table] === "complete") {
          ctx.addIssue({
            code: "custom",
            message: "MISSING_COMPLETE_TABLE",
            path: ["files", table],
          });
        }
      } else {
        // Two names that differ only by ASCII case can open the same file.
        const key = file.toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({
            code: "custom",
            message: "DUPLICATE_TABLE_FILE",
            path: ["files", table],
          });
        }
        seen.add(key);
      }
    }
  });

const artifact = z.strictObject({ alias, sha256: sha256Hex });
const artifactRoles = [
  ["inputs", "input"],
  ["outputs", "output"],
] as const;
const inputFlag = z.enum([
  "--input",
  "--population",
  "--inventory",
  "--policy",
  "--environment",
  "--scenario",
  "--before",
  "--after",
  "--limits",
  "--gate",
]);
const option = z.discriminatedUnion("flag", [
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--format"),
    value: z.enum(["terminal", "json", "html"]),
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.enum(["--example", "--rp", "--explain-account"]),
    value: alias,
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--reference-time"),
    value: utc,
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.enum(["--help", "--version", "--no-color", "--share"]),
    value: z.null(),
  }),
]);
const argument = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("input"), flag: inputFlag, alias }),
  z.strictObject({
    kind: z.literal("output"),
    flag: z.literal("--out"),
    alias,
  }),
  option,
]);

export const receipt = z
  .strictObject({
    kind: z.literal("receipt"),
    schemaVersion,
    runtime: z.strictObject({
      name: alias,
      version: z
        .string()
        .max(96)
        .regex(
          /^[0-9]+(?:\.[0-9]+){2}(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/,
        ),
    }),
    os: alias,
    architecture: alias,
    buildId: alias,
    startedAt: utc,
    endedAt: utc,
    resources: z.strictObject({
      elapsedMs: count.describe(
        "Measured elapsed milliseconds, independent of the wall clock.",
      ),
      peakRssBytes: count.nullable(),
      cpuUserMicros: count.nullable(),
      cpuSystemMicros: count.nullable(),
    }),
    inputs: z
      .array(artifact)
      .describe("SHA-256 of the raw bytes of each named input."),
    outputs: z
      .array(artifact)
      .describe("SHA-256 of the emitted bytes of each named output."),
    recipe: z.strictObject({
      version: z.literal("1.0"),
      command: z.enum([
        "validate",
        "normalize",
        "generate",
        "assess",
        "audit",
        "simulate",
        "report",
        "compare",
        "check",
        "examples",
      ]),
      arguments: z
        .array(argument)
        .describe(
          "Ordered arguments. Input and output aliases stand in for paths.",
        ),
    }),
    warnings: z.array(
      z.enum(["partial-coverage", "unknown-coverage", "unmeasured-resource"]),
    ),
  })
  .superRefine((run, ctx) => {
    if (run.endedAt < run.startedAt) {
      ctx.addIssue({
        code: "custom",
        message: "INVALID_CHRONOLOGY",
        path: ["endedAt"],
      });
    }
    const artifacts = new Map<string, "input" | "output">();
    for (const [list, kind] of artifactRoles) {
      for (const [index, item] of run[list].entries()) {
        if (artifacts.has(item.alias)) {
          ctx.addIssue({
            code: "custom",
            message: "DUPLICATE_ARTIFACT_ALIAS",
            path: [list, index, "alias"],
          });
        } else {
          artifacts.set(item.alias, kind);
        }
      }
    }
    for (const [index, arg] of run.recipe.arguments.entries()) {
      if (arg.kind !== "option" && artifacts.get(arg.alias) !== arg.kind) {
        ctx.addIssue({
          code: "custom",
          message: "UNBOUND_ARTIFACT_ALIAS",
          path: ["recipe", "arguments", index, "alias"],
        });
      }
    }
  });
