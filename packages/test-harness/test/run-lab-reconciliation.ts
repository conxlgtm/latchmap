import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrictJson } from "@latchmap/adapters/contracts";
import {
  alteredReplay,
  reconcileReplay,
  type ReplayOutcome,
} from "./lab-replay-contract.ts";
import { predictReplay } from "./lab-replay-model.ts";
import { publishReplayReports } from "./lab-replay-report.ts";

let stage = "arguments";

function collect(file: string, lane: string): unknown[] {
  stage = lane;
  const run = spawnSync(
    process.execPath,
    [fileURLToPath(new URL(file, import.meta.url)), "--replay"],
    {
      encoding: "utf8",
      timeout: 75_000,
      maxBuffer: 262_144,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PG17_BINDIR: process.env.PG17_BINDIR,
        LATCHMAP_CHROMIUM: process.env.LATCHMAP_CHROMIUM,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      },
    },
  );
  if (run.status !== 0 || run.stderr !== "") {
    const substep =
      /^Local (?:replacement UI|durable race) check failed at ([A-Za-z0-9 :_-]+)$/u.exec(
        run.stderr.trim(),
      )?.[1];
    if (substep !== undefined) stage = `${lane}: ${substep}`;
    else if (
      run.error !== undefined &&
      "code" in run.error &&
      run.error.code === "ETIMEDOUT"
    )
      stage = `${lane}: deadline`;
    throw new Error("Lab observations unavailable");
  }
  const observations: unknown[] = [];
  for (const line of run.stdout.split("\n")) {
    if (!line.startsWith('{"replay":')) continue;
    const record = parseStrictJson(Buffer.from(line));
    assert(
      typeof record === "object" &&
        record !== null &&
        "replay" in record &&
        Object.keys(record).length === 1,
    );
    observations.push(record.replay);
  }
  return observations;
}

function save(
  directory: string,
  name: string,
  results: readonly ReplayOutcome[],
  control: "live" | "altered",
) {
  writeFileSync(
    join(directory, name),
    `${JSON.stringify({ schema: 1, control, results })}\n`,
    { flag: "wx", mode: 0o600 },
  );
}

try {
  const args = process.argv.slice(2);
  assert(
    args.length === 0 || (args.length === 2 && args[0] === "--out" && args[1]),
  );
  stage = "collect lab observations";
  const observed = [
    ...collect("./run-lab-replacement-ui.ts", "Chromium virtual observations"),
    ...collect("./run-lab-fault-races.ts", "Signed software observations"),
  ];
  stage = "compare deterministic histories";
  const live = reconcileReplay(observed, predictReplay);
  const altered = alteredReplay(live);
  const differing = live.filter(({ differences }) => differences.length > 0);
  const control = altered.find(({ observed }) => observed.case === "pending");
  if (differing.length === 0)
    assert.deepEqual(control?.differences, ["pending"]);

  stage = "save and check synthetic assessment reports";
  using scratch =
    args[1] === undefined
      ? mkdtempDisposableSync(join(tmpdir(), "latchmap-replay-"))
      : undefined;
  const destination = args[1] === undefined ? scratch?.path : resolve(args[1]);
  assert(destination !== undefined);
  if (scratch === undefined) mkdirSync(destination, { mode: 0o700 });
  save(destination, "reconciliation.json", live, "live");
  save(destination, "reconciliation-altered.json", altered, "altered");
  publishReplayReports(destination, live, altered);
  console.log(
    JSON.stringify({
      cases: live.length,
      agreements: live.length - differing.length,
      differences: differing.map(({ observed, differences }) => ({
        case: observed.case,
        environment: observed.environment,
        differences,
      })),
      alteredControl: control?.differences,
      physicalEvidence: "untested",
      observedTestGate: "fail",
      reports:
        args[1] === undefined
          ? "verified in disposable scratch"
          : "saved in the requested directory",
    }),
  );
  process.exitCode = differing.length === 0 ? 0 : 1;
} catch {
  process.stderr.write(`Lab reconciliation failed at ${stage}\n`);
  process.exitCode = 1;
}
