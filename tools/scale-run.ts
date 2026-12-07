import assert from "node:assert/strict";
import { createHash, hash } from "node:crypto";
import { renameSync } from "node:fs";
import { lstat, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  canonicalInventoryLines,
  ContractError,
  decodeDocument,
  defaultLimits,
  payloadDigest,
} from "../packages/adapters/src/contracts/index.ts";
import { maxInventoryStreamBytes } from "../packages/adapters/src/contracts/budgets.ts";
import { canonicalJson } from "../packages/adapters/src/contracts/canonical.ts";
import { withIndexedLocalLineInventory } from "../packages/adapters/src/indexed-inventory.ts";
import {
  LocalFileFault,
  publishFile,
  readLocalFile,
  publishLines,
} from "../packages/adapters/src/local-files.ts";
import { createAssessmentAccumulator } from "../packages/auditor/src/assess.ts";
import { parseArguments } from "../packages/cli/src/arguments.ts";
import { assessmentReport } from "../packages/cli/src/assessment-presentation.ts";
import { renderHtmlReport } from "../packages/cli/src/report-html.ts";
import { beginResultCapture } from "../packages/cli/src/result-capture.ts";
import type { SimulationResult } from "../packages/simulator/src/public-result.ts";
import {
  simulateIndexedSynthetic,
  simulateMeasured,
  simulateSyntheticStream,
} from "../packages/simulator/src/simulate.ts";
import {
  checkScaleControl,
  fullScale,
  scaleCohortFixture,
  scaleControlFixture,
} from "./scale-control-fixture.ts";
import { mixedScaleFixture } from "./scale-mixed-fixture.ts";

const [workload, count, directory, source, override] = process.argv.slice(2);
const accounts = Number(count);
if (
  !directory ||
  !Number.isSafeInteger(accounts) ||
  accounts < 1 ||
  accounts > fullScale
)
  throw new TypeError(
    "Usage: scale-run.ts WORKLOAD COUNT PRIVATE_DIRECTORY [FIXTURE] [OVERRIDE]",
  );
const root = directory;
const local = await lstat(root);
assert(local.isDirectory() && (local.mode & 0o077) === 0);
const controller = new AbortController();
const { signal } = controller;
const interrupt = () => controller.abort();
process.once("SIGINT", interrupt);
const clock = performance.now();
const stages: Record<string, number> = {};
const elapsed = () => Math.round(performance.now() - clock);

function reportBytes(value: unknown) {
  return Buffer.from(`${canonicalJson(value)}\n`);
}

