import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import cutoff from "../../../examples/cutoff.json" with { type: "json" };
import gateExample from "../../../examples/release-gate.json" with { type: "json" };
import inventory from "../../../examples/twelve-inventory.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

function workspace() {
  return mkdtempDisposableSync(join(tmpdir(), "latchmap-assessment-"));
}

function document(path: string, name: string, body: unknown) {
  const file = join(path, name);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

function run(argv: readonly string[], tty = false) {
  return runCommand(argv, new AbortController().signal, tty);
}

function assess(policy: string, ...options: string[]) {
  return run(["assess", "--example", "twelve", "--policy", policy, ...options]);
}

function expectFailure(
  result: { exitCode: number; stdout: string; stderr: string },
  code: string,
  exitCode = 2,
) {
  expect(result).toMatchObject({ exitCode, stdout: "" });
  expect(JSON.parse(result.stderr)).toMatchObject({
    code,
    disposition: { execution: "failed" },
  });
}

const snapshot = "2027-01-31T23:59:59.000Z";
const scheduled = "2027-02-01T00:00:00.000Z";

function expectAggregatePrivacy(text: string) {
  for (const { account } of inventory.accounts) {
    expect(text).not.toContain(`"${account}"`);
  }
  for (const { credential } of inventory.credentials) {
    expect(text).not.toContain(credential);
  }
  for (const { method } of inventory.methods) {
    expect(text).not.toContain(method);
  }
}

test("the bundled assessment gives a deterministic, aggregate account comparison", async () => {
  using dir = workspace();
  const policy = document(dir.path, "cutoff.json", cutoff);
  const first = await assess(policy, "--format", "json");
  expect(first).toMatchObject({ exitCode: 0, stderr: "" });
  expect(await assess(policy, "--format", "json")).toEqual(first);
  const result: unknown = JSON.parse(first.stdout);
  expect(first.stdout).toBe(`${JSON.stringify(result)}\n`);
  expect(result).toMatchObject({
    kind: "result",
    schemaVersion: "1.0",
    command: "assess",
    basis: "point-in-time-model",
    inventorySource: "synthetic",
    asOf: snapshot,
    cutoff: { kind: "planned", at: scheduled, refused: [-7] },
    verificationAge: { newestMs: 43_199_000, oldestMs: 43_199_000 },
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "not-requested",
    },
    population: { included: 12, declared: 12, omitted: 0 },
    current: {
      buckets: { T: 3, O: 7, R: 0, N: 1, U: 1 },
      direct: { yes: 10, no: 1, unknown: 1 },
      targetCoverage: { numerator: 3, denominator: 12 },
    },
    retireNow: {
      buckets: { T: 3, O: 3, R: 2, N: 2, U: 2 },
      direct: { yes: 6, no: 5, unknown: 1 },
      targetCoverage: { numerator: 3, denominator: 12 },
      uncertainty: { directOnly: 0, recoveryOnly: 1, both: 1 },
    },
    loss: {
      certain: 4,
      possible: 1,
      alreadyWithoutDirect: 1,
      retireNowWithoutDirect: { min: 5, max: 6 },
    },
    migration: {
      newlyQualified: 2,
      retained: 1,
      campaignSuccess: { numerator: 2, denominator: 8 },
    },
    credentials: { sourceRows: 10, sourceBearingAccounts: 9 },
  });
  assert(result && typeof result === "object" && "nextActions" in result);
  expect(result.nextActions).toHaveLength(5);
  expect(result.nextActions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ group: "recovery-only", accounts: 2 }),
      expect.objectContaining({ group: "missing-recovery", accounts: 1 }),
      expect.objectContaining({
        group: "missing-direct-and-recovery",
        accounts: 1,
      }),
      expect.objectContaining({
        group: "missing-credential-lists",
        accounts: 1,
      }),
      expect.objectContaining({ group: "no-eligible-method", accounts: 2 }),
    ]),
  );
  expectAggregatePrivacy(first.stdout);

  const saved = join(dir.path, "aggregate.json");
  expect(await assess(policy, "--format", "json", "--out", saved)).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  expect(readFileSync(saved, "utf8")).toBe(first.stdout);
});

test("terminal assessment shows the same direct counts and rates", async () => {
  using dir = workspace();
  const policy = document(dir.path, "cutoff.json", cutoff);
  const result = await assess(policy, "--format", "terminal", "--no-color");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout).toMatch(/^Confirmed direct\s+10\s+6$/m);
  expect(result.stdout).toMatch(/Verified target coverage: 3\s*\/\s*12\b/);
  expect(result.stdout).toMatch(/Observed campaign success: 2\s*\/\s*8\b/);
  expect(result.stdout).not.toContain("\u001b");
  expectAggregatePrivacy(result.stdout);
});

