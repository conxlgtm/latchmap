import { z } from "zod";
import { count } from "./wire.ts";

export const reportText = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
export const reportCode = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/u);
export const bucketIds = ["T", "O", "R", "N", "U"] as const;
export const statusIds = ["yes", "no", "unknown"] as const;
export const buckets = z.record(z.enum(bucketIds), count);
export const statuses = z.record(z.enum(statusIds), count);
export const transitions = z.record(z.enum(bucketIds), buckets);
export const uncertainty = z.strictObject({
  directOnly: count,
  recoveryOnly: count,
  both: count,
});
export const signedCount = z.int();

interface ModelEvidenceView {
  readonly direct: { readonly unknown: number };
  readonly recovery: { readonly unknown: number };
  readonly targetCoverage: { readonly unknownOutcomes: number | null };
}

type ModelEvidence = {
  readonly population: {
    readonly coverage: "complete" | "partial" | "unknown";
    readonly declared: number | null;
    readonly omitted: number | null;
    readonly paths: Readonly<
      Record<string, { readonly partial: number; readonly unknown: number }>
    >;
  };
  readonly credentials: { readonly accountsWithUnresolvedAlgorithm: number };
  readonly current: ModelEvidenceView;
  readonly retireNow: ModelEvidenceView;
};

function unresolvedView(view: ModelEvidenceView): boolean {
  return (
    view.direct.unknown > 0 ||
    view.recovery.unknown > 0 ||
    (view.targetCoverage.unknownOutcomes ?? 0) > 0
  );
}

export function assessmentModelIsPartial({
  population,
  credentials,
  current,
  retireNow,
}: ModelEvidence): boolean {
  return (
    population.coverage !== "complete" ||
    population.declared === null ||
    (population.omitted ?? 0) > 0 ||
    credentials.accountsWithUnresolvedAlgorithm > 0 ||
    Object.values(population.paths).some(
      ({ partial, unknown }) => partial > 0 || unknown > 0,
    ) ||
    unresolvedView(current) ||
    unresolvedView(retireNow)
  );
}

type EvidenceLink =
  | { readonly status: "unmatched" }
  | {
      readonly status: "linked";
      readonly report: {
        readonly disposition: {
          readonly evidence: "complete" | "partial" | "not-applicable";
        };
      };
    };

interface AttachmentEvidence {
  readonly audit: EvidenceLink | { readonly status: "not-requested" };
  readonly forecasts: readonly EvidenceLink[];
  readonly tests: {
    readonly targets: readonly unknown[];
    readonly samples: readonly { readonly status: "linked" | "unmatched" }[];
  };
}

function linkIsPartial(link: AttachmentEvidence["audit"]): boolean {
  return (
    link.status === "unmatched" ||
    (link.status === "linked" && link.report.disposition.evidence === "partial")
  );
}

export function attachmentEvidenceIsPartial({
  audit,
  forecasts,
  tests,
}: AttachmentEvidence): boolean {
  return (
    linkIsPartial(audit) ||
    forecasts.some(linkIsPartial) ||
    tests.targets.length > 0 ||
    tests.samples.some(({ status }) => status === "unmatched")
  );
}

export const nestedDisposition = z.strictObject({
  execution: z.literal("complete"),
  evidence: z.enum(["complete", "partial"]),
  decision: z.literal("unevaluated"),
  gate: z.literal("not-requested"),
});

export function invalidArithmetic(
  ctx: z.RefinementCtx,
  path: (string | number)[],
): void {
  ctx.addIssue({ code: "custom", message: "INCONSISTENT_RESULT", path });
}
