import { isScheduledBenchmarkEvidence } from "./release-benchmark.ts";
import type { ScheduledBenchmarkEvidence } from "./release-benchmark.ts";
import { isDurableRaceEvidence, releaseLabPlan } from "./release-lab.ts";
import type { DurableRaceEvidence } from "./release-lab.ts";
import {
  isReleaseLane,
  releaseBoundaryTools,
  RELEASE_MATRIX,
} from "./release-matrix.ts";
import type { ReleaseLane, ReleaseProfile } from "./release-matrix.ts";
import { isWorkspaceEvidence, workspacePassed } from "./release-workspace.ts";
import type { WorkspaceEvidence } from "./release-workspace.ts";

export interface ReleaseReceipt {
  readonly kind: "release-receipt";
  readonly schemaVersion: typeof RELEASE_MATRIX.schemaVersion;
  readonly lane: ReleaseLane;
  readonly revision: string;
  readonly lockSha256: string;
  readonly batch: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly status: "passed" | "failed" | "inconclusive";
  readonly counts: {
    readonly passed: number;
    readonly failed: number;
    readonly skipped: number;
    readonly inconclusive: number;
  };
  readonly evidence: {
    readonly workspace: WorkspaceEvidence | null;
    readonly durableRaces: DurableRaceEvidence | null;
    readonly performanceSmoke: ScheduledBenchmarkEvidence | null;
  };
  readonly seeds: readonly string[];
  readonly environment: {
    readonly platform: string;
    readonly arch: string;
    readonly osRelease: string;
    readonly node: string;
    readonly postgres: string | null;
    readonly chromium: string | null;
    readonly strace: string | null;
    readonly setpriv: string | null;
  };
  readonly artifacts: readonly {
    readonly role: string;
    readonly sha256: string;
  }[];
}

interface ExpectedInputs {
  readonly revision: string;
  readonly lockSha256: string;
  readonly packageSha256: string;
  readonly semanticSha256: string;
  readonly batch: string;
  readonly verifiedAt: string;
}

export type ReleaseExpectation = ExpectedInputs &
  (
    | { readonly profile: Exclude<ReleaseProfile, "candidate"> }
    | {
        readonly profile: "candidate";
        readonly benchmarkSha256: string;
      }
  );

const mismatchCodes = {
  package: "package_digest_mismatch",
  semantic: "semantic_digest_mismatch",
  benchmark: "benchmark_digest_mismatch",
} as const;

export type ReleaseIssueCode =
  | (typeof mismatchCodes)[keyof typeof mismatchCodes]
  | "invalid_expectation"
  | "too_many_receipts"
  | "invalid_receipt"
  | "unknown_lane"
  | "unexpected_lane"
  | "duplicate_receipt"
  | "missing_receipt"
  | "revision_mismatch"
  | "batch_mismatch"
  | "lock_digest_mismatch"
  | "invalid_clock"
  | "future_receipt"
  | "stale_receipt"
  | "receipt_not_passed"
  | "invalid_counts"
  | "invalid_coverage"
  | "invalid_environment"
  | "invalid_artifacts"
  | "missing_artifact"
  | "lab_run_order";

type ReleaseVerification =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: ReleaseIssueCode;
      readonly lane?: ReleaseLane;
    };

const receiptFields = [
  "kind",
  "schemaVersion",
  "lane",
  "revision",
  "lockSha256",
  "batch",
  "startedAt",
  "endedAt",
  "status",
  "counts",
  "evidence",
  "seeds",
  "environment",
  "artifacts",
] as const;
const countFields = ["passed", "failed", "skipped", "inconclusive"] as const;
const evidenceFields = [
  "workspace",
  "durableRaces",
  "performanceSmoke",
] as const;
const environmentFields = [
  "platform",
  "arch",
  "osRelease",
  "node",
  "postgres",
  "chromium",
  "strace",
  "setpriv",
] as const;
const artifactFields = ["role", "sha256"] as const;
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const token = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const seedToken = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const osVersion = /^[0-9][A-Za-z0-9._+-]*$/;
const postgresVersion = /^(?:17\.\d+|170\d{3})$/;
const chromiumVersion = /^\d+\.\d+\.\d+\.\d+$/;

