import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeDocument,
  resultPayloadDigest,
  type ResultEnvelope,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import { runCommand } from "../src/command.ts";

const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
const policy = "examples/cutoff.json";

function readBundle(text: Buffer | string): ResultEnvelope {
  const bundle = decodeDocument(Buffer.from(text), {
    maxResultBytes: 32 * 1024 * 1024,
  });
  if (bundle.kind !== "result")
    throw new Error("Expected the saved result contract");
  return bundle;
}

async function produce(policy: string) {
  const generated = await run(
    "assess",
    "--example",
    "twelve",
    "--policy",
    policy,
    "--bundle",
  );
  expect(generated).toMatchObject({ exitCode: 0, stderr: "" });
  return readBundle(generated.stdout);
}

test("the same assessment content has one digest even when raw inputs differ", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const bytes = Buffer.from(`${readFileSync(policy, "utf8")}\n`);
  const different = join(temp.path, "private-policy.json");
  writeFileSync(different, bytes, { mode: 0o600 });
  const first = await produce(policy);
  const revised = await produce(different);
  expect(revised.payload).toEqual(first.payload);
  expect(revised.payloadDigest).toEqual(first.payloadDigest);
  expect(revised.receipt.rawInputDigests).toEqual([
    {
      role: "policy",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ]);
  expect(revised.receipt.rawInputDigests).not.toEqual(
    first.receipt.rawInputDigests,
  );
  expect(revised.payload.report).toMatchObject({
    population: { included: 12 },
    current: { direct: { yes: 10 } },
    retireNow: { direct: { yes: 6 } },
    loss: { certain: 4 },
  });
  expect(revised.receipt.recipe.arguments).toContainEqual({
    kind: "input",
    flag: "--policy",
    placeholder: "policy",
  });
  expect(JSON.stringify(revised)).not.toContain(different);
});

test("a private saved result renders without opening its former inputs", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const file = join(temp.path, "report.json");
  expect(
    await run(
      "assess",
      "--example",
      "twelve",
      "--policy",
      policy,
      "--bundle",
      "--out",
      file,
    ),
  ).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const original = readFileSync(file);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const bundle = readBundle(original);
  const limits = join(temp.path, "reader-limits.json");
  writeFileSync(
    limits,
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxInputBytes: 128,
    }),
    { mode: 0o600 },
  );
  const verified = await run("validate", "--input", file, "--limits", limits);
  expect(verified).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(verified.stdout)).toMatchObject({
    inputKind: "result",
    summary: { basis: "saved-result", payloadDigest: bundle.payloadDigest },
  });
  const terminal = await run(
    "report",
    "--input",
    file,
    "--format",
    "terminal",
    "--detail",
    "--no-color",
  );
  expect(terminal).toMatchObject({ exitCode: 0, stderr: "" });
  expect(terminal.stdout).toMatch(/^4 accounts would lose direct sign-in\n/u);
  expect(terminal.stdout).toMatch(/Confirmed direct sign-in: 10 to 6 of 12\./u);
  expect(terminal.stdout).toContain("'<policy>'");
  expect(terminal.stdout).not.toContain("\x1b");
  expect(readBundle((await run("report", "--input", file)).stdout)).toEqual(
    bundle,
  );
  expect((await run("report", "--input", file, "--out", file)).exitCode).toBe(
    2,
  );
  expect(readFileSync(file)).toEqual(original);
  chmodSync(file, 0o644);
  for (const command of ["report", "validate"])
    expect(await run(command, "--input", file)).toMatchObject({
      exitCode: 2,
      stdout: "",
    });
});

