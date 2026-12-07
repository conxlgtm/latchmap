import { expect, test } from "vitest";
import type { ReleaseLane } from "../release-matrix.ts";
import { verifyRelease } from "../release-receipts.ts";
import type {
  ReleaseExpectation,
  ReleaseIssueCode,
  ReleaseReceipt,
} from "../release-receipts.ts";

const epoch = Date.UTC(2026, 0, 2);
const clock = (offsetMs: number) => new Date(epoch + offsetMs).toISOString();
const merge = {
  profile: "merge",
  revision: "1".repeat(40),
  lockSha256: "2".repeat(64),
  packageSha256: "3".repeat(64),
  semanticSha256: "4".repeat(64),
  batch: "synthetic-batch-1",
  verifiedAt: clock(160_000),
} as const satisfies ReleaseExpectation;
const candidate = {
  ...merge,
  profile: "candidate",
  benchmarkSha256: "5".repeat(64),
} as const satisfies ReleaseExpectation;

const mergeLanes = [
  "workspace",
  "pack",
  "cli-linux-x64",
  "lab-smoke",
] as const satisfies readonly ReleaseLane[];
const candidateLanes = [
  ...mergeLanes,
  "cli-darwin-arm64",
  "workspace-full",
  "pack-strict",
  "lab-full-1",
  "lab-full-2",
  "lab-full-3",
  "dependency-audit",
  "docs",
  "performance",
] as const satisfies readonly ReleaseLane[];

const durableRaces = {
  registration: {
    distinctFreshAccounts: 50,
    overlappingPairs: 50,
    registrationDenials: 50,
    duplicateEffects: 0,
    losingCredentialLoginDenials: 50,
    exactProofLogins: 52,
    startConflicts: 2,
  },
  incidents: (
    [
      ["incident:registration:incident-first", "denied"],
      ["incident:registration:finish-first", "pending_proof"],
      ["incident:proof:incident-first", "denied"],
      ["incident:proof:finish-first", "proved"],
    ] as const
  ).map(([name, finishReason]) => ({
    case: name,
    finishReason,
    staleSessionDenials: 2,
    freshLoginDenials: 2,
    staleFinishDenials: 1,
    independentLogins: 1,
  })),
};

const performanceSmoke = {
  sha256: "6".repeat(64),
  runner: {
    platform: "Linux",
    kernel: "7.3.5",
    machine: "x86_64",
    model: "Synthetic CPU",
    cpuAffinity: [0, 2, 4, 6],
    cpuMax: "max 100000",
    cpuGovernor: [null, null, null, null],
    memoryMax: "8589934592",
    swapMax: "0",
    filesystem: "ext4",
    initialFreeBytes: 20 * 1024 ** 3,
    separateVolume: true as const,
    node: "v26.14.0",
    sqlite: "3.54.1",
    python: "3.14.10",
    sampleSeconds: 0.05,
    interfaces: ["lo"],
  },
};

function workspaceCoverage(count: number) {
  return {
    files: 20,
    passed: 1_100,
    failed: 0,
    skipped: 0,
    inconclusive: 0,
    retried: 0,
    histories: [{ first: 0, count, seed: 0x912c8d1f }],
    faults: [
      "distrust",
      "proof",
      "ownership",
      "transaction-failure",
      "unknown",
      "deduplication",
    ] as const,
  };
}

function receipt(lane: ReleaseLane, index: number): ReleaseReceipt {
  const lab = lane.startsWith("lab-");
  const fullLab = lane.startsWith("lab-full-");
  const fenced = lane === "pack-strict" || fullLab;
  const cli = lane.startsWith("cli-");
  const darwin = lane === "cli-darwin-arm64";
  const artifacts = [];
  if (lane === "pack" || lane === "pack-strict" || cli) {
    artifacts.push({ role: "package", sha256: merge.packageSha256 });
  }
  if (cli) {
    artifacts.push({ role: "semantic", sha256: merge.semanticSha256 });
  }
  if (lane === "performance") {
    artifacts.push({ role: "benchmark", sha256: candidate.benchmarkSha256 });
  }
  return {
    kind: "release-receipt",
    schemaVersion: "1.1",
    lane,
    revision: merge.revision,
    lockSha256: merge.lockSha256,
    batch: merge.batch,
    startedAt: clock(index * 10_000),
    endedAt: clock(index * 10_000 + 5_000),
    status: "passed",
    counts: {
      passed: fullLab ? 14 : darwin ? 11 : cli ? 8 : 3,
      failed: 0,
      skipped: 0,
      inconclusive: 0,
    },
    evidence: {
      workspace:
        lane === "workspace"
          ? workspaceCoverage(1_000)
          : lane === "workspace-full"
            ? workspaceCoverage(10_000)
            : null,
      durableRaces: fullLab ? durableRaces : null,
      performanceSmoke: lane === "performance-smoke" ? performanceSmoke : null,
    },
    seeds: lab ? ["synthetic:45"] : [],
    environment: {
      platform: darwin ? "darwin" : "linux",
      arch: darwin ? "arm64" : "x64",
      osRelease: darwin ? "24.6.0" : "7.3.5-lab+1",
      node: "26.14.0",
      postgres: lab ? "17.12" : null,
      chromium: lab ? "158.0.8127.36" : null,
      strace: fenced || lane === "pack" || lane === "docs" ? "6.13" : null,
      setpriv: fenced ? "2.41.5" : null,
    },
    artifacts,
  };
}

