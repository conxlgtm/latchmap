import {
  copyFileSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeDocument, policyDigests } from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import environment from "../../../examples/audit-environment.json" with { type: "json" };
import policy from "../../../examples/cutoff.json" with { type: "json" };
import inventory from "../../../examples/provider-inventory.json" with { type: "json" };
import gateExample from "../../../examples/release-gate.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
const policyPath = "examples/cutoff.json";
const maxLoss = {
  id: "loss-limit",
  scope: "report",
  metric: "direct-loss-upper",
  operator: "lte",
  expected: 5,
  missing: "fail",
};
const exactRate = {
  ...maxLoss,
  id: "loss-rate",
  metric: "direct-loss-rate-upper",
  expected: { numerator: 5, denominator: 12 },
};
const newBlockers = {
  ...maxLoss,
  id: "new-high",
  scope: "comparison",
  metric: "new-blockers",
  minimumSeverity: "high",
  expected: 0,
};
const requiredSize = {
  ...maxLoss,
  id: "storage-evidence",
  metric: "required-rule",
  operator: "eq",
  rule: "SIZE",
  expected: true,
};
const sizeCondition =
  "capacity-persistence_signature_characters_base64url_signature-text";

function privateJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}

function gate(
  file: string,
  conditions: readonly unknown[],
  baselineDigest?: string,
) {
  return privateJson(file, { ...gateExample, conditions, baselineDigest });
}

function decode(text: string | Buffer) {
  return decodeDocument(Buffer.from(text));
}

async function bundle(file: string, ...args: string[]) {
  expect(await run(...args, "--bundle", "--out", file)).toEqual({
    exitCode: 0,
    stderr: "",
    stdout: "",
  });
  const doc = decode(readFileSync(file));
  if (doc.kind !== "result") throw new Error("Expected a saved result");
  return doc;
}

async function compare(before: string, after: string) {
  const answer = await run(
    "compare",
    "--before",
    before,
    "--after",
    after,
    "--format",
    "json",
  );
  expect(answer).toMatchObject({ exitCode: 0, stderr: "" });
  const doc = decode(answer.stdout);
  if (doc.kind !== "comparison") throw new Error("Expected a comparison");
  return doc;
}

async function check(code: 0 | 1, input: string, config: string) {
  const answer = await run(
    "check",
    "--input",
    input,
    "--gate",
    config,
    "--format",
    "json",
  );
  expect(answer).toMatchObject({ exitCode: code, stderr: "" });
  const doc = decode(answer.stdout);
  if (doc.kind !== "check-result")
    throw new Error("Expected a saved gate result");
  return doc;
}

test("an immediate refusal without a pre-refusal snapshot cannot pass a loss gate", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-check-start-"));
  const saved = join(temp.path, "emergency.json");
  await bundle(
    saved,
    "simulate",
    "--scenario",
    "examples/emergency.yaml",
    "--history-anchor",
    "examples/retirement-control-emergency-anchor.json",
  );
  const result = await check(
    1,
    saved,
    gate(join(temp.path, "gate.json"), [maxLoss, exactRate]),
  );
  expect(result.disposition).toMatchObject({
    execution: "complete",
    decision: "insufficient-evidence",
    gate: "fail",
  });
  expect(
    result.payload.conditions.map(({ actual, status, reason }) => ({
      actual,
      status,
      reason,
    })),
  ).toEqual([
    { actual: null, status: "unavailable", reason: "OBSERVATION_MISSING" },
    { actual: null, status: "unavailable", reason: "OBSERVATION_MISSING" },
  ]);

  const report = await run("report", "--input", saved, "--format", "terminal");
  expect(report).toMatchObject({ exitCode: 0, stderr: "" });
  expect(report.stdout).toContain(
    "Worst direct-loss upper bound is unavailable. There is no pre-refusal baseline.",
  );

  const planned = join(temp.path, "planned.json");
  await bundle(
    planned,
    "simulate",
    "--scenario",
    "examples/es256-retirement.yaml",
  );
  const plannedResult = await check(1, planned, join(temp.path, "gate.json"));
  expect(plannedResult.payload.conditions[0]).toMatchObject({
    actual: 14,
    status: "fail",
    reason: "THRESHOLD_NOT_MET",
  });
});

