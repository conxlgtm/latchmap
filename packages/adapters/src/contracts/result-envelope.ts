import { z } from "zod";
import { payloadDigest } from "./canonical.ts";
import { validated } from "./checked.ts";
import { limits } from "./controls.ts";
import { receipt } from "./documents.ts";
import {
  assessmentPayload,
  providerTotalsPayload,
} from "./result-assessment.ts";
import { auditHasVisibleEvidenceGap, auditPayload } from "./result-audit.ts";
import { experimentPayload } from "./result-experiment.ts";
import {
  assessmentModelIsPartial,
  attachmentEvidenceIsPartial,
  invalidArithmetic,
  nestedDisposition,
  reportCode,
} from "./result-fields.ts";
import {
  frozenHasVisibleEvidenceGap,
  simulationPayload,
} from "./result-simulation.ts";
import { alias, schemaVersion, sha256Hex, utc } from "./wire.ts";

const producer = z.enum(["assess", "audit", "simulate"]);
const input = z.strictObject({
  role: reportCode,
  sha256: sha256Hex,
});
const inputArg = z.strictObject({
  kind: z.literal("input"),
  flag: z.enum([
    "--policy",
    "--inventory",
    "--provider-totals",
    "--environment",
    "--capabilities",
    "--rules",
    "--history-anchor",
    "--scenario",
    "--variant",
    "--test-evidence",
    "--limits",
  ]),
  placeholder: alias,
});
const argument = z.union([
  inputArg,
  z.strictObject({
    kind: z.literal("source"),
    flag: z.literal("--source"),
    id: alias,
    placeholder: alias,
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--example"),
    value: z.enum(["twelve", "supabase", "deadline", "emergency"]),
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--rp"),
    value: alias,
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--reference-time"),
    value: utc,
  }),
  z.strictObject({
    kind: z.literal("option"),
    flag: z.literal("--bundle"),
    value: z.null(),
  }),
  z.strictObject({
    kind: z.literal("output"),
    flag: z.literal("--out"),
    placeholder: z.literal("report"),
  }),
]);
const bundleReceipt = z.strictObject({
  version: z.literal("1.0"),
  runtime: receipt.shape.runtime,
  os: receipt.shape.os,
  architecture: receipt.shape.architecture,
  buildId: sha256Hex.nullable(),
  startedAt: utc,
  endedAt: utc,
  resources: receipt.shape.resources,
  rawInputDigests: z.array(input).max(8192),
  rawInputCoverage: z.literal("measured-inputs-only"),
  warnings: receipt.shape.warnings,
  recipe: z.strictObject({
    version: z.literal("1.0"),
    command: producer,
    arguments: z.array(argument).max(128),
  }),
});

const report = z.union([
  assessmentPayload,
  providerTotalsPayload,
  auditPayload,
  simulationPayload,
  experimentPayload,
]);

type SavedAggregate = z.output<typeof report>;

function allowScenarioArtifacts(
  roles: Set<string>,
  prefix: string,
  changes: number,
) {
  for (const role of ["population", "policy", "capabilities"])
    roles.add(`${prefix}${role}`);
  for (let i = 0; i < changes; ++i)
    roles.add(`${prefix}capabilityChanges-${i}-capabilities`);
}