const mergeReceipts = mergeLanes.map(receipt);
const candidateReceipts = candidateLanes.map(receipt);

function replaceLane(
  receipts: readonly ReleaseReceipt[],
  lane: ReleaseLane,
  patch: object,
): unknown[] {
  return receipts.map((entry) =>
    entry.lane === lane ? { ...entry, ...patch } : entry,
  );
}

test("approves complete merge, candidate, and scheduled evidence", () => {
  expect(verifyRelease(mergeReceipts, merge)).toEqual({ ok: true });
  expect(verifyRelease(candidateReceipts, candidate)).toEqual({ ok: true });
  const scheduled = candidateReceipts.map((row, index) =>
    row.lane === "performance" ? receipt("performance-smoke", index) : row,
  );
  expect(verifyRelease(scheduled, { ...merge, profile: "scheduled" })).toEqual({
    ok: true,
  });
  expect(
    verifyRelease(
      scheduled.filter((row) => row.lane !== "cli-darwin-arm64"),
      { ...merge, profile: "scheduled" },
    ),
  ).toEqual({
    ok: false,
    code: "missing_receipt",
    lane: "cli-darwin-arm64",
  });
  expect(verifyRelease(scheduled, candidate)).toEqual({
    ok: false,
    code: "unexpected_lane",
    lane: "performance-smoke",
  });
});

test("does not promote merge evidence or accept extra candidate lanes", () => {
  expect(verifyRelease(mergeReceipts, candidate)).toEqual({
    ok: false,
    code: "missing_receipt",
    lane: "cli-darwin-arm64",
  });
  expect(verifyRelease(candidateReceipts, merge)).toEqual({
    ok: false,
    code: "unexpected_lane",
    lane: "cli-darwin-arm64",
  });
});

test("rejects identical duplicates and retains the first lab failure", () => {
  const lane = "lab-full-1";
  const passing = receipt(lane, candidateLanes.indexOf(lane));
  const failed = replaceLane(candidateReceipts, lane, {
    status: "failed",
    counts: { passed: 2, failed: 1, skipped: 0, inconclusive: 0 },
  });
  expect(verifyRelease(failed, candidate)).toEqual({
    ok: false,
    code: "receipt_not_passed",
    lane,
  });
  for (const evidence of [
    [...candidateReceipts, passing],
    [...failed, passing],
    [passing, ...failed],
  ]) {
    expect(verifyRelease(evidence, candidate)).toEqual({
      ok: false,
      code: "duplicate_receipt",
      lane,
    });
  }
});

const badReceipts = [
  ["revision", { revision: "a".repeat(40) }, "revision_mismatch"],
  ["batch", { batch: "a-different-batch" }, "batch_mismatch"],
  ["stale clock", { startedAt: clock(-86_400_000) }, "stale_receipt"],
  ["future clock", { endedAt: clock(160_001) }, "future_receipt"],
  ["reversed clock", { startedAt: clock(5001) }, "invalid_clock"],
  [
    "UTC offset",
    { startedAt: "2026-01-02T00:00:00.000+00:00" },
    "invalid_clock",
  ],
  [
    "impossible date",
    { startedAt: "2025-02-30T00:00:00.000Z" },
    "invalid_clock",
  ],
  ["inconclusive status", { status: "inconclusive" }, "receipt_not_passed"],
  ["schema version", { schemaVersion: "2.0" }, "invalid_receipt"],
  [
    "unbounded seeds",
    { seeds: Array<string>(129).fill("seed") },
    "invalid_receipt",
  ],
  ["unsafe seed", { seeds: ["leak\nsecret"] }, "invalid_receipt"],
  ["unknown field", { leakedPath: "/private/secret" }, "invalid_receipt"],
  [
    "zero checks",
    { counts: { passed: 0, failed: 0, skipped: 0, inconclusive: 0 } },
    "invalid_counts",
  ],
  [
    "skipped check",
    { counts: { passed: 3, failed: 0, skipped: 1, inconclusive: 0 } },
    "invalid_counts",
  ],
  [
    "inconclusive check",
    { counts: { passed: 3, failed: 0, skipped: 0, inconclusive: 1 } },
    "invalid_counts",
  ],
  [
    "failed check",
    { counts: { passed: 3, failed: 1, skipped: 0, inconclusive: 0 } },
    "invalid_counts",
  ],
  [
    "unsafe count",
    { counts: { passed: 2 ** 53, failed: 0, skipped: 0, inconclusive: 0 } },
    "invalid_counts",
  ],
] as const satisfies readonly (readonly [string, object, ReleaseIssueCode])[];