function hasFields<key extends string>(
  value: unknown,
  fields: readonly key[],
): value is Record<key, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !fields.every((field) => Object.hasOwn(value, field))
  ) {
    return false;
  }
  for (const field in value) {
    if (!fields.some((known) => known === field)) {
      return false;
    }
  }
  return true;
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function safeString(
  value: unknown,
  maxLength: number,
  pattern: RegExp,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxLength &&
    pattern.test(value)
  );
}

function isRevision(value: unknown): value is string {
  return safeString(value, 40, /^[0-9a-f]{40}$/);
}

function isSha256(value: unknown): value is string {
  return safeString(value, 64, /^[0-9a-f]{64}$/);
}

function readClock(value: unknown): number | undefined {
  if (!safeString(value, 24, utc)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value
    ? time
    : undefined;
}

function validSeeds(value: unknown): boolean {
  if (!isArray(value) || value.length > 128) return false;
  for (const seed of value) {
    if (!safeString(seed, 128, seedToken)) return false;
  }
  return true;
}

function passingCounts(value: unknown, lane: ReleaseLane): boolean {
  return (
    hasFields(value, countFields) &&
    typeof value.passed === "number" &&
    Number.isSafeInteger(value.passed) &&
    value.passed > 0 &&
    (lane !== "cli-linux-x64" || value.passed === 8) &&
    (lane !== "cli-darwin-arm64" || value.passed === 11) &&
    ((lane !== "lab-smoke" &&
      lane !== "lab-full-1" &&
      lane !== "lab-full-2" &&
      lane !== "lab-full-3") ||
      value.passed === releaseLabPlan(lane).length) &&
    value.failed === 0 &&
    value.skipped === 0 &&
    value.inconclusive === 0
  );
}

function validEnvironment(value: unknown, lane: ReleaseLane): boolean {
  const policy = RELEASE_MATRIX.lanes[lane];
  const tools = releaseBoundaryTools(lane);
  return (
    hasFields(value, environmentFields) &&
    value.platform === policy.platform &&
    value.arch === policy.arch &&
    safeString(value.osRelease, 128, osVersion) &&
    (value.node === RELEASE_MATRIX.node ||
      value.node === `v${RELEASE_MATRIX.node}`) &&
    (policy.lab
      ? safeString(value.postgres, 24, postgresVersion)
      : value.postgres === null) &&
    (policy.lab
      ? safeString(value.chromium, 32, chromiumVersion)
      : value.chromium === null) &&
    value.strace === tools.strace &&
    value.setpriv === tools.setpriv
  );
}

function validCoverage(value: unknown, lane: ReleaseLane): boolean {
  if (!hasFields(value, evidenceFields)) return false;
  if (lane === "workspace" || lane === "workspace-full") {
    if (
      !isWorkspaceEvidence(value.workspace) ||
      !workspacePassed(value.workspace, RELEASE_MATRIX.histories[lane])
    )
      return false;
  } else if (value.workspace !== null) return false;
  if (RELEASE_MATRIX.fullLabLanes.some((full) => full === lane)) {
    if (!isDurableRaceEvidence(value.durableRaces)) return false;
  } else if (value.durableRaces !== null) return false;
  return lane === "performance-smoke"
    ? isScheduledBenchmarkEvidence(value.performanceSmoke)
    : value.performanceSmoke === null;
}

function checkArtifacts(
  value: unknown,
  lane: ReleaseLane,
  expected: ReleaseExpectation,
): ReleaseIssueCode | undefined {
  if (!isArray(value) || value.length > 16) return "invalid_artifacts";
  const required = RELEASE_MATRIX.lanes[lane].artifacts;
  if (value.length === 0) {
    return required.length > 0 ? "missing_artifact" : undefined;
  }
  const artifacts = new Map<string, string>();
  for (const artifact of value) {
    if (
      !hasFields(artifact, artifactFields) ||
      typeof artifact.role !== "string" ||
      !required.some((role) => role === artifact.role) ||
      !isSha256(artifact.sha256) ||
      artifacts.has(artifact.role)
    ) {
      return "invalid_artifacts";
    }
    artifacts.set(artifact.role, artifact.sha256);
  }
  for (const role of required) {
    const digest = artifacts.get(role);
    if (digest === undefined) return "missing_artifact";
    const approved =
      role === "package"
        ? expected.packageSha256
        : role === "semantic"
          ? expected.semanticSha256
          : expected.profile === "candidate"
            ? expected.benchmarkSha256
            : undefined;
    if (digest !== approved) return mismatchCodes[role];
  }
  return undefined;
}

function checkReceipt(
  value: unknown,
  lane: ReleaseLane,
  expected: ReleaseExpectation,
  verifiedAt: number,
  priorLabEnd: number | undefined,
): ReleaseIssueCode | number {
  if (
    !hasFields(value, receiptFields) ||
    value.kind !== "release-receipt" ||
    value.schemaVersion !== RELEASE_MATRIX.schemaVersion ||
    !isRevision(value.revision) ||
    !isSha256(value.lockSha256) ||
    !safeString(value.batch, 128, token) ||
    !validSeeds(value.seeds) ||
    (value.status !== "passed" &&
      value.status !== "failed" &&
      value.status !== "inconclusive")
  ) {
    return "invalid_receipt";
  }
  if (value.revision !== expected.revision) return "revision_mismatch";
  if (value.lockSha256 !== expected.lockSha256) return "lock_digest_mismatch";
  if (value.batch !== expected.batch) return "batch_mismatch";
  if (value.status !== "passed") return "receipt_not_passed";
  if (!passingCounts(value.counts, lane)) return "invalid_counts";
  if (!validCoverage(value.evidence, lane)) return "invalid_coverage";
  if (!validEnvironment(value.environment, lane)) return "invalid_environment";

  const start = readClock(value.startedAt);
  const end = readClock(value.endedAt);
  if (start === undefined || end === undefined || start > end) {
    return "invalid_clock";
  }
  if (end > verifiedAt) return "future_receipt";
  if (verifiedAt - start > RELEASE_MATRIX.maxAgeMs) return "stale_receipt";
  if (priorLabEnd !== undefined && (start === end || start < priorLabEnd)) {
    return "lab_run_order";
  }
  return checkArtifacts(value.artifacts, lane, expected) ?? end;
}

// The caller selects and binds the evidence. Receipt fields do not establish trust.
export function verifyRelease(
  receipts: readonly unknown[],
  expected: ReleaseExpectation,
): ReleaseVerification {
  const verifiedAt = readClock(expected.verifiedAt);
  if (
    verifiedAt === undefined ||
    !Object.hasOwn(RELEASE_MATRIX.profiles, expected.profile) ||
    !isRevision(expected.revision) ||
    !isSha256(expected.lockSha256) ||
    !isSha256(expected.packageSha256) ||
    !isSha256(expected.semanticSha256) ||
    !safeString(expected.batch, 128, token) ||
    (expected.profile === "candidate" && !isSha256(expected.benchmarkSha256))
  ) {
    return { ok: false, code: "invalid_expectation" };
  }
  if (!isArray(receipts)) return { ok: false, code: "invalid_receipt" };
  if (receipts.length > 32) return { ok: false, code: "too_many_receipts" };
  const required = RELEASE_MATRIX.profiles[expected.profile];
  const byLane = new Map<ReleaseLane, unknown>();
  // Check cardinality before pass status so a second receipt cannot replace a failure.
  for (const value of receipts) {
    if (
      value === null ||
      typeof value !== "object" ||
      !("lane" in value) ||
      !Object.hasOwn(value, "lane") ||
      typeof value.lane !== "string"
    ) {
      return { ok: false, code: "invalid_receipt" };
    }
    const { lane } = value;
    if (!isReleaseLane(lane)) return { ok: false, code: "unknown_lane" };
    if (!required.some((item) => item === lane)) {
      return { ok: false, code: "unexpected_lane", lane };
    }
    if (byLane.has(lane)) return { ok: false, code: "duplicate_receipt", lane };
    byLane.set(lane, value);
  }

  let priorLabEnd = Number.NEGATIVE_INFINITY;
  for (const lane of required) {
    const value = byLane.get(lane);
    if (value === undefined)
      return { ok: false, code: "missing_receipt", lane };
    const fullLab = RELEASE_MATRIX.fullLabLanes.some(
      (fullLane) => fullLane === lane,
    );
    const result = checkReceipt(
      value,
      lane,
      expected,
      verifiedAt,
      fullLab ? priorLabEnd : undefined,
    );
    if (typeof result !== "number") return { ok: false, code: result, lane };
    if (fullLab) priorLabEnd = result;
  }
  return { ok: true };
}
