import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  resultPayloadDigest,
  validateResultEnvelope,
} from "../packages/adapters/src/contracts/index.ts";
import {
  parseStrictJson,
  parseStrictJsonText,
} from "../packages/adapters/src/contracts/json.ts";
import phase44 from "./release-benchmark-phase44.json" with { type: "json" };
import { RELEASE_MATRIX } from "./release-matrix.ts";

type Row = Record<string, unknown>;
const gib = 1024 ** 3;
const million = 1_000_000;
// The Phase 44 scenario digests bind the seed. Output file hashes may vary by release.
const reviewedCases = new Map(Object.entries(phase44));
const reviewedAssessmentVersion = "0.0.0";
const maxAssessmentProofBytes = 16 * 1024;
type BenchmarkProfile =
  | { readonly kind: "candidate"; readonly packageVersion: string }
  | { readonly kind: "smoke" };
const metrics = [
  "wallSeconds",
  "peakRssBytes",
  "scratchHighWaterBytes",
  "eventsPerSecond",
] as const;

type Trial = {
  data: Row;
  forecast: Row;
  inputs: Row;
  outputs: Row[];
  metrics: Record<(typeof metrics)[number], number>;
};

interface BenchmarkRunner {
  platform: string;
  kernel: string;
  machine: string;
  model: string;
  cpuAffinity: number[];
  cpuMax: string;
  cpuGovernor: (string | null)[];
  memoryMax: string;
  swapMax: string;
  filesystem: string;
  initialFreeBytes: number;
  separateVolume: true;
  node: string;
  sqlite: string;
  python: string;
  sampleSeconds: number;
  interfaces: string[];
}

export interface ScheduledBenchmarkEvidence {
  sha256: string;
  runner: BenchmarkRunner;
}

