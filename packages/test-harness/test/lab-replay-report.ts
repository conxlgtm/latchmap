import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeDocument } from "@latchmap/adapters/contracts";
import type { ReplayOutcome } from "./lab-replay-contract.ts";

const cliEntry = fileURLToPath(
  new URL("../../cli/src/main.ts", import.meta.url),
);
const examples = new URL("../../../examples/", import.meta.url);
const assets = [
  "provider-inventory.json",
  "provider-inventory-scenario.yaml",
  "cutoff.json",
  "retirement-control-capabilities.json",
  "audit-environment.json",
] as const;

function cli(expected: number, ...args: string[]) {
  const result = spawnSync(process.execPath, [cliEntry, ...args], {
    encoding: "utf8",
    timeout: 12_000,
    maxBuffer: 1_048_576,
    env: { PATH: process.env.PATH },
  });
  if (result.status !== expected) {
    const code = /"code":"([A-Za-z0-9_-]+)"/u.exec(result.stderr)?.[1];
    const field = /"path":"([A-Za-z0-9/~_-]+)"/u.exec(result.stderr)?.[1];
    throw new Error(
      `Reconciliation ${args[0]} exited ${result.status}: ${code ?? "no diagnostic"} ${field ?? ""}`,
    );
  }
  assert(result.stderr === "", "Unexpected reconciliation diagnostic");
  return result.stdout;
}

function privateJson(directory: string, file: string, value: unknown): string {
  const path = join(directory, file);
  writeFileSync(path, `${JSON.stringify(value)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return path;
}

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function combinedHtml(
  assessment: string,
  results: readonly ReplayOutcome[],
  control: "live" | "altered",
) {
  const end = "</main>";
  const position = assessment.indexOf(end);
  assert(position !== -1 && position === assessment.lastIndexOf(end));
  const rows = results.map(
    ({ observed, modeled, comparison, limitation, differences }) => {
      const fields = Object.keys(observed.facts).join(", ");
      const mismatch = differences.length !== 0;
      const finding = mismatch
        ? `Disagreement: ${differences.map((field) => `${field} (${String(observed.facts[field])} observed, ${String(modeled.facts[field])} modeled)`).join(", ")}`
        : "Compared fields agree";
      return `<tr data-match="${mismatch ? "no" : "yes"}" data-comparison="${comparison}"><th scope="row">${escape(observed.case)}</th><td>${escape(observed.lane)}<br>${escape(observed.environment)}<br>${escape(observed.at)}<br>Policy: <code>${escape(observed.policyDigest)}</code></td><td>${escape(modeled.at)}<br>Policy: <code>${escape(modeled.policyDigest)}</code><br>Scenario: <code>${escape(modeled.scenarioDigest)}</code></td><td>${escape(finding)}<br>${escape(fields)}${limitation === undefined ? "" : `<p>Outcome only. ${escape(limitation)}</p>`}</td></tr>`;
    },
  );
  const notice =
    control === "altered"
      ? "This control changes one observed pending count. Do not use this copy as evidence."
      : "These are synthetic lab observations compared with fixed simulations.";
  const replay = `<section id="lab-replay" data-control="${control}">
<h2>Lab reconciliation</h2><p>${notice}</p>
<p>This table uses different records and policies from the companion assessment. It supplies no verifier sample or physical-device evidence. Agreement is limited to the listed fields.</p>
<div class="table-scroll"><table><caption>Comparison by history and environment</caption>
<thead><tr><th scope="col">Case</th><th scope="col">Lab lane, environment, time and policy</th><th scope="col">Model time, policy and scenario</th><th scope="col">Comparison</th></tr></thead>
<tbody>${rows.join("")}</tbody></table></div></section>`;
  return assessment.slice(0, position) + replay + assessment.slice(position);
}

function readAssessment(path: string) {
  const doc = decodeDocument(readFileSync(path));
  if (
    doc.kind !== "result" ||
    doc.payload.report.basis !== "point-in-time-model"
  )
    throw new Error("Expected a saved point-in-time assessment");
  const { integration } = doc.payload.report;
  assert.equal(integration?.audit.status, "linked");
  assert.equal(integration?.forecasts[0]?.status, "linked");
  assert.equal(integration?.tests.observed, "untested");
  assert.deepEqual(integration?.tests.targets, [
    { id: "server-assertion-es256", state: "untested" },
  ]);
  const samples = integration?.tests.samples;
  const control = samples?.[0];
  assert(
    samples?.length === 1 &&
      control?.artifact === "unmatched-environment-control" &&
      control.target === "server-assertion-es256" &&
      control.status === "unmatched",
  );
  assert.deepEqual(control.reasons, ["scope"]);
  return doc.payloadDigest;
}

export function publishReplayReports(
  directory: string,
  observed: readonly ReplayOutcome[],
  altered: readonly ReplayOutcome[],
) {
  using work = mkdtempDisposableSync(join(tmpdir(), "latchmap-replay-input-"));
  for (const file of assets) {
    const path = join(work.path, file);
    copyFileSync(new URL(file, examples), path);
    chmodSync(path, 0o600);
  }
  const sample = decodeDocument(
    readFileSync(new URL("assessment-lab-sample.json", examples)),
  );
  assert(sample.kind === "lab-result");
  const foreign = privateJson(work.path, "foreign.json", {
    ...sample,
    id: "unmatched-environment-control",
    scope: { ...sample.scope, environment: "unmeasured-device" },
  });
  const result = join(directory, "assessment.json");
  cli(
    0,
    "assess",
    "--inventory",
    join(work.path, assets[0]),
    "--variant",
    join(work.path, assets[1]),
    "--policy",
    join(work.path, assets[2]),
    "--capabilities",
    join(work.path, assets[3]),
    "--environment",
    join(work.path, assets[4]),
    "--test-evidence",
    foreign,
    "--bundle",
    "--out",
    result,
  );
  const digest = readAssessment(result);
  const gate = privateJson(work.path, "gate.json", {
    kind: "gate",
    schemaVersion: "1.0",
    target: "saved-report",
    conditions: [
      {
        id: "observed-test-required",
        scope: "report",
        metric: "required-test",
        target: "server-assertion-es256",
        operator: "eq",
        expected: true,
        missing: "fail",
      },
    ],
  });
  const decision = join(directory, "assessment-check.json");
  cli(
    1,
    "check",
    "--input",
    result,
    "--gate",
    gate,
    "--format",
    "json",
    "--out",
    decision,
  );
  const checked = decodeDocument(readFileSync(decision));
  assert(
    checked.kind === "check-result" && checked.disposition.gate === "fail",
  );
  assert.equal(
    checked.payload.conditions[0]?.reason,
    "TEST_OBSERVATION_MISSING",
  );
  const html = cli(0, "report", "--input", result, "--format", "html");
  const assessment = { role: "separate-synthetic-example", digest };
  for (const [suffix, control, results] of [
    ["", "live", observed],
    ["-altered", "altered", altered],
  ] as const) {
    privateJson(directory, `reconciliation${suffix}.json`, {
      schema: 1,
      control,
      assessment,
      results,
    });
    writeFileSync(
      join(directory, `assessment${suffix}.html`),
      combinedHtml(html, results, control),
      { flag: "wx", mode: 0o600 },
    );
  }
}
