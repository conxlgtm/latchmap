import { payloadDigest } from "@latchmap/adapters/contracts";
import type { AuditEnvironment } from "@latchmap/core/audit-input";
import { policyInstant } from "@latchmap/core/policy-history";
import { readScopedDocument, type ObserveInput } from "./document-input.ts";
import { CliFault } from "./fault.ts";
import type { InventoryLimits } from "./inventory-input.ts";
import type {
  AssessmentTestGap,
  AssessmentTestSample,
  AssessmentTestSlot,
  AuditFileReport,
} from "./public-result.ts";

interface TestScope {
  readonly rp: string;
  readonly asOf: string;
  readonly referenceTime: string;
  readonly inventoryDigest: string;
  readonly policyDigest: string;
  readonly environment: AuditEnvironment | undefined;
  readonly environmentDigest: string | null;
}

export function auditBindingDigest(report: AuditFileReport): string {
  const { environment, historyAnchor, capabilities, rules } =
    report.inputDigests;
  return payloadDigest("environment", {
    environment,
    historyAnchor,
    capabilities,
    rules,
    sources: report.sources.map((source) => ({
      id: source.id,
      sha256: source.state === "inspected" ? source.sha256 : null,
    })),
  });
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function readAssessmentTests(
  paths: readonly string[],
  expected: TestScope,
  limits: InventoryLimits,
  signal: AbortSignal,
  observe?: ObserveInput,
): Promise<AssessmentTestSlot> {
  const targets = new Map(
    (expected.environment?.compatibility ?? []).map((target) => [
      target.id,
      target.request.maxAgeMs,
    ]),
  );
  const digests = new Set<string>();
  const samples: AssessmentTestSample[] = [];
  const outcomes = new Map<string, number>();
  const reference = policyInstant(expected.referenceTime);
  for (const [index, path] of paths.entries()) {
    const pointer = `/test-evidence/${index}`;
    const doc = await readScopedDocument(
      path,
      pointer,
      limits,
      signal,
      observe,
    );
    if (doc.kind !== "lab-result")
      throw new CliFault(2, "EXPECTED_LAB_RESULT", `${pointer}/kind`);
    const digest = payloadDigest("lab-result", doc);
    if (digests.has(digest)) continue;
    digests.add(digest);
    const common: AssessmentTestGap[] = [];
    const { scope } = doc;
    if (!expected.environment) common.push("environment-unavailable");
    if (
      scope.rp !== expected.rp ||
      (expected.environment && scope.environment !== expected.environment.id)
    )
      common.push("scope");
    if (scope.asOf !== expected.asOf) common.push("snapshot-time");
    if (scope.inventoryDigest !== expected.inventoryDigest)
      common.push("inventory-digest");
    if (scope.policyDigest !== expected.policyDigest)
      common.push("policy-digest");
    if (
      expected.environmentDigest !== null &&
      scope.environmentDigest !== expected.environmentDigest
    )
      common.push("environment-digest");
    for (const test of doc.tests) {
      const maxAge = targets.get(test.target);
      const reasons = [...common];
      if (expected.environment && maxAge === undefined)
        reasons.push("target-undeclared");
      if (test.at !== null && test.at > expected.asOf)
        reasons.push("test-after-evidence-cut");
      if (test.expiresAt !== null && test.expiresAt <= expected.referenceTime)
        reasons.push("test-expired");
      if (
        test.at !== null &&
        maxAge !== undefined &&
        reference - policyInstant(test.at) > maxAge
      )
        reasons.push("test-too-old");
      const sample = {
        artifact: doc.id,
        digest,
        target: test.target,
        outcome: test.status,
        at: test.at,
        expiresAt: test.expiresAt,
      };
      if (reasons.length > 0)
        samples.push({ ...sample, status: "unmatched", reasons });
      else {
        samples.push({ ...sample, status: "linked" });
        if (test.status !== "unrun") {
          const bit = test.status === "passed" ? 1 : 2;
          outcomes.set(test.target, (outcomes.get(test.target) ?? 0) | bit);
        }
      }
    }
  }
  samples.sort(
    (a, b) =>
      compare(a.artifact, b.artifact) ||
      compare(a.digest, b.digest) ||
      compare(a.target, b.target),
  );
  return {
    state: outcomes.size === 0 ? "untested" : "synthetic-fixture",
    observed: "untested",
    targets: [...targets.keys()].sort(compare).map((id) => {
      const bits = outcomes.get(id);
      const state =
        bits === 1
          ? "sample-pass"
          : bits === 2
            ? "sample-fail"
            : bits === 3
              ? "sample-conflict"
              : "untested";
      return { id, state };
    }),
    samples,
  };
}