async function syncDirectory(path: string) {
  const fd = await open(path, "r");
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

async function publish(files: ReadonlyMap<string, Uint8Array>) {
  const pending = await mkdtemp(join(root, ".pending-"));
  const final = join(root, "published");
  try {
    for (const [name, bytes] of files)
      await publishFile(join(pending, name), bytes, signal);
    const outputs = Array.from(files, ([name, bytes]) => ({
      name,
      bytes: bytes.byteLength,
      sha256: hash("sha256", bytes),
    }));
    await syncDirectory(pending);
    signal.throwIfAborted();
    // The runner makes a new owner-only directory for each attempt.
    renameSync(pending, final);
    try {
      await syncDirectory(root);
    } catch (error) {
      // Withdraw only the directory just added by this attempt.
      renameSync(final, pending);
      throw error;
    }
    return outputs;
  } catch (error) {
    await rm(pending, { recursive: true, force: true });
    throw error;
  }
}

function decisionDigest(report: SimulationResult) {
  return payloadDigest(
    "result",
    report.replicates.map(({ views, counts, faults }) => ({
      views: views.map(
        ({ at, phase, buckets, direct, recovery, pendingProof, progress }) => ({
          at,
          phase,
          buckets,
          direct,
          recovery,
          pendingProof,
          progress,
        }),
      ),
      counts,
      faults,
    })),
  );
}

async function prepare() {
  const cohort = workload === "prepare-b2";
  const fixture = cohort
    ? scaleCohortFixture(accounts)
    : mixedScaleFixture(accounts);
  const records =
    "function" === typeof fixture.records ? fixture.records() : fixture.records;
  const lines = canonicalInventoryLines(
    {
      kind: "inventory",
      schemaVersion: "1.0",
      snapshot: fixture.snapshot,
    },
    records,
  );
  const digest = createHash("sha256");
  let size = 0;
  function* observedLines() {
    for (const line of lines) {
      size += Buffer.byteLength(line);
      digest.update(line);
      yield line;
    }
  }
  await publishLines(
    join(root, "inventory.ndjson"),
    observedLines(),
    { ...defaultLimits, maxStreamBytes: maxInventoryStreamBytes },
    signal,
  );
  const maxRows = Object.values(fixture.counts).reduce(
    (sum, value) => sum + value,
    0,
  );
  for (const [name, value] of [
    ["policy.json", fixture.input.policy.document],
    [
      "limits.json",
      {
        kind: "limits",
        schemaVersion: "1.0",
        maxRows,
        maxStreamBytes: size,
        maxImportMs: cohort ? 900_000 : 1_200_000,
      },
    ],
  ] as const)
    await publishFile(join(root, name), reportBytes(value), signal);
  await syncDirectory(root);
  return {
    accounts,
    bytes: size,
    sha256: digest.digest("hex"),
    rows: fixture.counts,
  };
}

async function run() {
  const artifacts = new Map<string, Uint8Array>();
  let measured;
  let input: { bytes: number; sha256: string; rows: object } | undefined;
  let assessment:
    { payloadDigest: string; current: object; retireNow: object } | undefined;
  if (workload === "b1-planned" || workload === "b1-emergency") {
    const strategy = workload === "b1-planned" ? "planned" : "emergency";
    measured = simulateMeasured(
      scaleControlFixture(accounts, strategy, 600),
      signal,
    );
    checkScaleControl(measured.result, accounts, strategy);
  } else if (workload === "b2-cohort" || workload === "b1-constructed") {
    const fixed = workload === "b1-constructed";
    const fixture = scaleCohortFixture(accounts, fixed);
    measured = await simulateSyntheticStream(
      fixture.input,
      async function* () {
        let seen = 0;
        for (const bundle of fixture.bundles()) {
          if ((++seen & 255) === 0) await setImmediate();
          yield bundle;
        }
        await setImmediate();
      },
      signal,
    );
    checkScaleControl(
      measured.result,
      accounts,
      fixed ? "constructed" : "planned",
    );
  } else if (workload === "b2-stream" || workload === "b3") {
    assert(source !== undefined);
    const mixed = workload === "b3";
    const fixture = mixed
      ? mixedScaleFixture(accounts)
      : scaleCohortFixture(accounts);
    const inventoryPath = join(source, "inventory.ndjson");
    const policyPath = join(source, "policy.json");
    const limitsPath = join(source, "limits.json");
    const policyBytes = await readLocalFile(
      policyPath,
      defaultLimits.maxInputBytes,
      signal,
      { ownerOnly: true },
    );
    const limitsBytes = await readLocalFile(
      limitsPath,
      defaultLimits.maxInputBytes,
      signal,
      { ownerOnly: true },
    );
    const policy = decodeDocument(policyBytes);
    const declared = decodeDocument(limitsBytes);
    assert(policy.kind === "policy" && declared.kind === "limits");
    assert.equal(
      payloadDigest("policy", policy),
      fixture.input.policy.policyDigest,
    );
    assert.equal(
      declared.maxRows,
      Object.values(fixture.counts).reduce((sum, value) => sum + value, 0),
    );
    const limits = {
      ...declared,
      ...(override === "rows" ? { maxRows: 64 } : {}),
      ...(override === "scratch" ? { maxScratchBytes: 256 * 1024 } : {}),
    };
    const options = parseArguments(
      [
        "assess",
        "--inventory",
        inventoryPath,
        "--policy",
        policyPath,
        "--limits",
        limitsPath,
        "--bundle",
        "--format",
        "json",
      ],
      false,
    );
    assert(options.kind === "assess");
    const capture = mixed ? beginResultCapture(options) : undefined;
    capture?.raw("policy", policyBytes);
    capture?.raw("limits", limitsBytes);
    const raw = createHash("sha256");
    let inputBytes = 0;
    const indexed = await withIndexedLocalLineInventory(
      inventoryPath,
      limits,
      signal,
      async (inventory) => {
        stages.importMs = elapsed();
        const result = await simulateIndexedSynthetic(
          fixture.input,
          inventory,
          signal,
          fixture,
        );
        stages.forecastEndMs = elapsed();
        if (capture !== undefined) {
          const accumulator = createAssessmentAccumulator({
            inventory: inventory.facts,
            policy: fixture.input.policy,
          });
          for await (const bundle of inventory.populationBundles()) {
            const evidence = new Map(
              bundle.evidence.map((row) => [row.id, row]),
            );
            const { coverage } = bundle.account;
            assert(coverage !== "inherit");
            accumulator.count({ ...bundle, coverage }, evidence);
          }
          const report = accumulator.finish();
          assert.equal(report.population.included, accounts);
          assert.equal(report.population.declared, accounts);
          assert.equal(report.population.excludedObserved, 0);
          assert.equal(report.population.omitted, 0);
          assert.equal(report.current.direct.yes, accounts);
          stages.assessmentEndMs = elapsed();
          capture.semantics("inventory", await inventory.digest());
          const envelope = capture.finish(
            assessmentReport(report, null),
            limits,
          );
          assessment = {
            payloadDigest: envelope.payloadDigest,
            current: report.current.buckets,
            retireNow: report.retireNow.buckets,
          };
          artifacts.set("assessment.json", reportBytes(envelope));
          artifacts.set(
            "assessment.html",
            Buffer.from(renderHtmlReport(envelope, undefined)),
          );
        }
        return result;
      },
      {
        onBytes(bytes) {
          inputBytes += bytes.byteLength;
          raw.update(bytes);
          capture?.raw("inventory", bytes);
        },
      },
    );
    measured = indexed.value;
    input = {
      bytes: inputBytes,
      sha256: raw.digest("hex"),
      rows: fixture.counts,
    };
    if (!mixed) checkScaleControl(measured.result, accounts, "planned");
  } else throw new TypeError("Unknown benchmark workload");
  const { result, events } = measured;
  const [run] = result.replicates;
  const final = run?.views.at(-1);
  assert.equal(result.accounts, accounts);
  assert(run !== undefined && final !== undefined);
  assert.equal(
    Object.values(final.buckets).reduce((sum, count) => sum + count, 0),
    accounts,
  );
  assert(override === undefined, "A forced budget must not complete");
  artifacts.set("forecast.json", reportBytes(result));
  const accessDigest = decisionDigest(result);
  const outputs = await publish(artifacts);
  return {
    accounts,
    events,
    inputs: {
      policy: result.policy.digest,
      scenario: result.scenarioDigest,
      population: result.populationDigest,
      stream: input,
    },
    forecast: {
      views: run.views.length,
      buckets: final.buckets,
      counts: run.counts,
      faults: run.faults,
      recoveryNeeds: run.recoveryWorkload?.totals.firstNeeds,
      decisionDigest: accessDigest,
    },
    assessment,
    outputs,
  };
}

try {
  const result =
    workload === "prepare-b2" || workload === "prepare-b3"
      ? await prepare()
      : await run();
  console.log(
    JSON.stringify({
      status: "complete",
      ...result,
      workerMs: elapsed(),
      stages,
    }),
  );
} catch (error) {
  const code = signal.aborted
    ? "interrupted"
    : error instanceof ContractError || error instanceof LocalFileFault
      ? error.code
      : error instanceof Error
        ? error.message
        : "benchmark-failed";
  console.error(
    JSON.stringify({ status: "failed", code, workerMs: elapsed(), stages }),
  );
  process.exitCode = signal.aborted ? 130 : 3;
} finally {
  process.off("SIGINT", interrupt);
}
