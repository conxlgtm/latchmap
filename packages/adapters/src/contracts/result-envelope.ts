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
    if (run.recipe.command !== report.command)
      reject(["receipt", "recipe", "command"]);
    if (
      run.recipe.arguments.filter(({ flag }) => flag === "--bundle").length !==
      1
    )
      reject(["receipt", "recipe", "arguments"]);
    let selectedRp = false;
    let selectedTime = false;
    for (const [i, arg] of run.recipe.arguments.entries()) {
      if (arg.flag === "--rp") {
        if (
          selectedRp ||
          report.basis !== "point-in-time-model" ||
          arg.value !== report.scope.rp ||
          !run.recipe.arguments.some(({ flag }) => flag === "--inventory")
        )
          reject(["receipt", "recipe", "arguments", i]);
        selectedRp = true;
      } else if (arg.flag === "--reference-time") {
        const matches =
          "snapshotAgeMs" in report
            ? report.snapshotAgeMs ===
              Date.parse(arg.value) - Date.parse(report.asOf)
            : report.basis === "declared-evidence" &&
              report.gateAt === arg.value;
        if (selectedTime || !matches)
          reject(["receipt", "recipe", "arguments", i]);
        selectedTime = true;
      }
    }
    if (
      !selectedTime &&
      (("snapshotAgeMs" in report && report.snapshotAgeMs !== null) ||
        (report.basis === "declared-evidence" && report.gateAt !== report.asOf))
    )
      reject(["receipt", "recipe", "arguments"]);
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
    }
    const linkedAudit =
      report.basis === "declared-evidence"
        ? report
        : report.basis === "point-in-time-model" &&
            report.integration?.audit.status === "linked"
          ? report.integration.audit.report
          : undefined;
    if (linkedAudit)
      for (const [role, digest] of Object.entries(linkedAudit.inputDigests))
        inputMatches(`audit-${role}`, digest);
    const sourceHashes = new Map<string, string>();
    for (const source of linkedAudit?.sources ?? [])
      if (source.state === "inspected")
        sourceHashes.set(`source-${source.id}`, source.sha256);
    for (const [i, entry] of run.rawInputDigests.entries()) {
      if (entry.role.startsWith("source-")) {
        if (sourceHashes.get(entry.role) !== entry.sha256)
          reject(["receipt", "rawInputDigests", i]);
        sourceHashes.delete(entry.role);
      }
    }
    if (sourceHashes.size > 0) reject(["receipt", "rawInputDigests"]);
    if (report.basis !== "point-in-time-model" && semantic.has("inventory"))
      reject(["payload", "provenance", "semanticInputs"]);
    for (const role of semantic.keys()) {
      if (
        role.startsWith("audit-") &&
        (!linkedAudit ||
          !Object.hasOwn(linkedAudit.inputDigests, role.slice(6)))
      )
        reject(["payload", "provenance", "semanticInputs"]);
    }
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
      else if (!semantic.has("inventory"))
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