function reportedRawRoles(
  report: SavedAggregate,
  args: ResultRecipe["arguments"],
) {
  const roles = new Set<string>();
  let tests = 0;
  let variants = 0;
  for (const arg of args) {
    if (arg.kind !== "input") continue;
    switch (arg.flag) {
      case "--inventory":
        if (report.command !== "simulate") roles.add("inventory");
        break;
      case "--test-evidence":
        roles.add(`test-evidence-${tests++}`);
        break;
      case "--variant": {
        const prefix = `variant-${++variants}-`;
        roles.add(`${prefix}scenario`);
        const variant =
          report.basis === "point-in-time-model"
            ? report.integration?.forecasts[variants - 1]
            : undefined;
        if (variant?.status === "linked")
          allowScenarioArtifacts(
            roles,
            prefix,
            variant.report.assumptions.capabilities.changes.length,
          );
        break;
      }
      default:
        roles.add(arg.flag.slice(2));
    }
  }
  if (!roles.has("scenario")) return roles;
  if (report.kind === "simulation" && "inputReceipt" in report)
    allowScenarioArtifacts(
      roles,
      "",
      report.assumptions.capabilities.changes.length,
    );
  else if (report.kind === "simulation-experiment") {
    for (const [i, setting] of report.settings.entries()) {
      for (const arm of ["control", "variant"] as const) {
        const detail = setting[arm];
        if (!detail) continue;
        const prefix = `settings-${i}-${arm}`;
        roles.add(prefix);
        allowScenarioArtifacts(
          roles,
          `${prefix}-`,
          detail.assumptions.capabilities.changes.length,
        );
      }
    }
  } else if (
    report.command === "simulate" &&
    report.basis === "provider-algorithm-totals"
  ) {
    // Totals reports omit change details. Limit roles to the scenario wire bound.
    allowScenarioArtifacts(roles, "", 256);
  }
  return roles;
}
const payload = z.strictObject({
  provenance: z.strictObject({
    product: z.literal("latchmap"),
    version: receipt.shape.runtime.shape.version,
    ordering: z.literal("canonical-v1"),
    evidenceCut: utc,
    semanticInputs: z.array(input).max(512),
    limits,
  }),
  report,
});

const savedDisposition = nestedDisposition.extend({
  evidence: z.enum(["complete", "partial", "not-applicable"]),
});

