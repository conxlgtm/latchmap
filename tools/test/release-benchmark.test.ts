import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  checkReleaseBenchmark,
  checkScheduledBenchmark,
  isScheduledBenchmarkEvidence,
} from "../release-benchmark.ts";
import phase44 from "../release-benchmark-phase44.json" with { type: "json" };
import { RELEASE_MATRIX } from "../release-matrix.ts";

const revision = "1".repeat(40);
const reviewedVersion = "0.0.0";
const startedAt = "2026-01-01T00:00:00.000Z";
const endedAt = "2026-01-01T00:02:00.000Z";
const evaluatedAt = Date.parse(endedAt) + 1;
const gib = 1024 ** 3;
const same = "a".repeat(64);
const different = "b".repeat(64);
type Row = Record<string, unknown>;
const reviewedCases = new Map(Object.entries(phase44));

function object(value: unknown): Row {
  assert(value && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}

function fixture(smoke: boolean) {
  const n = smoke ? 128 : 1_000_000;
  const small = smoke ? n : 10_000;
  const reference = {
    platform: "Linux",
    kernel: "7.3.5",
    machine: "x86_64",
    model: "Synthetic CPU",
    cpuAffinity: [0, 2, 4, 6],
    cpuMax: "max 100000",
    cpuGovernor: [null, null, null, null],
    memoryMax: String(8 * gib),
    swapMax: "0",
    filesystem: "ext4",
    mountpoint: "/benchmark-scratch",
    separateVolume: true,
    initialFreeBytes: 20 * gib,
    node: `v${RELEASE_MATRIX.node}`,
    sqlite: "3.54.1",
    python: "3.14.10",
    sampleSeconds: 0.05,
    interfaces: ["lo"],
  };
  const rows: Row[] = [
    {
      reference,
      smoke,
      revision,
      startedAt,
      requiredReference: true,
      clock: "monotonic",
      processAccounting: "wait4",
    },
  ];
  function execution(run: string, workload: string, count: number) {
    const directory = `${reference.mountpoint}/run`;
    const argv = ["node", "--max-old-space-size=1024"];
    if (run === "interrupted") {
      argv.push("--import", `${directory}/interrupt.mjs`);
    }
    argv.push(
      "/src/tools/scale-run.ts",
      workload,
      String(count),
      `${directory}/${run}`,
    );
    if (workload === "b3" || workload === "b2-stream") {
      argv.push(
        `${directory}/fixture-${workload === "b3" ? "b3" : "b2"}-${count}`,
      );
    }
    if (run === "forced-row-limit") argv.push("rows");
    if (run === "forced-scratch-limit") argv.push("scratch");
    const row = {
      run,
      workload,
      count,
      argv,
      exceededTime: false,
      childProcessesObserved: 0,
      scratchResidueBytes: 0,
      wallSeconds: 1,
      peakRssBytes: 5_000,
      scratchHighWaterBytes: 100,
      userSeconds: 0.5,
      systemSeconds: 0.1,
      throttledMicros: 0,
      fileCacheStartBytes: 200,
      sampledFileCachePeakBytes: 300,
    };
    return row;
  }
  function preparation(kind: string, count: number) {
    const input = {
      sha256: same,
      bytes: count * 99,
      rows: {
        accounts: count,
        credentials: count,
        evidence: count,
        methods: 0,
        sessions: 0,
      },
    };
    const reviewed = reviewedCases.get(
      `${kind === "b2" ? "b2-stream" : "b3"}-${count}`,
    );
    const stream =
      !smoke && reviewed && "stream" in reviewed.inputs
        ? structuredClone(reviewed.inputs.stream)
        : input;
    rows.push({
      ...execution(`fixture-${kind}-${count}`, `prepare-${kind}`, count),
      status: 0,
      published: false,
      data: { status: "complete", accounts: count, ...stream },
    });
    return stream;
  }
  function refusal(run: string, count: number, status: number, code: string) {
    rows.push({
      ...execution(run, "b3", count),
      status,
      published: false,
      data: { status: "failed", code },
      ...(run === "physical-enospc" && {
        physicalDisk: {
          filesystem: "tmpfs",
          capacityBytes: 2_097_152,
          initialFreeBytes: 2_097_152,
          strace: "6.13",
          enospcCalls: 1,
        },
      }),
    });
  }
  const b2 = preparation("b2", n);
  const b3 = (smoke ? [n] : [small, 100_000, n]).map(
    (count) => ["b3", count, preparation("b3", count)] as const,
  );
  const plans = [
    ["b1-planned", n],
    ["b1-emergency", n],
    ["b1-constructed", n],
    ["b2-cohort", n],
    ["b2-stream", n, b2],
    ...b3,
  ] as const;
  function success(
    run: string,
    mode: string,
    count: number,
    input?: typeof b2,
  ) {
    const reviewed = smoke ? undefined : reviewedCases.get(`${mode}-${count}`);
    assert(smoke || reviewed);
    const events = reviewed?.events ?? count * 4;
    const buckets = { N: count, O: 0, R: 0, T: 0, U: 0 };
    const forecast = {
      decisionDigest: same,
      views: 5,
      buckets,
      counts: {},
      faults: {},
    };
    const inputs = {
      policy: same,
      scenario: same,
      population: same,
      ...(input && { stream: input }),
    };
    const outputs = [{ name: "forecast.json", sha256: same, bytes: 1_000 }];
    const assessment = {
      payloadDigest: same,
      current: buckets,
      retireNow: buckets,
    };
    if (mode === "b3") {
      outputs.unshift(
        {
          name: "assessment.json",
          sha256: run.endsWith("-0") ? same : different,
          bytes: 800,
        },
        { name: "assessment.html", sha256: same, bytes: 900 },
      );
    }
    rows.push({
      ...execution(run, mode, count),
      status: 0,
      published: true,
      eventsPerSecond: events,
      data: {
        status: "complete",
        accounts: count,
        events,
        forecast: structuredClone(reviewed?.forecast ?? forecast),
        inputs: structuredClone(reviewed?.inputs ?? inputs),
        ...(mode === "b3" && {
          assessment: structuredClone(
            reviewed && "assessment" in reviewed
              ? reviewed.assessment
              : assessment,
          ),
        }),
        outputs,
      },
    });
    return events;
  }
  refusal("forced-row-limit", n, 3, "MAX_ROWS");
  refusal("forced-scratch-limit", n, 3, "INVENTORY_SCRATCH_LIMIT");
  for (const [mode, count, input] of plans) {
    const events = success(`${mode}-${count}-0`, mode, count, input);
    for (let i = 1; i < (smoke ? 1 : 4); i++) {
      success(`${mode}-${count}-${i}`, mode, count, input);
    }
    if (!smoke) {
      rows.push({
        summary: mode,
        count,
        timed: 3,
        metrics: {
          wallSeconds: { median: 1, max: 1 },
          peakRssBytes: { median: 5_000, max: 5_000 },
          scratchHighWaterBytes: { median: 100, max: 100 },
          eventsPerSecond: { median: events, max: events },
        },
      });
    }
  }
  if (!smoke) {
    refusal("physical-enospc", small, 3, "INVENTORY_SCRATCH_LIMIT");
    refusal("interrupted", small, 130, "interrupted");
  }
  success("restart", "b3", small, b3[0]?.[2]);
  rows.push({
    status: "complete",
    smoke,
    endedAt,
    cgroupMemoryPeakBytes: 100_000,
  });
  return { rows, reference };
}

function withDossier(rows: Row[], use: (path: string, sha256: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "benchmark-test-"));
  try {
    const path = join(dir, "runs.ndjson");
    const bytes = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
    writeFileSync(path, bytes);
    use(path, hash("sha256", bytes));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(rows: Row[], name: string) {
  const row = rows.find(({ run }) => run === name);
  assert(row);
  return row;
}

function changeOutput(row: Row, name: string) {
  const { outputs } = object(row.data);
  assert(Array.isArray(outputs));
  const output = outputs.map(object).find((output) => output.name === name);
  assert(output);
  output.sha256 = different;
}

test("the candidate dossier accepts bounded runs with distinct assessment receipts", () => {
  withDossier(fixture(false).rows, (path, sha256) => {
    expect(
      checkReleaseBenchmark(path, revision, evaluatedAt, reviewedVersion),
    ).toBe(sha256);
  });
});

test("a different package version requires the original assessment artifacts", () => {
  withDossier(fixture(false).rows, (path) => {
    expect(() =>
      checkReleaseBenchmark(path, revision, evaluatedAt, "1.0.0"),
    ).toThrow();
  });
});

const mutations: [string, (rows: Row[]) => void][] = [
  [
    "missing attempt",
    (rows) => rows.splice(rows.indexOf(run(rows, "b3-10000-1")), 1),
  ],
  [
    "extra failure",
    (rows) => rows.splice(2, 0, { ...run(rows, "interrupted"), run: "extra" }),
  ],
  [
    "duplicate attempt",
    (rows) => Object.assign(run(rows, "b3-10000-1"), run(rows, "b3-10000-0")),
  ],
  [
    "changed forecast decision",
    (rows) => {
      const data = object(run(rows, "b3-10000-2").data);
      object(data.forecast).decisionDigest = different;
    },
  ],
  [
    "changed assessment payload",
    (rows) => {
      const data = object(run(rows, "b3-10000-2").data);
      object(data.assessment).payloadDigest = different;
    },
  ],
  [
    "changed HTML",
    (rows) => changeOutput(run(rows, "b3-10000-2"), "assessment.html"),
  ],
  [
    "changed restart input",
    (rows) => {
      object(object(run(rows, "restart").data).inputs).policy = different;
    },
  ],
  [
    "changed restart HTML",
    (rows) => changeOutput(run(rows, "restart"), "assessment.html"),
  ],
  [
    "contradictory summary",
    (rows) => {
      const summary = rows.find((row) => row.summary === "b1-planned");
      assert(summary);
      object(object(summary.metrics).wallSeconds).max = 2;
    },
  ],
  [
    "control without its forced limit",
    (rows) => {
      const { argv } = run(rows, "forced-row-limit");
      assert(Array.isArray(argv));
      argv.pop();
    },
  ],
  [
    "B2 decision mismatch",
    (rows) => {
      for (const row of rows.filter(
        ({ workload }) => workload === "b2-cohort",
      )) {
        object(object(row.data).forecast).decisionDigest = different;
      }
    },
  ],
  [
    "B2 output mismatch",
    (rows) => {
      for (const row of rows.filter(
        ({ workload }) => workload === "b2-cohort",
      )) {
        changeOutput(row, "forecast.json");
      }
    },
  ],
  ...["policy", "population", "scenario"].map(
    (key): [string, (rows: Row[]) => void] => [
      `coherent replacement of the ${key} digest`,
      (rows) => {
        for (const row of rows.filter(
          ({ eventsPerSecond }) => eventsPerSecond,
        )) {
          object(object(row.data).inputs)[key] = different;
        }
      },
    ],
  ),
  [
    "coherent replacement of the stream input",
    (rows) => {
      object(run(rows, "fixture-b2-1000000").data).sha256 = different;
      for (const row of rows.filter(
        ({ workload }) => workload === "b2-stream",
      )) {
        object(object(object(row.data).inputs).stream).sha256 = different;
      }
    },
  ],
  [
    "coherent shift of the seeded F2 outcome",
    (rows) => {
      for (const row of rows.filter(
        ({ workload }) =>
          workload === "b1-planned" ||
          workload === "b2-cohort" ||
          workload === "b2-stream",
      )) {
        const forecast = object(object(row.data).forecast);
        Object.assign(object(forecast.buckets), { T: 605_146, N: 158_182 });
      }
    },
  ],
  [
    "coherent replacement of the shared decision digest",
    (rows) => {
      for (const row of rows.filter(
        ({ workload }) =>
          workload === "b1-planned" ||
          workload === "b2-cohort" ||
          workload === "b2-stream",
      )) {
        object(object(row.data).forecast).decisionDigest = different;
      }
    },
  ],
  [
    "coherent shift of the assessment result",
    (rows) => {
      for (const row of rows.filter(
        ({ workload, count, status }) =>
          workload === "b3" && count === 10_000 && status === 0,
      )) {
        const assessment = object(object(row.data).assessment);
        Object.assign(object(assessment.retireNow), { O: 1285, N: 6473 });
        assessment.payloadDigest = different;
      }
    },
  ],
  [
    "missing physical disk evidence",
    (rows) => {
      delete run(rows, "physical-enospc").physicalDisk;
    },
  ],
  ...[
    { enospcCalls: 0 },
    { enospcCalls: 1.5 },
    { filesystem: "ext4" },
    { capacityBytes: 2_097_153 },
    { initialFreeBytes: 0 },
    { initialFreeBytes: 2_097_153 },
    { strace: "6.12" },
    { unexpected: true },
  ].map((fields): [string, (rows: Row[]) => void] => [
    `wrong physical disk evidence (${JSON.stringify(fields)})`,
    (rows) =>
      Object.assign(object(run(rows, "physical-enospc").physicalDisk), fields),
  ]),
];

test.each(mutations)("the candidate dossier rejects a %s", (_, mutate) => {
  const { rows } = fixture(false);
  mutate(rows);
  withDossier(rows, (path) => {
    expect(() =>
      checkReleaseBenchmark(path, revision, evaluatedAt, reviewedVersion),
    ).toThrow();
  });
});

test("the dossier must match the revision and finish before evaluation", () => {
  withDossier(fixture(false).rows, (path) => {
    expect(() =>
      checkReleaseBenchmark(path, "2".repeat(40), evaluatedAt, reviewedVersion),
    ).toThrow();
    expect(() =>
      checkReleaseBenchmark(
        path,
        revision,
        Date.parse(startedAt) + 1,
        reviewedVersion,
      ),
    ).toThrow();
    expect(() =>
      checkReleaseBenchmark(
        path,
        revision,
        evaluatedAt + RELEASE_MATRIX.maxAgeMs,
        reviewedVersion,
      ),
    ).toThrow();
  });
});

test("scheduled smoke records observed resources without a scale claim or private paths", () => {
  const { rows, reference } = fixture(true);
  withDossier(rows, (path, sha256) => {
    const evidence = checkScheduledBenchmark(path, revision, evaluatedAt);
    const { mountpoint, ...publicRunner } = reference;
    expect(evidence).toEqual({ sha256, runner: publicRunner });
    expect(isScheduledBenchmarkEvidence(evidence)).toBe(true);
    expect(
      isScheduledBenchmarkEvidence({
        sha256,
        runner: { ...publicRunner, mountpoint },
      }),
    ).toBe(false);
    expect(() =>
      checkReleaseBenchmark(path, revision, evaluatedAt, reviewedVersion),
    ).toThrow();
  });
});

test.each([
  { cpuAffinity: [0, 0, 2, 3] },
  { cpuMax: "300000 100000" },
  { memoryMax: String(4 * gib) },
  { swapMax: "max" },
  { filesystem: "tmpfs" },
  { mountpoint: "/tmp" },
  { separateVolume: false },
  { initialFreeBytes: 20 * gib - 1 },
  { interfaces: ["lo", "eth0"] },
  { machine: "aarch64" },
  { node: "v25.1.0" },
])("scheduled smoke rejects wrong resources: %j", (mutation) => {
  const { rows, reference } = fixture(true);
  Object.assign(reference, mutation);
  withDossier(rows, (path) => {
    expect(() =>
      checkScheduledBenchmark(path, revision, evaluatedAt),
    ).toThrow();
  });
});