test("forecast loss gates use the horizon rather than the worst saved observation", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-check-horizon-"));
  const root = temp.path;
  const fixtures = "examples/strategies";
  for (const file of ["population.json", "capabilities.json"])
    copyFileSync(join(fixtures, file), join(root, file));
  const scenario = decode(readFileSync(join(fixtures, "deadline-driven.json")));
  const planned = decode(readFileSync(join(fixtures, "planned-policy.json")));
  if (scenario.kind !== "scenario" || planned.kind !== "policy")
    throw new Error("Expected the synthetic deadline control");
  const resume = "2027-01-03T00:00:30.000Z";
  const restricted = {
    ...planned,
    revisions: planned.revisions.map((revision) =>
      revision.id !== "r2"
        ? revision
        : {
            ...revision,
            restrictions: [
              {
                alg: -257,
                actions: ["authenticate" as const],
                cohorts: null,
                from: resume,
                until: null,
                requireUV: false,
              },
            ],
          },
    ),
  };
  const digest = policyDigests.policy(restricted);
  privateJson(join(root, scenario.policy.file), restricted);
  const scenarioFile = privateJson(join(root, "scenario.json"), {
    ...scenario,
    observe: [...scenario.observe, resume].sort(),
    policy: { ...scenario.policy, digest },
    limits: { ...scenario.limits, replicates: 2 },
  });
  const saved = join(root, "forecast.json");
  const forecast = await bundle(saved, "simulate", "--scenario", scenarioFile);
  if (forecast.payload.report.kind !== "simulation")
    throw new Error("Expected a saved forecast");
  const cutoff = "2027-01-03T00:00:00.000Z";
  for (const { views } of forecast.payload.report.replicates) {
    const boundary = views.filter(
      ({ at, phase }) => at === cutoff && phase !== "observation",
    );
    expect(boundary.map(({ phase, direct }) => [phase, direct.yes])).toEqual([
      ["before-boundary", 8],
      ["after-boundary", 1],
    ]);
    expect(views.at(-1)?.direct.yes).toBe(6);
  }

  const gateFile = gate(join(root, "gate.json"), [
    { ...maxLoss, expected: 2 },
    { ...exactRate, expected: { numerator: 2, denominator: 8 } },
  ]);
  const verdict = await check(0, saved, gateFile);
  expect(verdict.payload.conditions).toMatchObject([
    { actual: 2, status: "pass" },
    { actual: { numerator: 2, denominator: 8 }, status: "pass" },
  ]);

  const live = await run(
    "check",
    "--input",
    saved,
    "--gate",
    gateFile,
    "--format",
    "terminal",
  );
  expect(live).toMatchObject({ exitCode: 0, stderr: "" });
  expect(live.stdout).not.toContain("Gate passed with insufficient evidence");
  expect(live.stdout).toContain("(direct-loss-upper, at forecast end): pass");
  expect(live.stdout).toContain(
    "(direct-loss-rate-upper, at forecast end): pass",
  );

  const replay = privateJson(join(root, "check.json"), verdict);
  for (const format of ["terminal", "html"]) {
    const review = await run("report", "--input", replay, "--format", format);
    expect(review).toMatchObject({ exitCode: 0, stderr: "" });
    expect(review.stdout).toContain(
      "If the input was a forecast, direct-loss and unresolved-account checks apply at forecast end",
    );
    const report = await run("report", "--input", saved, "--format", format);
    expect(report).toMatchObject({ exitCode: 0, stderr: "" });
    expect(report.stdout).toMatch(
      /Worst direct-loss upper bound across saved observations and replicates: 7 of 8 accounts at 3 January 2027.*\(Immediately after policy change, replicate 0\)\./u,
    );
    expect(report.stdout).toContain("At forecast end: 2 of 8 accounts.");
  }
});

test("a passing loss limit still flags insufficient evidence on screen and on replay", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-partial-"));
  const saved = join(temp.path, "assessment.json");
  await bundle(saved, "assess", "--example", "twelve", "--policy", policyPath);
  const args = [
    "check",
    "--input",
    saved,
    "--gate",
    "examples/release-gate.json",
  ];
  const live = await run(...args, "--format", "terminal");
  const heading = "Gate passed with insufficient evidence";
  expect(live.exitCode).toBe(0);
  expect(live.stdout.split("\n")[0]).toBe(heading);

  const file = join(temp.path, "check.json");
  expect(await run(...args, "--format", "json", "--out", file)).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  expect(decode(readFileSync(file))).toMatchObject({
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "insufficient-evidence",
      gate: "pass",
    },
    payload: { conditions: [{ actual: 5, status: "pass" }] },
  });
  for (const format of ["terminal", "html"]) {
    const replay = await run("report", "--input", file, "--format", format);
    expect(replay.exitCode).toBe(0);
    expect(replay.stdout).toContain(
      format === "html" ? `<h1>${heading}</h1>` : heading,
    );
    expect(replay.stdout).toContain("A gate does not authorize a cutoff.");
  }
});

