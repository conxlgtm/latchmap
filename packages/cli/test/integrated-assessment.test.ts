import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import labSample from "../../../examples/assessment-lab-sample.json" with { type: "json" };
import environment from "../../../examples/audit-environment.json" with { type: "json" };
import cutoffPolicy from "../../../examples/cutoff.json" with { type: "json" };
import { runCommand } from "../src/command.ts";
import type { AssessmentReport } from "../src/public-result.ts";

const env = "examples/audit-environment.json";
const capacityCondition =
  "capacity-persistence_signature_characters_base64url_signature-text";
const artifacts = [
  "provider-inventory.json",
  "provider-inventory-scenario.yaml",
  "cutoff.json",
  "retirement-control-capabilities.json",
] as const;

function fixture() {
  const temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-assessment-"));
  for (const file of artifacts)
    writeFileSync(join(temp.path, file), readFileSync(join("examples", file)), {
      mode: 0o600,
    });
  return {
    path: temp.path,
    [Symbol.dispose]: () => temp.remove(),
    input: join(temp.path, "provider-inventory.json"),
    variant: join(temp.path, "provider-inventory-scenario.yaml"),
    policy: join(temp.path, "cutoff.json"),
    capabilities: join(temp.path, "retirement-control-capabilities.json"),
    document(name: string, body: unknown) {
      const path = join(temp.path, name);
      writeFileSync(path, JSON.stringify(body), { mode: 0o600 });
      return path;
    },
  };
}

const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);

async function assess(...args: string[]) {
  const result = await run("assess", ...args);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  return JSON.parse(result.stdout) as AssessmentReport;
}

function common(input: ReturnType<typeof fixture>, auditEnvironment = env) {
  return [
    "--inventory",
    input.input,
    "--policy",
    input.policy,
    "--environment",
    auditEnvironment,
    "--capabilities",
    input.capabilities,
  ];
}

function linked(report: AssessmentReport) {
  const integration = report.integration;
  if (integration?.audit.status !== "linked")
    throw new Error("Expected linked audit evidence");
  return { integration, audit: integration.audit.report };
}

test("one scoped assessment links the modeled forecast and sample to the normalized snapshot", async () => {
  using input = fixture();
  const extra = [
    "--variant",
    input.variant,
    "--test-evidence",
    "examples/assessment-lab-sample.json",
  ];
  const report = await assess(...common(input), ...extra);
  const { integration, audit } = linked(report);
  expect(report).toMatchObject({
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "not-requested",
    },
    population: { included: 1, declared: 1 },
    current: { direct: { yes: 1 } },
    retireNow: { direct: { yes: 0 } },
    loss: { certain: 1, possible: 0 },
  });
  expect(audit.inputDigests.inventory).toBe(labSample.scope.inventoryDigest);
  expect(audit.inputDigests.policy).toBe(labSample.scope.policyDigest);
  expect(integration.tests).toMatchObject({
    state: "synthetic-fixture",
    targets: [{ id: "server-assertion-es256", state: "sample-pass" }],
    samples: [{ status: "linked" }],
  });
  expect(integration.forecasts).toMatchObject([
    {
      status: "linked",
      report: {
        basis: "modeled",
        populationDigest: labSample.scope.inventoryDigest,
      },
    },
  ]);
  expect(integration.highestPriorityBlocker).toMatchObject({
    kind: "direct-access-loss",
    confirmed: 1,
    possibleAdditional: 0,
    includedAccounts: 1,
  });
  expect(JSON.stringify(report)).not.toContain(input.path);
  const output = join(input.path, "normalized.ndjson");
  expect(
    await run("normalize", "--input", input.input, "--out", output),
  ).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const indexed = await assess(
    "--inventory",
    output,
    ...common(input).slice(2),
    ...extra,
  );
  expect(indexed).toEqual(report);
});

test("foreign, stale, and contradictory samples do not clear the assessment", async () => {
  using input = fixture();
  const passed = labSample.tests[0];
  if (!passed) throw new Error("Expected synthetic test case");
  const failed = input.document("disagrees.json", {
    ...labSample,
    id: "synthetic-disagreement",
    tests: [{ ...passed, status: "failed" }],
  });
  const stale = input.document("stale.json", {
    ...labSample,
    id: "synthetic-expired",
    tests: [
      {
        ...passed,
        at: "2026-12-01T00:00:00.000Z",
        expiresAt: labSample.scope.asOf,
      },
    ],
  });
  const foreign = input.document("foreign.json", {
    ...labSample,
    id: "synthetic-foreign",
    scope: { ...labSample.scope, rp: "other" },
  });
  const report = await assess(
    ...common(input),
    "--test-evidence",
    foreign,
    "--test-evidence",
    failed,
    "--test-evidence",
    stale,
    "--test-evidence",
    "examples/assessment-lab-sample.json",
  );
  const { integration } = linked(report);
  expect(integration.tests.targets).toEqual([
    { id: "server-assertion-es256", state: "sample-conflict" },
  ]);
  expect(
    integration.tests.samples.map((sample) => [
      sample.artifact,
      sample.status,
      sample.status === "unmatched" ? sample.reasons : sample.outcome,
    ]),
  ).toEqual([
    ["example-lab-sample", "linked", "passed"],
    ["synthetic-disagreement", "linked", "failed"],
    ["synthetic-expired", "unmatched", ["test-expired", "test-too-old"]],
    ["synthetic-foreign", "unmatched", ["scope"]],
  ]);
  expect(integration.highestPriorityBlocker).toMatchObject({
    kind: "direct-access-loss",
    confirmed: 1,
  });
  expect(report.disposition.decision).toBe("unevaluated");
});

