import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { parseStrictJsonText } from "../packages/adapters/src/contracts/json.ts";
import { RELEASE_MATRIX } from "./release-matrix.ts";

const gib = 1024 ** 3;
const million = 1_000_000;
const runs = [
  ["b1-planned", million, 600],
  ["b1-emergency", million, 600],
  ["b1-constructed", million, 600],
  ["b2-cohort", million, 900],
  ["b2-stream", million, 900],
  ["b3", 10_000, 1_200],
  ["b3", 100_000, 1_200],
  ["b3", million, 1_200],
] as const;
const refusals = [
  ["forced-row-limit", 3, "MAX_ROWS"],
  ["forced-scratch-limit", 3, "INVENTORY_SCRATCH_LIMIT"],
  ["physical-enospc", 3, "INVENTORY_SCRATCH_LIMIT"],
  ["interrupted", 130, "interrupted"],
] as const;

function within(value: unknown, lower: number, upper: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= lower &&
    value <= upper
  );
}

function time(value: unknown): number {
  assert(typeof value === "string");
  const timestamp = Date.parse(value);
  assert(
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value,
  );
  return timestamp;
}

function successful(
  row: object,
  workload: string,
  count: number,
  limit: number,
) {
  assert.partialDeepStrictEqual(row, {
    workload,
    count,
    status: 0,
    exceededTime: false,
    published: true,
    childProcessesObserved: 0,
    scratchResidueBytes: 0,
    data: { status: "complete" },
  });
  assert("wallSeconds" in row && within(row.wallSeconds, 0.001, limit));
  assert("peakRssBytes" in row && within(row.peakRssBytes, 1, 2 * gib));
  assert(
    "scratchHighWaterBytes" in row &&
      within(row.scratchHighWaterBytes, 0, 8 * gib),
  );
}

export function checkReleaseBenchmark(
  path: string,
  revision: string,
  evaluatedAt: number,
) {
  // This is a dossier from the approved reference runner, not proof of runner identity.
  const maxBytes = 2 * 1024 * 1024;
  const stats = lstatSync(path);
  assert(stats.isFile() && stats.size > 0 && stats.size <= maxBytes);
  const bytes = readFileSync(path);
  assert.equal(bytes.byteLength, stats.size);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  assert(text.endsWith("\n"));
  const lines = text.slice(0, -1).split("\n");
  assert(lines.length <= 64);
  const rows = lines.map((line) => {
    const row = parseStrictJsonText(line, { maxDepth: 24 });
    assert(row !== null && typeof row === "object" && !Array.isArray(row));
    return row;
  });
  const header = rows[0];
  const footer = rows.at(-1);
  assert(header && footer && "startedAt" in header && "endedAt" in footer);
  const started = time(header.startedAt);
  const ended = time(footer.endedAt);
  assert(
    started < ended &&
      ended <= evaluatedAt &&
      evaluatedAt - started <= RELEASE_MATRIX.maxAgeMs,
  );
  assert.partialDeepStrictEqual(header, {
    revision,
    smoke: false,
    reference: {
      machine: "x86_64",
      memoryMax: String(8 * gib),
      swapMax: "0",
      node: `v${RELEASE_MATRIX.node}`,
      interfaces: ["lo"],
    },
  });
  assert.partialDeepStrictEqual(footer, { status: "complete", smoke: false });
  assert(
    "reference" in header &&
      header.reference !== null &&
      typeof header.reference === "object",
  );
  const { reference } = header;
  assert(
    "cpuAffinity" in reference &&
      Array.isArray(reference.cpuAffinity) &&
      reference.cpuAffinity.length === 4,
  );
  assert(
    "filesystem" in reference &&
      ["btrfs", "ext4", "xfs"].some((value) => value === reference.filesystem),
  );
  assert(
    "initialFreeBytes" in reference &&
      within(reference.initialFreeBytes, 20 * gib, Number.MAX_SAFE_INTEGER),
  );
  const executions = new Map<string, object>();
  for (const row of rows.slice(1, -1)) {
    if (!("run" in row)) continue;
    assert(typeof row.run === "string" && !executions.has(row.run));
    executions.set(row.run, row);
  }
  for (const [workload, count, limit] of runs) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = executions.get(`${workload}-${count}-${attempt}`);
      assert(row);
      successful(row, workload, count, limit);
    }
  }
  for (const [run, status, code] of refusals) {
    assert.partialDeepStrictEqual(executions.get(run), {
      status,
      published: false,
      scratchResidueBytes: 0,
      data: { code },
    });
  }
  const restart = executions.get("restart");
  assert(restart);
  successful(restart, "b3", 10_000, 1_200);
  return hash("sha256", bytes);
}