test.each(badReceipts)("rejects %s evidence", (_name, patch, code) => {
  const lane = "workspace";
  expect(verifyRelease(replaceLane(mergeReceipts, lane, patch), merge)).toEqual(
    {
      ok: false,
      code,
      lane,
    },
  );
});

test("rejects unknown lanes without echoing receipt data", () => {
  expect(
    verifyRelease([...mergeReceipts, { lane: "leak\nsecret" }], merge),
  ).toEqual({
    ok: false,
    code: "unknown_lane",
  });
  expect(
    verifyRelease([...mergeReceipts, { lane: "__proto__" }], merge),
  ).toEqual({
    ok: false,
    code: "unknown_lane",
  });
  expect(verifyRelease([...mergeReceipts, null], merge)).toEqual({
    ok: false,
    code: "invalid_receipt",
  });
});

test("rejects candidate evidence that includes a retired Windows lane", () => {
  expect(
    verifyRelease(
      [
        ...candidateReceipts,
        { ...receipt("cli-darwin-arm64", 4), lane: "cli-win32-x64" },
      ],
      candidate,
    ),
  ).toEqual({ ok: false, code: "unknown_lane" });
});

test("rejects an oversized receipt list before evaluating entries", () => {
  expect(verifyRelease(Array<null>(33).fill(null), merge)).toEqual({
    ok: false,
    code: "too_many_receipts",
  });
});

test.each([
  ["cli-darwin-arm64", { platform: "linux" }],
  ["cli-darwin-arm64", { arch: "x64" }],
  ["cli-darwin-arm64", { osRelease: "/private/secret" }],
  ["workspace", { node: "26.14.1" }],
  ["lab-smoke", { postgres: null }],
  ["lab-smoke", { postgres: "16.12" }],
  ["lab-smoke", { chromium: null }],
  ["lab-smoke", { chromium: "not-a-version" }],
] as const)("rejects wrong %s environment: %j", (lane, patch) => {
  const environment = { ...receipt(lane, 0).environment, ...patch };
  expect(
    verifyRelease(
      replaceLane(candidateReceipts, lane, { environment }),
      candidate,
    ),
  ).toEqual({ ok: false, code: "invalid_environment", lane });
});

test.each([
  { startedAt: clock(74_999) },
  { startedAt: clock(50_000), endedAt: clock(55_000) },
  { startedAt: clock(80_000), endedAt: clock(80_000) },
])("rejects a full lab run out of sequence: %j", (patch) => {
  const lane = "lab-full-2";
  expect(
    verifyRelease(replaceLane(candidateReceipts, lane, patch), candidate),
  ).toEqual({ ok: false, code: "lab_run_order", lane });
});

test.each([
  ["package", "pack", "package_digest_mismatch"],
  ["semantic", "cli-linux-x64", "semantic_digest_mismatch"],
  ["benchmark", "performance", "benchmark_digest_mismatch"],
] as const)(
  "rejects coordinated changes to the %s digest",
  (role, lane, code) => {
    const tampered = candidateReceipts.map((entry) => ({
      ...entry,
      artifacts: entry.artifacts.map((artifact) =>
        artifact.role === role
          ? { ...artifact, sha256: "a".repeat(64) }
          : artifact,
      ),
    }));
    expect(verifyRelease(tampered, candidate)).toEqual({
      ok: false,
      code,
      lane,
    });
  },
);

test.each(["cli-linux-x64", "cli-darwin-arm64"] as const)(
  "binds the package and semantic digests in %s",
  (lane) => {
    for (const [role, code] of [
      ["package", "package_digest_mismatch"],
      ["semantic", "semantic_digest_mismatch"],
    ] as const) {
      const artifacts = receipt(lane, 0).artifacts.map((artifact) =>
        artifact.role === role
          ? { ...artifact, sha256: "a".repeat(64) }
          : artifact,
      );
      expect(
        verifyRelease(
          replaceLane(candidateReceipts, lane, { artifacts }),
          candidate,
        ),
      ).toEqual({ ok: false, code, lane });
    }
  },
);