test("a false count with a recomputed digest and a stale digest both fail safely", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const bundle = await produce(policy);
  const report = bundle.payload.report;
  if (report.basis !== "point-in-time-model")
    throw new Error("Expected assessment evidence");
  const forged = {
    ...bundle.payload,
    report: { ...report, loss: { ...report.loss, certain: 12 } },
  };
  const changed = join(temp.path, "changed.json");
  const deceptive = join(temp.path, "deceptive.json");
  const reportOut = join(temp.path, "must-not-publish.json");
  writeFileSync(
    changed,
    JSON.stringify({ ...bundle, payloadDigest: "0".repeat(64) }),
    { mode: 0o600 },
  );
  writeFileSync(
    deceptive,
    JSON.stringify({
      ...bundle,
      payload: forged,
      payloadDigest: resultPayloadDigest(bundle.disposition, forged),
    }),
    { mode: 0o600 },
  );
  for (const [name, code] of [
    [changed, "RESULT_DIGEST_MISMATCH"],
    [deceptive, "INCONSISTENT_RESULT"],
  ]) {
    if (name === undefined || code === undefined)
      throw new Error("Missing invalid report fixture");
    const result = await run("report", "--input", name, "--out", reportOut);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({ code });
    expect(result.stderr).not.toContain(temp.path);
    expect(existsSync(reportOut)).toBe(false);
  }
});

test("rehashing a complete-evidence claim cannot hide unknown account paths", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const generated = await run(
    "assess",
    "--example",
    "supabase",
    "--policy",
    policy,
    "--bundle",
  );
  const bundle = readBundle(generated.stdout);
  expect(bundle.disposition.evidence).toBe("partial");
  const disposition = { ...bundle.disposition, evidence: "complete" };
  const file = join(temp.path, "false-certainty.json");
  writeFileSync(
    file,
    JSON.stringify({
      ...bundle,
      disposition,
      payloadDigest: resultPayloadDigest(disposition, bundle.payload),
    }),
    { mode: 0o600 },
  );
  const result = await run("validate", "--input", file);
  expect(result).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(result.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
    path: "/disposition/evidence",
  });
});

test("a saved illustrative run does not gain evidence from being bundled", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const file = join(temp.path, "modeled.json");
  const output = await run(
    "simulate",
    "--example",
    "deadline",
    "--bundle",
    "--out",
    file,
  );
  expect(output).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const bundle = readBundle(readFileSync(file));
  expect(bundle.disposition).toMatchObject({
    execution: "complete",
    evidence: "not-applicable",
  });
  const verified = await run("validate", "--input", file);
  expect(verified).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(verified.stdout)).toMatchObject({
    summary: { savedEvidence: "not-applicable" },
  });
  const terminal = await run("report", "--input", file, "--format", "terminal");
  expect(terminal.stdout).toContain("modeled accounts per replicate");
  expect(terminal.stdout).toContain("No organizational roster was supplied.");
  expect(terminal.stdout).not.toContain("declared roster:");
  const recipe = bundle.receipt.recipe;
  writeFileSync(
    file,
    JSON.stringify({
      ...bundle,
      receipt: {
        ...bundle.receipt,
        recipe: {
          ...recipe,
          arguments: recipe.arguments.map((arg) =>
            arg.flag === "--example" ? { ...arg, value: "emergency" } : arg,
          ),
        },
      },
    }),
    { mode: 0o600 },
  );
  const mismatch = await run(
    "report",
    "--input",
    file,
    "--format",
    "terminal",
    "--detail",
  );
  expect(mismatch).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(mismatch.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
  });
  writeFileSync(
    file,
    JSON.stringify({
      ...bundle,
      receipt: {
        ...bundle.receipt,
        rawInputDigests: [
          ...bundle.receipt.rawInputDigests,
          { role: "policy", sha256: "0".repeat(64) },
        ],
      },
    }),
    { mode: 0o600 },
  );
  const phantomFile = await run("validate", "--input", file);
  expect(phantomFile).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(phantomFile.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
    path: "/receipt/rawInputDigests/0",
  });
});

