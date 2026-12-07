import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeDocument,
  decodeScenarioYaml,
  payloadDigest,
} from "@latchmap/adapters/contracts";
import {
  populationRecords,
  populationSnapshot,
} from "@latchmap/simulator/generate";
import { expect, test } from "vitest";
import { runCommand } from "../src/command.ts";
import type { SimulationFileReport } from "../src/public-result.ts";

const planned = "es256-retirement.yaml";
const emergency = "emergency.yaml";
const policy = "cutoff.json";
const anchor = "retirement-control-emergency-anchor.json";
const caps = "retirement-control-capabilities.json";
const population = "retirement-control-population.json";
const path = (file: string) => `examples/${file}`;
const run = (...args: string[]) =>
  runCommand(["simulate", ...args], new AbortController().signal);

function result(stdout: string) {
  return JSON.parse(stdout) as SimulationFileReport;
}

function scenarioResult(stdout: string) {
  const report = result(stdout);
  if (report.kind !== "simulation") throw new Error("Expected a forecast");
  return report;
}

function stage(root: string, assets: readonly string[]) {
  for (const file of assets) copyFileSync(path(file), join(root, file));
}

test("runs the supplied scenario files on matched identities and marks missing incident continuity", async () => {
  const ordinary = await run("--scenario", path(planned));
  const anchored = await run(
    "--scenario",
    path(emergency),
    "--history-anchor",
    path(anchor),
  );
  const unanchored = await run("--scenario", path(emergency));
  for (const response of [ordinary, anchored, unanchored])
    expect(response).toMatchObject({ exitCode: 0, stderr: "" });
  const first = scenarioResult(ordinary.stdout);
  const second = scenarioResult(anchored.stdout);
  expect(first.replicates[0]?.views.at(-1)?.buckets).toEqual({
    T: 39,
    O: 11,
    R: 0,
    N: 14,
    U: 0,
  });
  expect(second.replicates[0]?.views.at(-1)?.buckets).toEqual({
    T: 0,
    O: 29,
    R: 0,
    N: 35,
    U: 0,
  });
  expect(second).toMatchObject({
    accounts: first.accounts,
    populationDigest: first.populationDigest,
    seed: first.seed,
    endExclusive: first.endExclusive,
    policy: { continuity: "verified" },
    inputReceipt: { historyAnchor: "verified-operator-input" },
  });
  expect(scenarioResult(unanchored.stdout)).toMatchObject({
    policy: { continuity: "unverified" },
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
    },
  });
});

test("rejects a changed input and leaves a stale result untouched", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-scenario-"));
  const root = temp.path;
  stage(root, [planned, population, policy, caps]);
  writeFileSync(
    join(root, population),
    readFileSync(join(root, population), "utf8").replace(
      "device1",
      "other-device",
    ),
  );
  const stale = join(root, "prior.json");
  writeFileSync(stale, '{"kind":"simulation","schemaVersion":"1.0"}\n', {
    mode: 0o600,
  });
  const response = await run("--scenario", join(root, planned), "--out", stale);
  expect(response).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(response.stderr)).toMatchObject({
    code: "SIMULATION_ARTIFACT_MISMATCH",
    path: "/population/digest",
    disposition: { execution: "failed" },
  });
  expect(readFileSync(stale, "utf8")).toBe(
    '{"kind":"simulation","schemaVersion":"1.0"}\n',
  );
  expect(response.stderr).not.toContain("other-device");
});

test("does not follow a scoped artifact symlink", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-scenario-link-"));
  stage(temp.path, [planned, population, policy]);
  symlinkSync(
    new URL(`../../../examples/${caps}`, import.meta.url),
    join(temp.path, caps),
  );
  const response = await run("--scenario", join(temp.path, planned));
  expect(response).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(response.stderr)).toMatchObject({
    code: "invalid-path",
    path: "/capabilities",
  });
});