test("reports exact rates and keeps a valid failed check separate from bad input or execution failure", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-check-"));
  const saved = join(temp.path, "candidate.json");
  const baseline = await bundle(
    saved,
    "assess",
    "--example",
    "twelve",
    "--policy",
    policyPath,
  );
  expect(
    await check(0, saved, gate(join(temp.path, "equal.json"), [exactRate])),
  ).toMatchObject({
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "insufficient-evidence",
      gate: "pass",
    },
    payload: {
      inputDigest: baseline.payloadDigest,
      conditions: [
        { actual: { numerator: 5, denominator: 12 }, status: "pass" },
      ],
    },
  });
  const strict = gate(join(temp.path, "strict.json"), [
    { ...exactRate, expected: { numerator: 4166, denominator: 10000 } },
  ]);
  const out = join(temp.path, "verdict.json");
  expect(
    await run("check", "--input", saved, "--gate", strict, "--out", out),
  ).toEqual({ exitCode: 1, stderr: "", stdout: "" });
  expect(statSync(out).mode & 0o777).toBe(0o600);
  const bytes = readFileSync(out, "utf8");
  expect(decode(bytes)).toMatchObject({
    kind: "check-result",
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "blocked",
      gate: "fail",
    },
    payload: {
      conditions: [
        {
          actual: { numerator: 5, denominator: 12 },
          status: "fail",
          reason: "THRESHOLD_NOT_MET",
        },
      ],
    },
  });
  expect(await run("report", "--input", out, "--format", "json")).toEqual({
    exitCode: 0,
    stdout: bytes,
    stderr: "",
  });
  expect(await run("validate", "--input", out)).toMatchObject({
    exitCode: 0,
    stderr: "",
  });
  const html = await run("report", "--input", out, "--format", "html");
  expect(html).toMatchObject({ exitCode: 0, stderr: "" });
  expect(html.stdout).toContain("5/12");
  expect(html.stdout).toContain("4166/10000");
  expect(html.stdout).toContain("<h1>Gate result: Failed</h1>");
  expect(html.stdout).not.toMatch(/<(?:img|script|link|iframe)\b/u);
  expect(
    await run("report", "--input", out, "--format", "html", "--share"),
  ).toMatchObject({ exitCode: 2, stdout: "" });

  const invalid = gate(join(temp.path, "invalid.json"), [
    { ...exactRate, expected: { numerator: 0, denominator: 0 } },
  ]);
  const absent = join(temp.path, "never-published.json");
  const malformed = await run(
    "check",
    "--input",
    saved,
    "--gate",
    invalid,
    "--out",
    absent,
  );
  expect(malformed).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(malformed.stderr)).toMatchObject({
    source: "gate",
    path: "/conditions/0/expected/denominator",
  });
  const limits = privateJson(join(temp.path, "limits.json"), {
    kind: "limits",
    schemaVersion: "1.0",
    maxOutputBytes: 128,
  });
  expect(
    await run(
      "check",
      "--input",
      saved,
      "--gate",
      strict,
      "--limits",
      limits,
      "--out",
      absent,
    ),
  ).toMatchObject({ exitCode: 3, stdout: "" });
  expect(existsSync(absent)).toBe(false);
  expect(
    await run("check", "--input", saved, "--gate", strict, "--out", out),
  ).toMatchObject({ exitCode: 2, stdout: "" });
  expect(readFileSync(out, "utf8")).toBe(bytes);
  expect(
    await run("check", "--input", saved, "--gate", strict, "--out", saved),
  ).toMatchObject({ exitCode: 2, stdout: "" });
});

test("a zero roster is not a zero rate, and different populations do not have matched deltas", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-compare-"));
  const baseline = join(temp.path, "baseline.json");
  await bundle(
    baseline,
    "assess",
    "--example",
    "twelve",
    "--policy",
    policyPath,
  );
  const empty = privateJson(join(temp.path, "empty.json"), {
    ...inventory,
    snapshot: { ...inventory.snapshot, accountUniverse: 0 },
    accounts: [],
    credentials: [],
    evidence: [],
    methods: [],
    sessions: [],
  });
  const candidate = join(temp.path, "candidate.json");
  await bundle(
    candidate,
    "assess",
    "--inventory",
    empty,
    "--policy",
    policyPath,
  );
  const comparison = await compare(baseline, candidate);
  expect(comparison.payload).toMatchObject({
    before: { roster: { included: 12, declared: 12 } },
    after: {
      roster: { included: 0, declared: 0 },
      results: { directLossUpper: 0 },
    },
    comparability: { kind: "changed-population", accounts: false },
    deltas: null,
  });
  expect(comparison.payload.changedInputs).toEqual(
    expect.arrayContaining([expect.objectContaining({ role: "inventory" })]),
  );
  const diff = privateJson(join(temp.path, "comparison.json"), comparison);
  const checked = await check(
    1,
    diff,
    gate(join(temp.path, "gate.json"), [
      exactRate,
      { ...maxLoss, expected: 0 },
    ]),
  );
  expect(checked.payload.conditions).toMatchObject([
    { status: "unavailable", actual: null, reason: "ZERO_DENOMINATOR" },
    { status: "pass", actual: 0, reason: "SATISFIED" },
  ]);
  expect(checked.disposition.decision).toBe("insufficient-evidence");
});

