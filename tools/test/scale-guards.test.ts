import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { simulateMeasured } from "../../packages/simulator/src/simulate.ts";
import {
  checkScaleControl,
  scaleControlFixture,
} from "../scale-control-fixture.ts";

const worker = fileURLToPath(new URL("../scale-run.ts", import.meta.url));
const syncFault = `
  import { existsSync } from 'node:fs';
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  import { join } from 'node:path';
  const root = process.argv[4];
  const open = fs.open;
  fs.open = async (...args) => {
    const file = await open(...args);
    if (args[0] === root && args[1] === 'r') {
      file.sync = async () => {
        if (!existsSync(join(root, 'published', 'forecast.json')))
          throw new Error('sync-before-rename');
        throw Object.assign(new Error('parent-sync-failed'), { code: 'EIO' });
      };
    }
    return file;
  };
  syncBuiltinESMExports();
`;

test("a failed parent sync withdraws the new report and permits a clean restart", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-scale-sync-"));
  const unrelated = join(dir.path, "keep.txt");
  writeFileSync(unrelated, "Keep this file.\n", { mode: 0o600 });
  const argv = [worker, "b1-emergency", "64", dir.path];
  const fault = `data:text/javascript,${encodeURIComponent(syncFault)}`;
  const failed = spawnSync(process.execPath, ["--import", fault, ...argv], {
    encoding: "utf8",
  });
  expect(failed).toMatchObject({ status: 3, stdout: "" });
  const diagnostic: unknown = JSON.parse(failed.stderr);
  expect(diagnostic).toMatchObject({
    status: "failed",
    code: "parent-sync-failed",
  });
  expect(readdirSync(dir.path)).toEqual(["keep.txt"]);

  const restarted = spawnSync(process.execPath, argv, { encoding: "utf8" });
  expect(restarted).toMatchObject({ status: 0, stderr: "" });
  const result: unknown = JSON.parse(restarted.stdout);
  expect(result).toMatchObject({ status: "complete", accounts: 64 });
  const report: unknown = JSON.parse(
    readFileSync(join(dir.path, "published", "forecast.json"), "utf8"),
  );
  expect(report).toHaveProperty("replicates[0].views[0].buckets", {
    T: 0,
    O: 29,
    R: 0,
    N: 35,
    U: 0,
  });
  expect(readFileSync(unrelated, "utf8")).toBe("Keep this file.\n");
});

test("a correct horizon cannot hide acceptance at the initial emergency boundary", () => {
  const { result } = simulateMeasured(scaleControlFixture(64, "emergency", 10));
  const [run] = result.replicates;
  assert(run);
  const [first, ...later] = run.views;
  assert(first);
  const delayed = {
    ...result,
    replicates: [
      {
        ...run,
        views: [
          {
            ...first,
            buckets: { T: 0, O: 64, R: 0, N: 0, U: 0 },
            direct: { yes: 64, no: 0, unknown: 0 },
          },
          ...later,
        ],
      },
    ],
  };
  expect(() => checkScaleControl(delayed, 64, "emergency")).toThrow(
    "Emergency result at 2027-01-01T00:00:00.000Z",
  );
});