test("rehashed audit provenance must agree with absent and linked artifacts", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const environment = ["--environment", "examples/audit-environment.json"];
  const inventory = join(temp.path, "inventory.json");
  writeFileSync(inventory, readFileSync("examples/provider-inventory.json"), {
    mode: 0o600,
  });
  const standalone = readBundle(
    (await run("audit", ...environment, "--bundle")).stdout,
  );
  const integrated = readBundle(
    (
      await run(
        "assess",
        "--inventory",
        inventory,
        "--policy",
        policy,
        ...environment,
        "--bundle",
      )
    ).stdout,
  );
  for (const [index, { bundle, role }] of [
    { bundle: standalone, role: "audit-inventory" },
    { bundle: integrated, role: "audit-inventory" },
    { bundle: integrated, role: "audit-policy" },
  ].entries()) {
    const { provenance } = bundle.payload;
    const payload = {
      ...bundle.payload,
      provenance: {
        ...provenance,
        semanticInputs: [
          ...provenance.semanticInputs.filter((input) => input.role !== role),
          { role, sha256: "0".repeat(64) },
        ],
      },
    };
    const file = join(temp.path, `contradiction-${index}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        ...bundle,
        payload,
        payloadDigest: resultPayloadDigest(bundle.disposition, payload),
      }),
      { mode: 0o600 },
    );
    const result = await run("report", "--input", file);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "INCONSISTENT_RESULT",
      path: "/payload/provenance/semanticInputs",
    });
  }
});

test("a linked audit reproduction recipe must select the rules and capabilities it evaluated", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const inventory = join(temp.path, "inventory.json");
  writeFileSync(inventory, readFileSync("examples/provider-inventory.json"), {
    mode: 0o600,
  });
  const replay = [
    "assess",
    "--inventory",
    inventory,
    "--policy",
    policy,
    "--environment",
    "examples/audit-environment.json",
    "--reference-time",
    "2027-01-31T23:59:59Z",
    "--bundle",
  ];
  const evidence = [
    "--rules",
    "examples/audit-rules.json",
    "--capabilities",
    "examples/retirement-control-capabilities.json",
  ];
  const full = readBundle((await run(...replay, ...evidence)).stdout);
  const minimal = readBundle((await run(...replay)).stdout);
  const report = full.payload.report;
  const audit =
    report.basis === "point-in-time-model"
      ? report.integration?.audit
      : undefined;
  if (audit?.status !== "linked") throw new Error("Expected a linked audit");
  expect(audit.report.inputDigests.rules).not.toBeNull();
  expect(audit.report.inputDigests.capabilities).not.toBeNull();
  const path = join(temp.path, "wrong-replay.json");
  for (const flag of ["--rules", "--capabilities"] as const) {
    const args = full.receipt.recipe.arguments;
    const added = args.find((arg) => arg.flag === flag);
    if (!added)
      throw new Error("Expected original recipe to select its audit input");
    for (const [bundle, from] of [
      [full, args.filter((arg) => arg.flag !== flag)],
      [minimal, [...minimal.receipt.recipe.arguments, added]],
    ] as const) {
      writeFileSync(
        path,
        JSON.stringify({
          ...bundle,
          receipt: {
            ...bundle.receipt,
            recipe: { ...bundle.receipt.recipe, arguments: from },
          },
        }),
        { mode: 0o600 },
      );
      const shown = await run(
        "report",
        "--input",
        path,
        "--format",
        "terminal",
        "--detail",
      );
      expect(shown).toMatchObject({ exitCode: 2, stdout: "" });
      expect(JSON.parse(shown.stderr)).toMatchObject({
        code: "INCONSISTENT_RESULT",
        path: "/receipt/recipe/arguments",
      });
    }
  }
});

test("provider totals remain partial and cannot manufacture an account denominator", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const input = join(temp.path, "provider.json");
  writeFileSync(input, readFileSync("examples/provider-totals.json"), {
    mode: 0o600,
  });
  const file = join(temp.path, "provider-report.json");
  const output = await run(
    "assess",
    "--provider-totals",
    input,
    "--policy",
    policy,
    "--bundle",
    "--out",
    file,
  );
  expect(output).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const bundle = readBundle(readFileSync(file));
  expect(bundle).toMatchObject({
    disposition: { evidence: "partial" },
    payload: { report: { credentials: { rows: 18 }, accountMetrics: null } },
  });
  const terminal = await run("report", "--input", file, "--format", "terminal");
  expect(terminal.stdout).toContain(
    "Direct and recovery outcomes are unavailable.",
  );
  expect(terminal.stdout).toContain("18 recorded credential rows");
});

test("a saved reproduction recipe cannot name a different RP or time", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const inventory = join(temp.path, "inventory.json");
  writeFileSync(inventory, readFileSync("examples/provider-inventory.json"), {
    mode: 0o600,
  });
  const produced = await run(
    "assess",
    "--inventory",
    inventory,
    "--policy",
    policy,
    "--rp",
    "demo",
    "--reference-time",
    "2027-02-01T00:00:00Z",
    "--bundle",
  );
  const bundle = readBundle(produced.stdout);
  const file = join(temp.path, "different-scope.json");
  for (const replacement of [
    { flag: "--rp", value: "other" },
    { flag: "--reference-time", value: "2027-02-02T00:00:00.000Z" },
  ]) {
    const recipe = bundle.receipt.recipe;
    writeFileSync(
      file,
      JSON.stringify({
        ...bundle,
        receipt: {
          ...bundle.receipt,
          recipe: {
            ...recipe,
            arguments: recipe.arguments.map((arg) =>
              arg.flag === replacement.flag
                ? { ...arg, value: replacement.value }
                : arg,
            ),
          },
        },
      }),
      { mode: 0o600 },
    );
    const result = await run(
      "report",
      "--input",
      file,
      "--format",
      "terminal",
      "--detail",
    );
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "INCONSISTENT_RESULT",
    });
  }
});

test("an audit bundle binds the source receipt and cannot claim undeclared inventory", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const source = join(temp.path, "local-example.ts");
  const bytes = readFileSync("examples/audit-source.ts.txt");
  writeFileSync(source, bytes, { mode: 0o600 });
  const produced = await run(
    "audit",
    "--environment",
    "examples/audit-environment.json",
    "--source",
    `example-code=${source}`,
    "--bundle",
  );
  const bundle = readBundle(produced.stdout);
  const role = "source-example-code";
  expect(bundle.receipt.rawInputDigests).toContainEqual({
    role,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const receipt = {
    ...bundle.receipt,
    rawInputDigests: bundle.receipt.rawInputDigests.map((entry) =>
      entry.role === role ? { ...entry, sha256: "0".repeat(64) } : entry,
    ),
  };
  const withoutInputs = ["inventory", "policy"].map((role) => {
    const payload = {
      ...bundle.payload,
      provenance: {
        ...bundle.payload.provenance,
        semanticInputs: [
          ...bundle.payload.provenance.semanticInputs,
          { role, sha256: "0".repeat(64) },
        ],
      },
    };
    return {
      ...bundle,
      payload,
      payloadDigest: resultPayloadDigest(bundle.disposition, payload),
    };
  });
  const invalid = join(temp.path, "contradiction.json");
  for (const broken of [{ ...bundle, receipt }, ...withoutInputs]) {
    writeFileSync(invalid, JSON.stringify(broken), { mode: 0o600 });
    const result = await run("validate", "--input", invalid);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "INCONSISTENT_RESULT",
    });
  }
});

test("phased admissions and fixed stratum counts agree with the saved roster", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  for (const name of [
    "capabilities.json",
    "population.json",
    "planned-policy.json",
  ])
    writeFileSync(
      join(temp.path, name),
      readFileSync(join("examples/strategies", name)),
      { mode: 0o600 },
    );
  const scenario = decodeDocument(
    readFileSync("examples/strategies/phased.json"),
  );
  if (scenario.kind !== "scenario")
    throw new Error("Expected a phased fixture");
  const path = join(temp.path, "zero-wave.json");
  writeFileSync(
    path,
    JSON.stringify({
      ...scenario,
      limits: { ...scenario.limits, replicates: 2 },
      rollout: [
        {
          action: "expand",
          stratum: scenario.defaultProfile.id,
          at: scenario.start,
          basisPoints: 10000,
        },
        ...scenario.rollout.map((step, i) =>
          i === 0 && step.action === "expand"
            ? { ...step, basisPoints: 0 }
            : step,
        ),
      ],
    }),
    { mode: 0o600 },
  );
  const bundle = readBundle(
    (await run("simulate", "--scenario", path, "--bundle")).stdout,
  );
  const report = bundle.payload.report;
  if (report.kind !== "simulation")
    throw new Error("Expected a saved simulation");
  const first = report.replicates[0]?.waves[0];
  expect(first).toMatchObject({ basisPoints: 0, admittedAccounts: 0 });
  expect(first?.stratumAccounts).toBeGreaterThan(0);
  const payload = {
    ...bundle.payload,
    report: {
      ...report,
      replicates: report.replicates.map((rep) => ({
        ...rep,
        waves: rep.waves.map((wave, index) =>
          index === 0 ? { ...wave, admittedAccounts: 1 } : wave,
        ),
      })),
    },
  };
  const forged = join(temp.path, "false-admission.json");
  writeFileSync(
    forged,
    JSON.stringify({
      ...bundle,
      payload,
      payloadDigest: resultPayloadDigest(bundle.disposition, payload),
    }),
    { mode: 0o600 },
  );
  const result = await run("report", "--input", forged);
  expect(result).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(result.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
    path: "/payload/report/replicates/0/waves/0",
  });
  const omittedRoster = {
    ...payload,
    report: {
      ...report,
      replicates: report.replicates.map((rep) => ({
        ...rep,
        waves: rep.waves.map((wave) => ({
          ...wave,
          stratumAccounts: 0,
          admittedAccounts: 0,
        })),
      })),
    },
  };
  writeFileSync(
    forged,
    JSON.stringify({
      ...bundle,
      payload: omittedRoster,
      payloadDigest: resultPayloadDigest(bundle.disposition, omittedRoster),
    }),
    { mode: 0o600 },
  );
  const omitted = await run("report", "--input", forged);
  expect(omitted).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(omitted.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
    path: "/payload/report/replicates/0/waves",
  });
  const fixedStrata = report.replicates[0]?.waves;
  const secondStrata = report.replicates[1]?.waves;
  const zeroRate = fixedStrata?.find(({ basisPoints }) => basisPoints === 0);
  const defaultStratum = fixedStrata?.find(
    ({ stratum }) => stratum === scenario.defaultProfile.id,
  );
  if (!zeroRate || !defaultStratum || !secondStrata)
    throw new Error("Expected a complete two-replicate schedule");
  expect(defaultStratum.stratumAccounts).toBeGreaterThan(0);
  expect(defaultStratum.admittedAccounts).toBe(0);
  expect(secondStrata.map(({ stratumAccounts }) => stratumAccounts)).toEqual(
    fixedStrata?.map(({ stratumAccounts }) => stratumAccounts),
  );
  const redistributed = {
    ...bundle.payload,
    report: {
      ...report,
      replicates: report.replicates.map((rep, index) =>
        index === 0
          ? rep
          : {
              ...rep,
              waves: rep.waves.map((wave) => ({
                ...wave,
                stratumAccounts:
                  wave.stratumAccounts +
                  (wave.stratum === zeroRate.stratum
                    ? 1
                    : wave.stratum === defaultStratum.stratum
                      ? -1
                      : 0),
              })),
            },
      ),
    },
  };
  writeFileSync(
    forged,
    JSON.stringify({
      ...bundle,
      payload: redistributed,
      payloadDigest: resultPayloadDigest(bundle.disposition, redistributed),
    }),
    { mode: 0o600 },
  );
  const shifted = await run("report", "--input", forged);
  expect(shifted).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(shifted.stderr)).toMatchObject({
    code: "INCONSISTENT_RESULT",
    path: "/payload/report/replicates/1/waves/0/stratumAccounts",
  });
});

test("an expanded simulation binds the override file hash to the receipt", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "saved-latchmap-"));
  const inventory = join(temp.path, "expanded.ndjson");
  const generated = await run(
    "generate",
    "--population",
    "examples/population-small.json",
    "--out",
    inventory,
  );
  expect(generated).toMatchObject({ exitCode: 0, stderr: "" });
  const bundle = readBundle(
    (
      await run(
        "simulate",
        "--scenario",
        "examples/scenario-small.json",
        "--inventory",
        inventory,
        "--bundle",
      )
    ).stdout,
  );
  const role = "expanded-inventory";
  const raw = bundle.receipt.rawInputDigests;
  expect(raw).toContainEqual({
    role,
    sha256: createHash("sha256").update(readFileSync(inventory)).digest("hex"),
  });
  const file = join(temp.path, "false-override.json");
  for (const rawInputDigests of [
    raw.filter((entry) => entry.role !== role),
    raw.map((entry) =>
      entry.role === role ? { ...entry, sha256: "0".repeat(64) } : entry,
    ),
  ]) {
    writeFileSync(
      file,
      JSON.stringify({
        ...bundle,
        receipt: { ...bundle.receipt, rawInputDigests },
      }),
      { mode: 0o600 },
    );
    const result = await run("validate", "--input", file);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "INCONSISTENT_RESULT",
    });
  }
});