test("rejects an older Apple Silicon receipt without the mount-ownership probe", () => {
  const lane = "cli-darwin-arm64";
  const counts = { ...receipt(lane, 0).counts, passed: 10 };
  expect(
    verifyRelease(replaceLane(candidateReceipts, lane, { counts }), candidate),
  ).toEqual({
    ok: false,
    code: "invalid_counts",
    lane,
  });
});

test("requires unique artifacts and the approved benchmark digest", () => {
  const lane = "pack";
  const artifacts = receipt(lane, 1).artifacts;
  expect(
    verifyRelease(replaceLane(mergeReceipts, lane, { artifacts: [] }), merge),
  ).toEqual({ ok: false, code: "missing_artifact", lane });
  expect(
    verifyRelease(
      replaceLane(mergeReceipts, lane, {
        artifacts: [...artifacts, ...artifacts],
      }),
      merge,
    ),
  ).toEqual({ ok: false, code: "invalid_artifacts", lane });
  expect(
    verifyRelease(
      replaceLane(mergeReceipts, lane, {
        artifacts: [...artifacts, { role: "semantic", sha256: "c".repeat(64) }],
      }),
      merge,
    ),
  ).toEqual({ ok: false, code: "invalid_artifacts", lane });
  expect(
    verifyRelease(candidateReceipts, { ...candidate, benchmarkSha256: "" }),
  ).toEqual({ ok: false, code: "invalid_expectation" });
});

test("requires distinct generated histories and each fault control", () => {
  const lane = "workspace-full";
  const valid = workspaceCoverage(10_000);
  const evidence = {
    workspace: valid,
    durableRaces: null,
    performanceSmoke: null,
  };
  for (const workspace of [
    null,
    workspaceCoverage(9_999),
    {
      ...valid,
      histories: [
        { first: 0, count: 5_000, seed: 0x912c8d1f },
        { first: 4_999, count: 5_001, seed: 0x912c8d1f },
      ],
    },
    { ...valid, faults: ["proof", ...valid.faults.slice(1)] },
    { ...valid, retried: 1 },
  ]) {
    expect(
      verifyRelease(
        replaceLane(candidateReceipts, lane, {
          evidence: { ...evidence, workspace },
        }),
        candidate,
      ),
    ).toEqual({ ok: false, code: "invalid_coverage", lane });
  }
  const fast = "workspace";
  expect(
    verifyRelease(
      replaceLane(mergeReceipts, fast, {
        evidence: { ...evidence, workspace: workspaceCoverage(999) },
      }),
      merge,
    ),
  ).toEqual({ ok: false, code: "invalid_coverage", lane: fast });
});

test("a full lab receipt cannot omit a durable race or the write-fence tool", () => {
  const lane = "lab-full-1";
  const valid = receipt(lane, 8);
  expect(
    verifyRelease(
      replaceLane(candidateReceipts, lane, {
        evidence: { ...valid.evidence, durableRaces: null },
      }),
      candidate,
    ),
  ).toEqual({ ok: false, code: "invalid_coverage", lane });
  expect(
    verifyRelease(
      replaceLane(candidateReceipts, lane, {
        environment: { ...valid.environment, setpriv: "2.41.4" },
      }),
      candidate,
    ),
  ).toEqual({ ok: false, code: "invalid_environment", lane });
});

test("rejects any missing lane or single-nibble lock digest change", () => {
  const seed = 0x45c0ffee;
  let state = seed;
  const draw = (size: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 0x1_0000_0000) * size);
  };
  for (let i = 0; i < 64; i++) {
    const lane = candidateLanes[i % candidateLanes.length];
    if (lane === undefined) throw new Error("Missing test lane");
    const evidence = candidateReceipts
      .map((entry) => ({ entry, order: draw(0x1_0000_0000) }))
      .sort((a, b) => a.order - b.order)
      .map(({ entry }) => entry);
    const nibble = draw(merge.lockSha256.length);
    const current = Number.parseInt(merge.lockSha256.charAt(nibble), 16);
    const changed = ((current + 1 + draw(15)) % 16).toString(16);
    const lockSha256 =
      merge.lockSha256.slice(0, nibble) +
      changed +
      merge.lockSha256.slice(nibble + 1);
    const label = `seed ${seed}, case ${i}`;
    expect(verifyRelease(evidence, candidate), label).toEqual({ ok: true });
    expect(
      verifyRelease(
        evidence.filter((entry) => entry.lane !== lane),
        candidate,
      ),
      label,
    ).toEqual({ ok: false, code: "missing_receipt", lane });
    expect(
      verifyRelease(replaceLane(evidence, lane, { lockSha256 }), candidate),
      label,
    ).toEqual({ ok: false, code: "lock_digest_mismatch", lane });
  }
});