test("same normalized roster exposes a change in snapshot policy, not personal transitions", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-policy-diff-"));
  const people = privateJson(join(temp.path, "population.json"), inventory);
  const revised = privateJson(join(temp.path, "age-policy.json"), {
    ...policy,
    profiles: policy.profiles.map((profile) => ({
      ...profile,
      requirements: {
        ...profile.requirements,
        authenticate: { ...profile.requirements.authenticate, maxAgeMs: 1000 },
      },
    })),
  });
  const a = join(temp.path, "previous.json");
  const b = join(temp.path, "candidate.json");
  await bundle(a, "assess", "--inventory", people, "--policy", policyPath);
  await bundle(b, "assess", "--inventory", people, "--policy", revised);
  const compared = await compare(a, b);
  expect(compared.payload).toMatchObject({
    comparability: { kind: "same-population", accounts: true },
    deltas: {
      currentDirect: { lower: -1, upper: -1 },
      directLossUpper: -1,
      credentialRows: 0,
      replicates: null,
    },
  });
  expect(compared.payload.changedInputs.map(({ role }) => role)).toContain(
    "policy",
  );
  expect(compared.payload.changedInputs.map(({ role }) => role)).not.toContain(
    "inventory",
  );
  const diff = privateJson(join(temp.path, "comparison.json"), compared);
  const html = await run("report", "--input", diff, "--format", "html");
  expect(html).toMatchObject({ exitCode: 0, stderr: "" });
  expect(html.stdout.indexOf("Changed semantic inputs")).toBeLessThan(
    html.stdout.indexOf("Reported outcomes"),
  );
  expect(html.stdout).not.toContain(people);
});

test("a smaller synthetic schema limit introduces a finding; missing observations are not a fix", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-diff-"));
  const env = (name: string, limit: number | null, withoutSample = false) =>
    privateJson(join(temp.path, name), {
      ...environment,
      facts: environment.facts
        .filter(({ id }) => !withoutSample || id !== "encoded-inert-signature")
        .map((fact) =>
          fact.id === "signature-text-limit" ? { ...fact, limit } : fact,
        ),
    });
  const good = join(temp.path, "wide.json");
  const narrow = join(temp.path, "narrow.json");
  const absent = join(temp.path, "sample-missing.json");
  await bundle(good, "audit", "--environment", env("wide-env.json", 4096));
  const trustedPin = (await compare(good, good)).payload.baselineDigest;
  await bundle(narrow, "audit", "--environment", env("narrow-env.json", 2048));
  await bundle(
    absent,
    "audit",
    "--environment",
    env("missing-env.json", null, true),
  );
  const introduced = await compare(good, narrow);
  const sizeChange = ({
    after,
  }: (typeof introduced.payload.findings)[number]) =>
    after?.condition === sizeCondition;
  expect(introduced.payload.findings.find(sizeChange)).toMatchObject({
    change: "introduced",
    before: { condition: sizeCondition, status: "pass" },
    after: { condition: sizeCondition, status: "confirmed-finding" },
  });
  const resolved = await compare(narrow, good);
  expect(resolved.payload.findings.find(sizeChange)).toMatchObject({
    change: "resolved",
    after: { condition: sizeCondition, status: "pass" },
  });
  const missing = await compare(narrow, absent);
  const size = missing.payload.findings.find(
    ({ before }) => before?.condition === sizeCondition,
  );
  expect(size?.change).toBe("newly-unevaluated");
  expect(missing.payload.comparability.findings).toBe(false);
  const diff = privateJson(join(temp.path, "comparison.json"), introduced);
  const pin = gate(
    join(temp.path, "wrong-pin.json"),
    [newBlockers, requiredSize],
    "f".repeat(64),
  );
  expect(await check(1, diff, pin)).toMatchObject({
    payload: {
      baselineReason: "BASELINE_MISMATCH",
      conditions: [
        { reason: "BASELINE_MISMATCH" },
        { requested: { id: "storage-evidence" } },
      ],
    },
  });
  const noPin = gate(join(temp.path, "no-pin.json"), [newBlockers]);
  const invalid = await run("check", "--input", diff, "--gate", noPin);
  expect(invalid).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    code: "BASELINE_REQUIRED",
    path: "/baselineDigest",
  });
  const correct = gate(
    join(temp.path, "right-pin.json"),
    [newBlockers],
    trustedPin,
  );
  expect((await check(1, diff, correct)).payload.conditions).toMatchObject([
    {
      status: "fail",
      reason: "INCOMPLETE_FINDING_COUNT",
      actual: null,
      lowerBound: 1,
    },
  ]);
  const missingDiff = privateJson(
    join(temp.path, "missing-comparison.json"),
    missing,
  );
  expect((await check(1, missingDiff, correct)).payload.baselineReason).toBe(
    "BASELINE_MISMATCH",
  );
  const forMissing = gate(
    join(temp.path, "missing-pin.json"),
    [newBlockers],
    (await compare(narrow, narrow)).payload.baselineDigest,
  );
  expect(
    (await check(1, missingDiff, forMissing)).payload.conditions,
  ).toMatchObject([
    { status: "unavailable", reason: "FINDINGS_NOT_COMPARABLE", actual: null },
  ]);
});