export const resultEnvelope = z
  .strictObject({
    kind: z.literal("result"),
    schemaVersion,
    disposition: savedDisposition,
    payload,
    payloadDigest: sha256Hex,
    receipt: bundleReceipt,
  })
  .superRefine((bundle, ctx) => {
    const {
      payload: { provenance, report },
      receipt: run,
    } = bundle;
    function reject(path: (string | number)[]) {
      invalidArithmetic(ctx, path);
    }
    if (run.endedAt < run.startedAt)
      ctx.addIssue({
        code: "custom",
        message: "INVALID_CHRONOLOGY",
        path: ["receipt", "endedAt"],
      });
    const flags = new Set<ResultRecipe["arguments"][number]["flag"]>();
    let example: "twelve" | "supabase" | "deadline" | "emergency" | undefined;
    if (run.recipe.command !== report.command)
      reject(["receipt", "recipe", "command"]);
    for (const [i, arg] of run.recipe.arguments.entries()) {
      if (
        flags.has(arg.flag) &&
        arg.flag !== "--source" &&
        arg.flag !== "--variant" &&
        arg.flag !== "--test-evidence"
      )
        reject(["receipt", "recipe", "arguments", i]);
      flags.add(arg.flag);
      if (arg.flag === "--example") example = arg.value;
      if (arg.flag === "--rp") {
        if (
          report.basis !== "point-in-time-model" ||
          arg.value !== report.scope.rp ||
          !run.recipe.arguments.some(({ flag }) => flag === "--inventory")
        )
          reject(["receipt", "recipe", "arguments", i]);
      } else if (arg.flag === "--reference-time") {
        const matches =
          "snapshotAgeMs" in report
            ? report.snapshotAgeMs ===
              Date.parse(arg.value) - Date.parse(report.asOf)
            : report.basis === "declared-evidence" &&
              report.gateAt === arg.value;
        if (!matches) reject(["receipt", "recipe", "arguments", i]);
      }
    }
    if (
      !flags.has("--reference-time") &&
      (("snapshotAgeMs" in report && report.snapshotAgeMs !== null) ||
        (report.basis === "declared-evidence" && report.gateAt !== report.asOf))
    )
      reject(["receipt", "recipe", "arguments"]);
    const inventoryFlag = flags.has("--inventory");
    const scenarioFlag = flags.has("--scenario");
    const policyFlag = flags.has("--policy");
    const totalsFlag = flags.has("--provider-totals");
    const anchorFlag = flags.has("--history-anchor");
    const integrated =
      report.basis === "point-in-time-model" ? report.integration : undefined;
    const linkedAudit =
      report.basis === "declared-evidence"
        ? report
        : integrated?.audit.status === "linked"
          ? integrated.audit.report
          : undefined;
    const auditSelected =
      report.basis === "declared-evidence" ||
      (integrated !== undefined && integrated.audit.status !== "not-requested");
    if (
      flags.has("--environment") !== auditSelected ||
      (!auditSelected &&
        (flags.has("--source") ||
          flags.has("--rules") ||
          flags.has("--capabilities"))) ||
      (linkedAudit !== undefined &&
        (flags.has("--rules") !== (linkedAudit.inputDigests.rules !== null) ||
          flags.has("--capabilities") !==
            (linkedAudit.inputDigests.capabilities !== null) ||
          anchorFlag !== (linkedAudit.inputDigests.historyAnchor !== null))) ||
      flags.has("--test-evidence") !==
        (integrated?.tests.samples.length ?? 0) > 0 ||
      run.recipe.arguments.filter(({ flag }) => flag === "--variant").length !==
        (integrated?.forecasts.length ?? 0)
    )
      reject(["receipt", "recipe", "arguments"]);
    let sourceMatches = flags.has("--bundle");
    if (report.kind === "simulation") {
      sourceMatches &&= !policyFlag && !totalsFlag;
      sourceMatches &&=
        "example" in report
          ? report.example === example &&
            !scenarioFlag &&
            !inventoryFlag &&
            !anchorFlag
          : example === undefined &&
            scenarioFlag &&
            inventoryFlag ===
              (report.inputReceipt.population === "expanded-synthetic") &&
            anchorFlag ===
              (report.inputReceipt.historyAnchor === "verified-operator-input");
    } else if (report.basis === "declared-evidence") {
      sourceMatches &&=
        example === undefined &&
        !scenarioFlag &&
        !totalsFlag &&
        flags.has("--environment") &&
        inventoryFlag === (report.inputDigests.inventory !== null) &&
        policyFlag === (report.inputDigests.policy !== null);
    } else if (report.basis === "point-in-time-model") {
      sourceMatches &&=
        policyFlag &&
        !scenarioFlag &&
        !totalsFlag &&
        (inventoryFlag
          ? example === undefined
          : example === "twelve" || example === "supabase") &&
        (report.migration.baselineAt === null || example === "twelve") &&
        (report.integration === undefined || inventoryFlag);
    } else if (report.command === "assess") {
      sourceMatches &&=
        example === undefined &&
        policyFlag &&
        totalsFlag &&
        !inventoryFlag &&
        !scenarioFlag &&
        !anchorFlag;
    } else {
      sourceMatches &&=
        example === undefined &&
        scenarioFlag &&
        !inventoryFlag &&
        !policyFlag &&
        !totalsFlag &&
        (report.kind !== "simulation-experiment" || !anchorFlag);
    }
    if (!sourceMatches) reject(["receipt", "recipe", "arguments"]);
    for (const [roles, path] of [
      [provenance.semanticInputs, ["payload", "provenance", "semanticInputs"]],
      [run.rawInputDigests, ["receipt", "rawInputDigests"]],
    ] as const) {
      const used = new Set<string>();
      for (const [index, { role }] of roles.entries()) {
        if (used.has(role)) reject([...path, index, "role"]);
        used.add(role);
      }
    }
    const snapshot =
      report.kind === "simulation"
        ? report.analysis.snapshot
        : report.kind === "simulation-experiment"
          ? report.snapshot
          : report.asOf;
    if (provenance.evidenceCut !== snapshot)
      reject(["payload", "provenance", "evidenceCut"]);
    const semantic = new Map(
      provenance.semanticInputs.map(({ role, sha256 }) => [role, sha256]),
    );
    function inputMatches(role: string, digest: string | null) {
      if (semantic.get(role) !== (digest ?? undefined))
        reject(["payload", "provenance", "semanticInputs"]);
      semantic.delete(role);
    }
    if (linkedAudit)
      for (const [role, digest] of Object.entries(linkedAudit.inputDigests))
        inputMatches(`audit-${role}`, digest);
    const measured = new Map<string, string>();
    for (const source of linkedAudit?.sources ?? [])
      if (source.state === "inspected")
        measured.set(`source-${source.id}`, source.sha256);
    if (report.kind === "simulation" && "inputReceipt" in report)
      for (const override of report.inputReceipt.overrides)
        measured.set(override.role, override.sha256);
    if (linkedAudit) {
      const selected = new Set<string>();
      for (const [i, arg] of run.recipe.arguments.entries())
        if (arg.flag === "--source") {
          const role = `source-${arg.id}`;
          if (selected.has(role) || !measured.has(role))
            reject(["receipt", "recipe", "arguments", i]);
          selected.add(role);
        }
      if (selected.size !== measured.size)
        reject(["receipt", "recipe", "arguments"]);
    }
    const available = reportedRawRoles(report, run.recipe.arguments);
    for (const [i, entry] of run.rawInputDigests.entries()) {
      if (
        entry.role.startsWith("source-") ||
        entry.role === "expanded-inventory"
      ) {
        if (measured.get(entry.role) !== entry.sha256)
          reject(["receipt", "rawInputDigests", i]);
        measured.delete(entry.role);
      } else if (!available.has(entry.role)) {
        reject(["receipt", "rawInputDigests", i]);
      }
    }
    if (measured.size > 0) reject(["receipt", "rawInputDigests"]);
    if (report.kind === "simulation") {
      inputMatches("scenario", report.scenarioDigest);
      inputMatches("population", report.populationDigest);
      inputMatches("policy", report.policy.digest);
      if ("inputReceipt" in report)
        inputMatches("capabilities", report.assumptions.capabilities.initial);
    } else if (report.kind === "simulation-experiment") {
      inputMatches("grid", report.gridDigest);
      inputMatches("population", report.populationDigest);
    } else if (report.basis === "point-in-time-model") {
      inputMatches("policy", report.policy.current.digest);
      if (report.integration)
        inputMatches("inventory", report.integration.inventoryDigest);
      else if (!semantic.delete("inventory"))
        reject(["payload", "provenance", "semanticInputs"]);
      if (example === "twelve" && !semantic.delete("campaign"))
        reject(["payload", "provenance", "semanticInputs"]);
    } else if (report.basis === "provider-algorithm-totals") {
      inputMatches("provider-totals", report.inputDigest);
      inputMatches(
        "policy",
        report.command === "assess"
          ? report.policy.current.digest
          : report.policy.digest,
      );
      if (report.command === "simulate")
        inputMatches("scenario", report.scenarioDigest);
    }
    if (semantic.size !== 0)
      reject(["payload", "provenance", "semanticInputs"]);
    const illustrative =
      (report.kind === "simulation" && !("population" in report)) ||
      report.kind === "simulation-experiment";
    const missingRuns =
      report.kind === "simulation-experiment" && report.runs.missing > 0;
    if (
      bundle.disposition.evidence === "not-applicable" &&
      (!illustrative || missingRuns)
    )
      reject(["disposition", "evidence"]);
    if (bundle.disposition.evidence === "complete") {
      const gap =
        illustrative ||
        report.basis === "provider-algorithm-totals" ||
        (report.basis === "point-in-time-model" &&
          (assessmentModelIsPartial(report) ||
            (report.integration !== undefined &&
              attachmentEvidenceIsPartial(report.integration)))) ||
        (report.basis === "declared-evidence" &&
          auditHasVisibleEvidenceGap(report)) ||
        (report.kind === "simulation" &&
          "population" in report &&
          frozenHasVisibleEvidenceGap(report));
      if (gap) reject(["disposition", "evidence"]);
    }
    if (
      resultPayloadDigest(bundle.disposition, bundle.payload) !==
      bundle.payloadDigest
    )
      ctx.addIssue({
        code: "custom",
        message: "RESULT_DIGEST_MISMATCH",
        path: ["payloadDigest"],
      });
  });

export type ResultEnvelope = z.output<typeof resultEnvelope>;
export type ResultRecipe = ResultEnvelope["receipt"]["recipe"];

// Bind the disposition, but not the machine-specific receipt, to the content.
export function resultPayloadDigest(
  disposition: unknown,
  payload: unknown,
): string {
  return payloadDigest("result", { disposition, payload });
}

export function validateResultEnvelope(value: unknown): ResultEnvelope {
  return validated(resultEnvelope, value);
}
