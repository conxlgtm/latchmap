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
import {
  decodeDocument,
  payloadDigest,
  type EnvironmentDocument,
  type LabResultDocument,
} from "@latchmap/adapters/contracts";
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
] as const;
const snapshot = "2027-01-31T23:59:59.000Z";
const expires = "2027-02-02T00:00:00.000Z";
const av = { state: "not-applicable" } as const;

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
}

function privateJson(directory: string, file: string, value: unknown): string {
  const path = join(directory, file);
  writeFileSync(path, `${JSON.stringify(value)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return path;
}

function environmentFor(rows: readonly ReplayOutcome[]): EnvironmentDocument {
  const components: EnvironmentDocument["components"] = [];
  const targets: NonNullable<EnvironmentDocument["compatibility"]> = [];
  for (const { observed } of rows) {
    const virtual = observed.lane === "observed_virtual";
    const component = `replay-${observed.case}`;
    const version = payloadDigest("environment", {
      environment: observed.environment,
      policy: observed.policyDigest,
    });
    components.push({
      id: component,
      kind: "relying-party",
      version,
      coverage: "partial",
      operations: ["authentication"],
    });
    targets.push({
      id: observed.case,
      component,
      request: {
        operation: "verify-assertion",
        alg: virtual ? -7 : -257,
        lane: virtual ? "virtual-browser" : "software-protocol",
        scope: {
          environment: "synthetic-a",
          os: "Linux",
          osBuild:
            /_linux_(x64|arm64)_([A-Za-z0-9._-]+)$/u.exec(
              observed.environment,
            )?.[2] ?? null,
          verifier: component,
          verifierBuild: version,
          browser: virtual ? "Chromium" : av,
          browserBuild: virtual
            ? (/^chromium-([0-9.]+)_/u.exec(observed.environment)?.[1] ?? null)
            : av,
          provider: virtual
            ? "Chrome-DevTools-Protocol"
            : "nid-webauthn-emulator",
          authenticator: virtual ? "CDP-CTAP2" : "NID-0.2.18",
          firmware: av,
          transport: virtual ? "internal" : "in-process",
          uv: "required",
          discoverability: "required",
          assertionMode: virtual ? "discoverable" : null,
          backupRequirement: "not-required",
        },
        key: virtual
          ? { type: "EC2", curve: "P-256" }
          : { type: "RSA", modulusBits: 2048, exponent: 65537 },
        peer: null,
        maxAgeMs: 604_800_000,
        required: "observed",
      },
    });
  }
  return {
    kind: "environment",
    schemaVersion: "1.0",
    id: "synthetic-a",
    rp: "demo",
    asOf: snapshot,
    components,
    facts: [],
    compatibility: targets,
    sources: [],
  };
}

function readAssessment(path: string) {
  const doc = decodeDocument(readFileSync(path));
  if (
    doc.kind !== "result" ||
    doc.payload.report.basis !== "point-in-time-model"
  )
    throw new Error("Expected a saved point-in-time replay assessment");
  const report = doc.payload.report;
  const integration = report.integration;
  if (integration?.audit.status !== "linked")
    throw new Error("Replay audit did not link");
  return { report, integration, audit: integration.audit };
}

function attach(
  scope: LabResultDocument["scope"],
  rows: readonly ReplayOutcome[],
  id: string,
): LabResultDocument {
  return {
    kind: "lab-result",
    schemaVersion: "1.0",
    id,
    basis: "synthetic-fixture",
    scope,
    tests: rows.map(({ observed, differences }) => ({
      target: observed.case,
      status: differences.length === 0 ? "passed" : "failed",
      at: observed.at,
      expiresAt: expires,
    })),
  };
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
  const environment = environmentFor(observed);
  const manifest = privateJson(work.path, "environment.json", environment);
  const args = [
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
    manifest,
    "--bundle",
    "--out",
  ];
  const baseline = join(work.path, "baseline.json");
  cli(0, ...args, baseline);
  const { report, audit } = readAssessment(baseline);
  const { inventory, policy } = audit.report.inputDigests;
  if (inventory === null || policy === null)
    throw new Error("Unbound replay inputs");
  const scope = {
    rp: report.scope.rp,
    environment: environment.id,
    asOf: report.asOf,
    inventoryDigest: inventory,
    policyDigest: policy,
    environmentDigest: audit.bindingDigest,
  };
  const ordinary = privateJson(
    directory,
    "lab-samples.json",
    attach(scope, observed, "replayed-lab-cases"),
  );
  const differs = privateJson(
    directory,
    "altered-samples.json",
    attach(scope, altered, "altered-pending-control"),
  );
  const foreign = privateJson(
    work.path,
    "foreign.json",
    attach(
      { ...scope, environment: "unmeasured-device" },
      observed.slice(0, 1),
      "unmatched-environment-control",
    ),
  );
  const gate = privateJson(work.path, "gate.json", {
    kind: "gate",
    schemaVersion: "1.0",
    target: "saved-report",
    conditions: [
      {
        id: "observed-test-required",
        scope: "report",
        metric: "required-test",
        target: "proved",
        operator: "eq",
        expected: true,
        missing: "fail",
      },
    ],
  });
  for (const [name, rows, samples] of [
    ["assessment", observed, ordinary],
    ["assessment-altered", altered, differs],
  ] as const) {
    const result = join(directory, `${name}.json`);
    cli(
      0,
      ...args,
      result,
      "--test-evidence",
      samples,
      "--test-evidence",
      foreign,
    );
    const { integration } = readAssessment(result);
    assert.equal(integration.tests.observed, "untested");
    assert.equal(integration.forecasts[0]?.status, "linked");
    const unmatched = integration.tests.samples.find(
      (row) => row.artifact === "unmatched-environment-control",
    );
    assert(
      unmatched?.status === "unmatched" && unmatched.reasons.includes("scope"),
    );
    for (const row of rows) {
      const target = integration.tests.targets.find(
        ({ id }) => id === row.observed.case,
      );
      assert.equal(
        target?.state,
        row.differences.length ? "sample-fail" : "sample-pass",
      );
    }
    const html = join(directory, `${name}.html`);
    cli(0, "report", "--input", result, "--format", "html", "--out", html);
    const letter = readFileSync(html, "utf8");
    assert(letter.includes('id="tests"'));
    assert(letter.includes("unmatched-environment-control"));
    if (rows.some(({ differences }) => differences.length > 0))
      assert(letter.includes("sample-fail"));
    const decision = join(directory, `${name}-check.json`);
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
  }
}