test("a selected local source change is visible even when the environment is unchanged", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-source-diff-"));
  const earlier = join(temp.path, "earlier.ts");
  const candidate = join(temp.path, "candidate.ts");
  writeFileSync(earlier, "export const fixture = 1;\n", { mode: 0o600 });
  writeFileSync(candidate, "export const fixture = 2;\n", { mode: 0o600 });
  const a = join(temp.path, "earlier.json");
  const b = join(temp.path, "candidate.json");
  const args = [
    "audit",
    "--environment",
    "examples/audit-environment.json",
    "--source",
  ];
  await bundle(a, ...args, `example-code=${earlier}`);
  await bundle(b, ...args, `example-code=${candidate}`);
  const { payload } = await compare(a, b);
  expect(payload.changedInputs.map(({ role }) => role)).toEqual([
    "source-example-code",
  ]);
  expect(payload.changedInputs[0]?.before).not.toBe(
    payload.changedInputs[0]?.after,
  );
});

test("expired waivers retain both scope and underlying audit status", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-waiver-diff-"));
  const before = join(temp.path, "active.json");
  const after = join(temp.path, "expired.json");
  const args = [
    "audit",
    "--environment",
    "examples/audit-environment.json",
    "--rules",
    "examples/audit-rules.json",
    "--reference-time",
  ];
  await bundle(before, ...args, "2027-01-31T23:59:59.999Z");
  await bundle(after, ...args, "2027-02-01T00:00:00Z");
  const doc = await compare(before, after);
  const conflict = "configuration_registration_separate-proof";
  expect(
    doc.payload.findings.find(
      ({ after, change }) =>
        change === "persistent" && after?.condition === conflict,
    ),
  ).toMatchObject({
    after: { status: "potential-finding" },
  });
  expect(
    doc.payload.findings.find(
      ({ afterWaiver }) => afterWaiver?.condition === conflict,
    ),
  ).toMatchObject({
    change: "expired-waiver",
    beforeWaiver: null,
    afterWaiver: {
      id: "example-waiver",
      rp: "demo",
      environment: "synthetic-a",
      owner: "example-reviewer",
      issue: "example-1",
      expiresAt: "2027-02-01T00:00:00.000Z",
    },
  });
});

test("only forecasts with a shared draw and observation grid get paired aggregate deltas", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-strategy-diff-"));
  const baseline = join(temp.path, "no-change.json");
  const opportunistic = join(temp.path, "opportunistic.json");
  const emergency = join(temp.path, "emergency.json");
  await bundle(
    baseline,
    "simulate",
    "--scenario",
    "examples/strategies/no-change.json",
  );
  await bundle(
    opportunistic,
    "simulate",
    "--scenario",
    "examples/strategies/opportunistic.json",
  );
  await bundle(emergency, "simulate", "--example", "emergency");
  const paired = await compare(baseline, opportunistic);
  expect(paired.payload).toMatchObject({
    comparability: { kind: "paired-strategies" },
    deltas: { replicates: [{ replicate: 0 }] },
  });
  expect((await compare(opportunistic, emergency)).payload.deltas).toBeNull();
});