test("runs a JSON grid and reports matched seeds and distinct arm counts", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-scenario-grid-"));
  stage(temp.path, [planned, population, policy, caps]);
  const digest = payloadDigest(
    "scenario",
    decodeScenarioYaml(readFileSync(path(planned))),
  );
  const ref = { file: planned, digest };
  const gridFile = join(temp.path, "grid.json");
  writeFileSync(
    gridFile,
    JSON.stringify({
      kind: "scenario-grid",
      schemaVersion: "1.0",
      id: "small-pair",
      seeds: ["pml-control-1"],
      settings: [{ id: "paired", control: ref, variant: ref }],
      limits: {
        maxRuns: 2,
        maxAccountRuns: 128,
        maxExecutedEvents: 250_000_000,
        maxWallSeconds: 15,
      },
    }),
  );
  const response = await run("--scenario", gridFile);
  expect(response).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result(response.stdout)).toMatchObject({
    kind: "simulation-experiment",
    runs: { requested: 2, completed: 2, missing: 0 },
    settings: [
      {
        perSeed: [
          {
            seed: "pml-control-1",
            control: { buckets: { T: 39 } },
            paired: {
              status: "paired",
              buckets: { T: 0, O: 0, R: 0, N: 0, U: 0 },
            },
          },
        ],
      },
    ],
  });
  const bundled = join(temp.path, "bundle.json");
  expect(
    await run("--scenario", gridFile, "--bundle", "--out", bundled),
  ).toMatchObject({
    exitCode: 0,
    stderr: "",
  });
  const html = await runCommand(
    ["report", "--input", bundled, "--format", "html"],
    new AbortController().signal,
  );
  expect(html).toMatchObject({ exitCode: 0, stderr: "" });
  for (const role of ["Control", "Variant"]) {
    const content = html.stdout
      .split(`<h4>${role} assumptions</h4>`)[1]
      ?.split("</section>")[0];
    expect(content).toContain("<dt>Strategy</dt><dd>deadline-driven</dd>");
    expect(content).toContain("Activity, enrollment, and recovery assumptions");
  }
});

test("records an equivalent private expanded override without changing results", async () => {
  using temp = mkdtempDisposableSync(
    join(tmpdir(), "latchmap-scenario-expanded-"),
  );
  const synthetic = decodeDocument(readFileSync(path(population)));
  if (synthetic.kind !== "population")
    throw new Error("Missing population fixture");
  const digest = payloadDigest("population", synthetic);
  const rows = [...populationRecords(synthetic, digest)];
  const document = {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: populationSnapshot(synthetic),
    accounts: rows
      .filter((entry) => entry.table === "accounts")
      .map(({ row }) => row),
    credentials: rows
      .filter((entry) => entry.table === "credentials")
      .map(({ row }) => row),
    methods: [],
    sessions: [],
    evidence: rows
      .filter((entry) => entry.table === "evidence")
      .map(({ row }) => row),
  };
  const expanded = join(temp.path, "expanded.json");
  writeFileSync(expanded, JSON.stringify(document), { mode: 0o600 });
  const lines = join(temp.path, "expanded.ndjson");
  const normalized = await runCommand(
    ["normalize", "--input", expanded, "--out", lines],
    new AbortController().signal,
  );
  expect(normalized).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const [header, ...records] = readFileSync(lines, "utf8")
    .trimEnd()
    .split("\n");
  writeFileSync(lines, [header, ...records.reverse(), ""].join("\r\n"));
  const expected = scenarioResult(
    (await run("--scenario", path(planned))).stdout,
  );
  for (const inventory of [expanded, lines]) {
    const response = await run(
      "--scenario",
      path(planned),
      "--inventory",
      inventory,
    );
    expect(response).toMatchObject({ exitCode: 0, stderr: "" });
    const actual = scenarioResult(response.stdout);
    expect(actual.replicates).toEqual(expected.replicates);
    expect(actual.populationDigest).toBe(expected.populationDigest);
    expect(actual.inputReceipt).toMatchObject({
      population: "expanded-synthetic",
      overrides: [
        {
          role: "expanded-inventory",
          sha256: createHash("sha256")
            .update(readFileSync(inventory))
            .digest("hex"),
        },
      ],
    });
  }
});

test("rejects a late change to synthetic evidence without saving a report", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-scenario-late-"));
  const synthetic = decodeDocument(readFileSync(path(population)));
  if (synthetic.kind !== "population")
    throw new Error("Missing population fixture");
  const digest = payloadDigest("population", synthetic);
  const rows = [...populationRecords(synthetic, digest)];
  const evidence = rows.findLast((entry) => entry.table === "evidence");
  if (evidence === undefined) throw new Error("Missing synthetic evidence");
  evidence.row.rationale = "A different authored fact.";
  const inventory = join(temp.path, "expanded.ndjson");
  writeFileSync(
    inventory,
    [
      JSON.stringify({
        kind: "inventory",
        schemaVersion: "1.0",
        snapshot: populationSnapshot(synthetic),
      }),
      ...rows.map((entry) => JSON.stringify(entry)),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const output = join(temp.path, "report.json");
  const response = await run(
    "--scenario",
    path(planned),
    "--inventory",
    inventory,
    "--out",
    output,
  );
  expect(response).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(response.stderr)).toMatchObject({
    code: "EXPANDED_POPULATION_MISMATCH",
    path: "/inventory",
  });
  expect(existsSync(output)).toBe(false);
});