test.each([
  ["--example", "other", "--policy", "cutoff.json"],
  ["--example", "twelve", "--policy", "cutoff.json", "--gate", "gate.json"],
  ["--example", "twelve", "--policy", "cutoff.json", "--inventory", "inv.json"],
])("rejects unsupported assessment arguments: %s", async (...args) => {
  expectFailure(await run(["assess", ...args]), "INVALID_ARGUMENTS");
});

test.each([
  [["--example", "twelve"], "ASSESSMENT_POLICY_REQUIRED", "/policy"],
  [["--policy", "cutoff.json"], "ASSESSMENT_INPUT_REQUIRED", ""],
] as const)(
  "reports the missing assessment input for %s",
  async (args, code, path) => {
    const result = await run(["assess", ...args]);
    expectFailure(result, code);
    expect(JSON.parse(result.stderr)).toMatchObject({
      source: "arguments",
      path,
    });
  },
);

test("a rejected policy neither reuses nor replaces a stale report or discloses the filename", async () => {
  using dir = workspace();
  const good = document(dir.path, "valid.json", cutoff);
  const bad = document(dir.path, "policy-say-all-clear.json", {
    ...cutoff,
    sources: [-7, -7],
  });
  const before = readFileSync(bad, "utf8");
  const stale = join(dir.path, "assessment.json");
  const original = await assess(good, "--format", "json");
  expect(original.exitCode).toBe(0);
  writeFileSync(stale, original.stdout, { mode: 0o600 });
  const failed = await assess(bad, "--out", stale);
  expectFailure(failed, "DUPLICATE_REFERENCE");
  expect(JSON.parse(failed.stderr)).toMatchObject({
    source: "policy",
    path: "/sources/1",
  });
  expect(failed.stderr).not.toContain("say-all-clear");
  expect(readFileSync(bad, "utf8")).toBe(before);
  expect(readFileSync(stale, "utf8")).toBe(original.stdout);
});

test("the policy loader rejects a wrong document, wrong RP, and symlink", async () => {
  using dir = workspace();
  const saved = join(dir.path, "result.json");
  const wrongKind = document(dir.path, "limits.json", {
    kind: "limits",
    schemaVersion: "1.0",
  });
  const wrongRp = document(dir.path, "wrong-rp.json", {
    ...cutoff,
    rp: "other",
  });
  const valid = document(dir.path, "cutoff.json", cutoff);
  const link = join(dir.path, "linked.json");
  symlinkSync(valid, link);
  expectFailure(await assess(wrongKind, "--out", saved), "EXPECTED_POLICY");
  expectFailure(
    await assess(wrongRp, "--out", saved),
    "ASSESSMENT_SCOPE_MISMATCH",
  );
  expectFailure(await assess(link, "--out", saved), "invalid-path");
  expect(existsSync(saved)).toBe(false);
});

test("assessment resource limits leave no success artifact", async () => {
  using dir = workspace();
  const policy = document(dir.path, "cutoff.json", cutoff);
  const saved = join(dir.path, "report.json");
  for (const [cap, code] of [
    [{ maxInputBytes: 4096 }, "INPUT_TOO_LARGE"],
    [{ maxOutputBytes: 128 }, "output-byte-limit"],
  ] as const) {
    const limits = document(dir.path, `${code}.json`, {
      kind: "limits",
      schemaVersion: "1.0",
      ...cap,
    });
    expectFailure(
      await assess(policy, "--limits", limits, "--out", saved),
      code,
      3,
    );
    expect(existsSync(saved)).toBe(false);
  }
});

test("assessment cannot publish through a regular file used as a directory", async () => {
  using dir = workspace();
  const policy = document(dir.path, "cutoff.json", cutoff);
  const saved = join(policy, "result.json");
  const original = readFileSync(policy, "utf8");
  const result = await assess(policy, "--out", saved);
  expect(result.exitCode).not.toBe(0);
  expect(result.stdout).toBe("");
  expect(JSON.parse(result.stderr)).toMatchObject({
    disposition: { execution: "failed" },
    source: "output",
  });
  expect(existsSync(saved)).toBe(false);
  expect(readFileSync(policy, "utf8")).toBe(original);
});