function record(value: unknown): Row {
  assert(value && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}

function number(
  value: unknown,
  lower: number,
  upper = Number.MAX_SAFE_INTEGER,
) {
  assert(typeof value === "number" && value >= lower && value <= upper);
  return value;
}

function integer(value: unknown, lower: number, upper?: number) {
  const result = number(value, lower, upper);
  assert(Number.isSafeInteger(result));
  return result;
}

function text(value: unknown, pattern: RegExp): string {
  assert(typeof value === "string" && pattern.exec(value)?.[0] === value);
  return value;
}

function digest(value: unknown): string {
  return text(value, /^[0-9a-f]{64}$/);
}

function time(value: unknown): number {
  assert(typeof value === "string");
  const timestamp = Date.parse(value);
  assert(
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value,
  );
  return timestamp;
}

function checkRunner(value: unknown): BenchmarkRunner {
  const reference = record(value);
  const platform = text(reference.platform, /^Linux$/);
  const machine = text(reference.machine, /^x86_64$/);
  const kernel = text(reference.kernel, /^\d+\.\d+\.\d+[\w.+-]{0,120}$/);
  const model = text(reference.model, /^[ -~]{1,160}$/);
  assert(model.trim());
  assert(
    Array.isArray(reference.cpuAffinity) && reference.cpuAffinity.length === 4,
  );
  const cpuAffinity = reference.cpuAffinity.map((cpu: unknown) =>
    integer(cpu, 0),
  );
  assert.equal(new Set(cpuAffinity).size, 4);
  const cpuMax = text(reference.cpuMax, /^(max|[1-9]\d{0,12}) [1-9]\d{0,8}$/);
  const [quota, period] = cpuMax.split(" ");
  assert(quota === "max" || Number(quota) >= 4 * Number(period));
  assert(
    Array.isArray(reference.cpuGovernor) && reference.cpuGovernor.length === 4,
  );
  const cpuGovernor = reference.cpuGovernor.map((value: unknown) =>
    value === null ? null : text(value, /^[\w-]{1,32}$/),
  );
  const memoryMax = String(8 * gib);
  const swapMax = "0";
  const node = `v${RELEASE_MATRIX.node}`;
  const sampleSeconds = 0.05;
  assert.partialDeepStrictEqual(reference, {
    memoryMax,
    swapMax,
    node,
    sampleSeconds,
    separateVolume: true,
  });
  const filesystem = text(reference.filesystem, /^(ext4|xfs|btrfs)$/);
  const initialFreeBytes = integer(reference.initialFreeBytes, 20 * gib);
  assert.deepEqual(reference.interfaces, ["lo"]);
  const sqlite = text(reference.sqlite, /^\d+\.\d+\.\d+$/);
  const python = text(reference.python, /^\d+\.\d+\.\d+$/);
  return {
    platform,
    kernel,
    machine,
    model,
    cpuAffinity,
    cpuMax,
    cpuGovernor,
    memoryMax,
    swapMax,
    filesystem,
    initialFreeBytes,
    separateVolume: true,
    node,
    sqlite,
    python,
    sampleSeconds,
    interfaces: ["lo"],
  };
}

export function isScheduledBenchmarkEvidence(
  value: unknown,
): value is ScheduledBenchmarkEvidence {
  try {
    const evidence = record(value);
    const runner = checkRunner(evidence.runner);
    assert.deepEqual({ ...record(evidence.runner) }, runner);
    assert.deepEqual(Object.keys(evidence).sort(), ["runner", "sha256"]);
    digest(evidence.sha256);
    return true;
  } catch (error) {
    if (error instanceof assert.AssertionError) return false;
    throw error;
  }
}

function trial(row: Row, mode: string, count: number, fixture?: Row): Trial {
  const data = record(row.data);
  assert.partialDeepStrictEqual(row, { status: 0, published: true });
  assert.partialDeepStrictEqual(data, { status: "complete", accounts: count });
  const events = integer(data.events, count);
  const eventsPerSecond = integer(row.eventsPerSecond, 1);
  const wallSeconds = number(row.wallSeconds, 0.001);
  // The runner calculates throughput before it rounds elapsed time to milliseconds.
  assert(eventsPerSecond >= events / (wallSeconds + 0.0005) - 0.5);
  assert(eventsPerSecond <= events / (wallSeconds - 0.0005) + 0.5);
  const forecast = record(data.forecast);
  digest(forecast.decisionDigest);
  integer(forecast.views, 1);
  record(forecast.counts);
  record(forecast.faults);
  const buckets = record(forecast.buckets);
  assert.equal(
    ["N", "O", "R", "T", "U"].reduce(
      (sum, name) => sum + integer(buckets[name], 0, count),
      0,
    ),
    count,
  );
  const inputs = record(data.inputs);
  for (const key of ["policy", "scenario", "population"]) digest(inputs[key]);
  if (fixture) {
    const stream = record(inputs.stream);
    for (const key of ["sha256", "rows", "bytes"])
      assert.deepEqual(stream[key], fixture[key]);
  } else {
    assert(!Object.hasOwn(inputs, "stream"));
  }
  const expected =
    mode === "b3"
      ? ["assessment.json", "assessment.html", "forecast.json"]
      : ["forecast.json"];
  const items: unknown = data.outputs;
  assert(Array.isArray(items) && items.length === expected.length);
  const outputs = items.map((value: unknown, index: number) => {
    const artifact = record(value);
    assert.equal(artifact.name, expected[index]);
    digest(artifact.sha256);
    integer(artifact.bytes, 1);
    return artifact;
  });
  if (mode === "b3") {
    const assessment = record(data.assessment);
    digest(assessment.payloadDigest);
    for (const key of ["current", "retireNow"]) {
      const bucket = record(assessment[key]);
      assert.equal(
        ["N", "O", "R", "T", "U"].reduce(
          (sum, name) => sum + integer(bucket[name], 0, count),
          0,
        ),
        count,
      );
    }
  } else {
    assert(!Object.hasOwn(data, "assessment"));
  }
  return {
    data,
    forecast,
    inputs,
    outputs,
    metrics: {
      wallSeconds,
      eventsPerSecond,
      peakRssBytes: integer(row.peakRssBytes, 1),
      scratchHighWaterBytes: integer(row.scratchHighWaterBytes, 0),
    },
  };
}

function sameTrial(actual: Trial, expected: Trial): void {
  assert.deepEqual(actual.inputs, expected.inputs);
  assert.deepEqual(actual.forecast, expected.forecast);
  assert.deepEqual(actual.data.assessment, expected.data.assessment);
  assert.equal(actual.data.events, expected.data.events);
  // assessment.json contains a run-specific receipt. Compare its payload above.
  const stable = (value: Trial) =>
    value.outputs.filter(({ name }) => name !== "assessment.json");
  assert.deepEqual(stable(actual), stable(expected));
}

function historicalAssessmentDigest(
  actual: Trial,
  count: number,
  outputDir: string,
  packageVersion: string,
): string {
  const output = actual.outputs[0];
  assert(output?.name === "assessment.json");
  const path = join(outputDir, `b3-${count}-0`, "published", output.name);
  const stats = lstatSync(path);
  assert(
    stats.isFile() &&
      stats.size > 0 &&
      stats.size <= maxAssessmentProofBytes &&
      stats.size === output.bytes,
  );
  const bytes = readFileSync(path);
  assert.equal(bytes.byteLength, stats.size);
  assert.equal(hash("sha256", bytes), output.sha256);
  const result = validateResultEnvelope(
    parseStrictJson(bytes, { maxBytes: maxAssessmentProofBytes, maxDepth: 24 }),
  );
  const { disposition, payload, payloadDigest } = result;
  assert.equal(payloadDigest, record(actual.data.assessment).payloadDigest);
  assert.equal(payload.provenance.version, packageVersion);
  return resultPayloadDigest(disposition, {
    ...payload,
    provenance: { ...payload.provenance, version: reviewedAssessmentVersion },
  });
}

function checkReviewedCase(
  actual: Trial,
  mode: string,
  count: number,
  outputDir: string,
  packageVersion: string,
): void {
  const expected = reviewedCases.get(`${mode}-${count}`);
  assert(expected);
  for (const [key, value] of Object.entries(expected)) {
    const observed = actual.data[key];
    const comparable =
      key === "assessment" && packageVersion !== reviewedAssessmentVersion
        ? {
            ...record(observed),
            payloadDigest: historicalAssessmentDigest(
              actual,
              count,
              outputDir,
              packageVersion,
            ),
          }
        : observed;
    assert(
      isDeepStrictEqual(comparable, value, { skipPrototype: true }),
      `${mode}-${count} ${key} differs from Phase 44`,
    );
  }
}

function summarize(
  row: Row,
  workload: string,
  count: number,
  timed: Trial[],
): void {
  assert.partialDeepStrictEqual(row, { summary: workload, count, timed: 3 });
  assert(!Object.hasOwn(row, "run") && !Object.hasOwn(row, "status"));
  const observed = record(row.metrics);
  assert.deepEqual(Object.keys(observed).sort(), [...metrics].sort());
  for (const field of metrics) {
    const values = timed
      .map((value) => value.metrics[field])
      .sort((a, b) => a - b);
    const metric = record(observed[field]);
    assert.deepEqual(Object.keys(metric).sort(), ["max", "median"]);
    assert.equal(metric.median, values[1]);
    assert.equal(metric.max, values[2]);
  }
}

function checkBenchmark(
  path: string,
  revision: string,
  evaluatedAt: number,
  profile: BenchmarkProfile,
): ScheduledBenchmarkEvidence {
  const smoke = profile.kind === "smoke";
  text(revision, /^[0-9a-f]{40}$/);
  const stats = lstatSync(path);
  assert(stats.isFile() && stats.size > 0 && stats.size <= 2 * 1024 ** 2);
  const bytes = readFileSync(path);
  assert.equal(bytes.byteLength, stats.size);
  const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  assert(content.endsWith("\n"));
  const lines = content.slice(0, -1).split("\n");
  assert.equal(lines.length, smoke ? 13 : 51);
  let cursor = 0;
  function next() {
    const line = lines[cursor++];
    assert(line);
    return record(parseStrictJsonText(line, { maxDepth: 24 }));
  }
  const header = next();
  assert(!Object.hasOwn(header, "run") && !Object.hasOwn(header, "summary"));
  assert.partialDeepStrictEqual(header, {
    revision,
    smoke,
    requiredReference: true,
    clock: "monotonic",
    processAccounting: "wait4",
  });
  const started = time(header.startedAt);
  const runner = checkRunner(header.reference);
  const mountpoint = text(
    record(header.reference).mountpoint,
    /^\/[^/\r\n][^\r\n]*$/,
  );
  assert.equal(posix.normalize(mountpoint), mountpoint);
  assert(mountpoint !== "/tmp" && !mountpoint.startsWith("/tmp/"));
  let seconds = 0;
  let directory: string | undefined;
  function execution(
    name: string,
    workload: string,
    count: number,
    limit: number,
    source?: string,
    override?: string,
  ) {
    const row = next();
    assert(!Object.hasOwn(row, "summary"));
    assert.partialDeepStrictEqual(row, {
      run: name,
      workload,
      count,
      exceededTime: false,
      childProcessesObserved: 0,
      scratchResidueBytes: 0,
    });
    const argv = row.argv;
    assert(Array.isArray(argv));
    const workerIndex = name === "interrupted" ? 4 : 2;
    const worker = text(argv[workerIndex], /^(?:.*\/)?tools\/scale-run\.ts$/);
    const destination = text(argv[workerIndex + 3], /^\/[^\r\n]+$/);
    assert(destination.endsWith(`/${name}`));
    directory ??= destination.slice(0, -name.length - 1);
    assert.equal(posix.normalize(directory), directory);
    assert(directory.startsWith(`${mountpoint}/`));
    assert.equal(destination, `${directory}/${name}`);
    const expected = ["node", "--max-old-space-size=1024"];
    if (name === "interrupted") {
      expected.push("--import", `${directory}/interrupt.mjs`);
    }
    expected.push(worker, workload, String(count), destination);
    if (source) expected.push(`${directory}/${source}`);
    if (override) expected.push(override);
    assert.deepEqual(argv, expected);
    if (name !== "physical-enospc") assert(!Object.hasOwn(row, "physicalDisk"));
    seconds += number(row.wallSeconds, 0.001, limit);
    integer(row.peakRssBytes, 1, 2 * gib);
    integer(row.scratchHighWaterBytes, 0, 8 * gib);
    number(row.userSeconds, 0);
    number(row.systemSeconds, 0);
    integer(row.throttledMicros, 0);
    integer(row.fileCacheStartBytes, 0);
    integer(row.sampledFileCachePeakBytes, 0);
    return row;
  }
  function prepare(kind: string, count: number) {
    const row = execution(
      `fixture-${kind}-${count}`,
      `prepare-${kind}`,
      count,
      1_200,
    );
    assert.partialDeepStrictEqual(row, { status: 0, published: false });
    const data = record(row.data);
    assert.partialDeepStrictEqual(data, {
      status: "complete",
      accounts: count,
    });
    digest(data.sha256);
    integer(data.bytes, 1);
    const rows = record(data.rows);
    assert.equal(rows.accounts, count);
    for (const key of ["credentials", "evidence", "methods", "sessions"])
      integer(rows[key], 0);
    return data;
  }
  function refusal(name: string, count: number, status: number, code: string) {
    const override =
      name === "forced-row-limit"
        ? "rows"
        : name === "forced-scratch-limit"
          ? "scratch"
          : undefined;
    const row = execution(
      name,
      "b3",
      count,
      15,
      `fixture-b3-${count}`,
      override,
    );
    assert.partialDeepStrictEqual(row, {
      status,
      published: false,
      data: { status: "failed", code },
    });
    return row;
  }
  const n = smoke ? 128 : million;
  const small = smoke ? n : 10_000;
  const b2 = prepare("b2", n);
  const b3 = (smoke ? [n] : [small, 100_000, n]).map(
    (size) => ["b3", size, 1_200, prepare("b3", size)] as const,
  );
  refusal("forced-row-limit", n, 3, "MAX_ROWS");
  refusal("forced-scratch-limit", n, 3, "INVENTORY_SCRATCH_LIMIT");
  const plans = [
    ["b1-planned", n, 600],
    ["b1-emergency", n, 600],
    ["b1-constructed", n, 600],
    ["b2-cohort", n, 900],
    ["b2-stream", n, 900, b2],
    ...b3,
  ] as const;
  const warmups = plans.map(([mode, count, limit, fixture]) => {
    const source = fixture
      ? `fixture-${mode === "b2-stream" ? "b2" : "b3"}-${count}`
      : undefined;
    const attempt = (index: number) =>
      trial(
        execution(`${mode}-${count}-${index}`, mode, count, limit, source),
        mode,
        count,
        fixture,
      );
    const warmup = attempt(0);
    if (profile.kind === "candidate") {
      checkReviewedCase(
        warmup,
        mode,
        count,
        dirname(path),
        profile.packageVersion,
      );
      const timed = [attempt(1), attempt(2), attempt(3)];
      for (const run of timed) sameTrial(run, warmup);
      summarize(next(), mode, count, timed);
    }
    return warmup;
  });
  const [planned, , , cohort, stream, firstB3] = warmups;
  assert(planned && cohort && stream && firstB3);
  assert.equal(cohort.forecast.decisionDigest, planned.forecast.decisionDigest);
  assert.equal(stream.forecast.decisionDigest, planned.forecast.decisionDigest);
  assert.deepEqual(cohort.outputs, stream.outputs);
  if (!smoke) {
    const physical = refusal(
      "physical-enospc",
      small,
      3,
      "INVENTORY_SCRATCH_LIMIT",
    );
    const disk = record(physical.physicalDisk);
    const capacityBytes = 2 * 1024 ** 2;
    assert.deepEqual(
      { ...disk },
      {
        filesystem: "tmpfs",
        capacityBytes,
        initialFreeBytes: integer(disk.initialFreeBytes, 1, capacityBytes),
        strace: "6.13",
        enospcCalls: integer(disk.enospcCalls, 1),
      },
    );
    refusal("interrupted", small, 130, "interrupted");
  }
  const fixture = b3[0];
  assert(fixture);
  sameTrial(
    trial(
      execution("restart", "b3", small, 1_200, `fixture-b3-${small}`),
      "b3",
      small,
      fixture[3],
    ),
    firstB3,
  );
  const footer = next();
  assert(!Object.hasOwn(footer, "run") && !Object.hasOwn(footer, "summary"));
  assert.partialDeepStrictEqual(footer, { status: "complete", smoke });
  integer(footer.cgroupMemoryPeakBytes, 1);
  const ended = time(footer.endedAt);
  assert(started < ended && ended <= evaluatedAt);
  assert(evaluatedAt - started <= RELEASE_MATRIX.maxAgeMs);
  assert(seconds <= (ended - started) / 1000 + lines.length * 0.001);
  assert.equal(cursor, lines.length);
  return { sha256: hash("sha256", bytes), runner };
}

export function checkReleaseBenchmark(
  path: string,
  revision: string,
  evaluatedAt: number,
  packageVersion: string,
): string {
  return checkBenchmark(path, revision, evaluatedAt, {
    kind: "candidate",
    packageVersion,
  }).sha256;
}

export function checkScheduledBenchmark(
  path: string,
  revision: string,
  evaluatedAt: number,
): ScheduledBenchmarkEvidence {
  return checkBenchmark(path, revision, evaluatedAt, { kind: "smoke" });
}