test("the linked audit assesses the proposed subset instead of all listed sources", async () => {
  using input = fixture();
  const policy = input.document("subset-policy.json", {
    ...cutoffPolicy,
    sources: [-8, -7],
    revisions: cutoffPolicy.revisions.map((revision) => ({
      ...revision,
      authenticate: revision.id === "r1" ? [-257, -8, -7] : [-257, -7],
      deprecatedForRegistration: [-8, -7],
    })),
  });
  const report = await assess(
    "--inventory",
    input.input,
    "--policy",
    policy,
    "--environment",
    env,
  );
  expect(report.cutoff.refused).toEqual([-8]);
  expect(report.loss.certain).toBe(0);
  const { audit, integration } = linked(report);
  expect(
    audit.outcomes.find(({ condition }) => condition === "source-refusal-loss")
      ?.status,
  ).toBe("pass");
  expect(integration.highestPriorityBlocker?.kind).not.toBe(
    "direct-access-loss",
  );
});

test("changing the selected configuration does not reuse the previous test scope", async () => {
  using input = fixture();
  const evidence = ["--test-evidence", "examples/assessment-lab-sample.json"];
  const before = linked(await assess(...common(input), ...evidence));
  const changed = input.document("expanded-capacity.json", {
    ...environment,
    facts: environment.facts.map((fact) =>
      fact.id === "signature-text-limit" ? { ...fact, limit: 4096 } : fact,
    ),
  });
  const after = linked(await assess(...common(input, changed), ...evidence));
  expect(
    before.audit.outcomes.find(
      ({ condition }) => condition === capacityCondition,
    )?.status,
  ).toBe("confirmed-finding");
  expect(
    after.audit.outcomes.find(
      ({ condition }) => condition === capacityCondition,
    )?.status,
  ).toBe("pass");
  expect(after.integration.tests).toMatchObject({
    state: "untested",
    targets: [{ state: "untested" }],
    samples: [{ status: "unmatched", reasons: ["environment-digest"] }],
  });
  expect(after.integration.highestPriorityBlocker).toEqual(
    before.integration.highestPriorityBlocker,
  );
});

test("a different RP or instant is labeled and does not open audit sources", async () => {
  using input = fixture();
  const otherEnvironment = input.document("foreign-environment.json", {
    ...environment,
    rp: "other",
    asOf: "2027-02-01T00:00:00.000Z",
  });
  const absent = join(input.path, "not-opened.ts");
  const report = await assess(
    ...common(input, otherEnvironment),
    "--source",
    `example-code=${absent}`,
  );
  expect(report.integration?.audit).toMatchObject({
    status: "unmatched",
    reasons: ["scope", "snapshot-time"],
  });
  expect(report.integration?.tests.state).toBe("untested");
  expect(report.loss.certain).toBe(1);
});

test.each(["rules", "capabilities"])(
  "a mismatched environment cannot hide malformed --%s",
  async (option) => {
    using input = fixture();
    const foreign = input.document("foreign-environment.json", {
      ...environment,
      rp: "other",
    });
    const invalid = join(input.path, "broken-evidence.json");
    writeFileSync(invalid, "{", { mode: 0o600 });
    const output = join(input.path, "not-an-assessment.json");
    const result = await run(
      "assess",
      "--inventory",
      input.input,
      "--policy",
      input.policy,
      "--environment",
      foreign,
      `--${option}`,
      invalid,
      "--out",
      output,
    );
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({ path: `/${option}` });
    expect(existsSync(output)).toBe(false);
  },
);

test("an unrun suite remains untested and malformed evidence cannot publish a report", async () => {
  using input = fixture();
  const path = input.document("unrun.json", {
    ...labSample,
    tests: [
      {
        target: "server-assertion-es256",
        status: "unrun",
        at: null,
        expiresAt: null,
      },
    ],
  });
  const report = await assess(...common(input), "--test-evidence", path);
  expect(report.integration?.tests).toMatchObject({
    state: "untested",
    targets: [{ state: "untested" }],
    samples: [{ status: "linked", outcome: "unrun" }],
  });
  const malformed = input.document("private-bad.json", {
    ...labSample,
    tests: [
      { target: "server-assertion-es256", status: "sensitive-fixture-value" },
    ],
  });
  const destination = join(input.path, "never-publish.json");
  const result = await run(
    "assess",
    ...common(input),
    "--test-evidence",
    malformed,
    "--out",
    destination,
  );
  expect(result).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(result.stderr)).toMatchObject({
    path: "/test-evidence/0/tests/0/status",
  });
  expect(result.stderr).not.toContain("sensitive-fixture-value");
  expect(existsSync(destination)).toBe(false);
});