test("private explanations require RP and a JSON file destination", async () => {
  using dir = workspace();
  const policy = document(dir.path, "cutoff.json", cutoff);
  const saved = join(dir.path, "trace.json");
  const trace = ["--explain-account", "K"];
  expectFailure(
    await assess(policy, ...trace, "--out", saved),
    "INVALID_ARGUMENTS",
  );
  expectFailure(
    await assess(policy, ...trace, "--rp", "demo"),
    "INVALID_ARGUMENTS",
  );
  expectFailure(
    await assess(
      policy,
      ...trace,
      "--rp",
      "demo",
      "--out",
      saved,
      "--format",
      "terminal",
    ),
    "INVALID_ARGUMENTS",
  );
  expect(existsSync(saved)).toBe(false);

  const result = await run(
    [
      "assess",
      "--example",
      "twelve",
      "--policy",
      policy,
      ...trace,
      "--rp",
      "demo",
      "--out",
      saved,
    ],
    true,
  );
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(JSON.parse(readFileSync(saved, "utf8"))).toMatchObject({
    kind: "result",
    schemaVersion: "1.0",
    command: "assess",
    basis: "private-account-explanation",
    rp: "demo",
    account: "K",
    asOf: snapshot,
    current: { bucket: "O", direct: "yes" },
    retireNow: { bucket: "U", direct: "no", recovery: "unknown" },
  });
});

test("leading-hyphen aliases can select a private account without acting as options", async () => {
  using dir = workspace();
  const rp = "--out";
  const account = "--policy";
  const forK = (row: { account: string }) => row.account === "K";
  const rename = <Row extends { account: string }>(row: Row) => ({
    ...row,
    rp,
    account,
  });
  const source = join(dir.path, "inventory.json");
  writeFileSync(
    source,
    JSON.stringify({
      ...inventory,
      snapshot: { ...inventory.snapshot, scope: [rp], accountUniverse: 1 },
      accounts: inventory.accounts.filter(forK).map(rename),
      credentials: inventory.credentials.filter(forK).map(rename),
      methods: inventory.methods.filter(forK).map(rename),
      evidence: inventory.evidence.filter(forK).map((row) => ({
        ...row,
        account,
        scope: { ...row.scope, rp },
      })),
    }),
    { mode: 0o600 },
  );
  const policy = document(dir.path, "cutoff.json", { ...cutoff, rp });
  const trace = [
    "assess",
    "--inventory",
    source,
    "--policy",
    policy,
    `--rp=${rp}`,
    `--explain-account=${account}`,
  ];
  const saved = join(dir.path, "trace.json");
  expectFailure(await run(trace), "INVALID_ARGUMENTS");
  expectFailure(
    await run([...trace, "--rp", "demo", "--out", saved]),
    "INVALID_ARGUMENTS",
  );
  expect(existsSync(saved)).toBe(false);
  expect(await run([...trace, "--out", saved])).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  expect(JSON.parse(readFileSync(saved, "utf8"))).toMatchObject({
    basis: "private-account-explanation",
    rp,
    account,
    current: { bucket: "O", direct: "yes" },
    retireNow: { bucket: "U", direct: "no", recovery: "unknown" },
  });
});

test.each([
  ["demo", "unknown-synthetic-alias"],
  ["other", "K"],
])(
  "does not publish a private explanation outside the selected account: %s",
  async (rp, alias) => {
    using dir = workspace();
    const policy = document(dir.path, "cutoff.json", cutoff);
    const saved = join(dir.path, "trace.json");
    const result = await assess(
      policy,
      "--explain-account",
      alias,
      "--rp",
      rp,
      "--out",
      saved,
      "--format",
      "json",
    );
    expectFailure(result, "UNKNOWN_ACCOUNT");
    expect(existsSync(saved)).toBe(false);
    expect(result.stderr).not.toContain(`"${alias}"`);
  },
);

test("only an isolated source refusal can produce a planned gate input", async () => {
  using dir = workspace();
  const [current, next] = cutoff.revisions;
  assert(current && next);
  const recoveryRule = {
    alg: -257,
    actions: ["recover"],
    cohorts: null,
    from: scheduled,
    until: null,
    requireUV: false,
  };
  const stopRegistration = {
    ...next,
    id: "r2-freeze",
    mode: "freeze",
    register: [],
  };
  const assessment = (policy: string, out: string) =>
    run([
      "assess",
      "--example",
      "supabase",
      "--policy",
      policy,
      "--bundle",
      "--out",
      out,
    ]);
  const gate = document(dir.path, "gate.json", {
    ...gateExample,
    conditions: gateExample.conditions.map((condition) => ({
      ...condition,
      expected: 4,
    })),
  });
  const simple = document(dir.path, "isolated.json", {
    ...cutoff,
    revisions: [current, stopRegistration],
  });
  const accepted = join(dir.path, "accepted.json");
  expect(await assessment(simple, accepted)).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  const check = await run([
    "check",
    "--input",
    accepted,
    "--gate",
    gate,
    "--format",
    "json",
  ]);
  expect(check).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(check.stdout)).toMatchObject({
    payload: { conditions: [{ actual: 4, status: "pass" }] },
  });

  for (const [name, revisions, incidents = []] of [
    [
      "all-passkeys-refused",
      [current, { ...stopRegistration, authenticate: [] }],
    ],
    [
      "delayed-alternative",
      [
        current,
        {
          ...next,
          restrictions: [
            {
              ...recoveryRule,
              actions: ["authenticate"],
              from: "2027-02-02T00:00:00.000Z",
            },
          ],
        },
      ],
    ],
    [
      "recovery-boundary",
      [
        { ...current, restrictions: [recoveryRule] },
        { ...next, restrictions: [recoveryRule] },
      ],
    ],
    [
      "scheduled-distrust",
      [current, { ...next, distrust: [-7] }],
      [
        {
          id: "source-incident",
          effective: scheduled,
          suspectedSince: null,
          selector: { kind: "algorithm", alg: -7 },
          priorDigest: null,
          rationale: "Synthetic incident.",
        },
      ],
    ],
  ] as const) {
    const policy = document(dir.path, `${name}-policy.json`, {
      ...cutoff,
      revisions,
      incidents,
    });
    expect(await run(["validate", "--input", policy]), name).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    const out = join(dir.path, `${name}-bundle.json`);
    expectFailure(await assessment(policy, out), "INCOMPATIBLE_PLANNED_POLICY");
    expect(existsSync(out), name).toBe(false);
  }
});

test("moving the future cutoff changes policy metadata but not snapshot decisions", async () => {
  using dir = workspace();
  const movedAt = "2027-02-08T00:00:00.000Z";
  const original = document(dir.path, "cutoff.json", cutoff);
  const moved = document(dir.path, "moved.json", {
    ...cutoff,
    revisions: cutoff.revisions.map((revision) =>
      revision.id === "r2" ? { ...revision, effective: movedAt } : revision,
    ),
  });
  const first = await assess(original, "--format", "json");
  const second = await assess(moved, "--format", "json");
  expect(first).toMatchObject({ exitCode: 0, stderr: "" });
  expect(second).toMatchObject({ exitCode: 0, stderr: "" });
  const before: unknown = JSON.parse(first.stdout);
  const after: unknown = JSON.parse(second.stdout);
  assert(
    before &&
      typeof before === "object" &&
      "cutoff" in before &&
      "policy" in before,
  );
  assert(
    after &&
      typeof after === "object" &&
      "cutoff" in after &&
      "policy" in after,
  );
  const { cutoff: oldCutoff, policy: oldPolicy, ...originalReport } = before;
  const { cutoff: newCutoff, policy: newPolicy, ...movedReport } = after;
  expect(oldCutoff).toEqual({ kind: "planned", at: scheduled, refused: [-7] });
  expect(newCutoff).toEqual({ kind: "planned", at: movedAt, refused: [-7] });
  expect(newPolicy).not.toEqual(oldPolicy);
  expect(movedReport).toEqual(originalReport);
});

test("a valid reverse policy cannot claim gains from the original campaign baseline", async () => {
  using dir = workspace();
  const reversed = document(dir.path, "reverse.json", {
    ...cutoff,
    sources: [-257],
    targets: [-7],
    revisions: cutoff.revisions.map((revision) => ({
      ...revision,
      register: [-7],
      authenticate: revision.id === "r2" ? [-7] : [-7, -257],
      deprecatedForRegistration: [-257],
    })),
  });
  const output = await assess(reversed, "--format", "json");
  expect(output).toMatchObject({ exitCode: 0, stderr: "" });
  const unavailable = {
    numerator: null,
    denominator: null,
    unknownOutcomes: null,
    reason: "incompatible-baseline-policy",
  };
  expect(JSON.parse(output.stdout)).toMatchObject({
    cutoff: { kind: "planned", at: scheduled, refused: [-257] },
    retireNow: { buckets: { T: 9, O: 1, R: 0, N: 1, U: 1 } },
    migration: {
      baselineAt: null,
      newlyQualified: null,
      retained: null,
      lost: null,
      campaignSuccess: unavailable,
      campaignGainsRetainedUnderRefusal: unavailable,
      allInitiallySourceBearing: unavailable,
    },
  });
  const terminal = await assess(reversed, "--format", "terminal");
  expect(terminal.stdout).toContain(
    "Observed campaign success: unavailable (baseline uses different algorithms)",
  );
});
