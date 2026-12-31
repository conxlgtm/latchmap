import assert from "node:assert/strict";
import {
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import control from "../../../examples/es256-only.json" with { type: "json" };
import broad from "../../../examples/nist-2028.json" with { type: "json" };
import { orchardExample } from "../../../examples/orchard-example.ts";
import { runCommand } from "../src/command.ts";
import { algorithmLabel } from "../src/report-labels.ts";

const cutoff = "2028-01-01T00:00:00.000Z";
const reference = "2027-10-16T12:00:00Z";
const four = [-19, -9, -8, -7];
const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
function input(root: string, name: string, value: unknown) {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  return path;
}

test("the second sign-in list is the only policy difference", () => {
  const [baseline, preview] = broad.revisions;
  assert(baseline && preview);
  expect(broad).toMatchObject({
    rp: "orchard",
    sources: four,
    targets: [-35],
    incidents: [],
  });
  expect(baseline).toMatchObject({
    id: "baseline",
    effective: "2027-01-01T00:00:00.000Z",
    mode: "ordinary",
    authenticate: [-35, ...four],
    register: [-35],
    distrust: [],
  });
  expect(preview).toEqual({
    ...baseline,
    id: "preview",
    effective: cutoff,
    authenticate: [-35],
  });
  expect(control).toEqual({
    ...broad,
    revisions: [baseline, { ...preview, authenticate: [-35, -19, -9, -8] }],
  });
  expect(broad.revisions).toHaveLength(2);
  const sample = orchardExample();
  expect(
    sample.credentials.map(({ alg, keyType, curve }) => [alg, keyType, curve]),
  ).toEqual([
    [-7, 2, 1],
    [-9, 2, 1],
    [-8, 1, 6],
    [-35, 2, 2],
    [-19, 1, 6],
    [-7, 2, 1],
    [-19, 1, 6],
    [-9, 2, 1],
    [-7, 2, 1],
    [-35, 2, 2],
  ]);
});

test("WebAuthn labels preserve registry names and unknown COSE IDs", () => {
  expect([-7, -9, -8, -19, -35, 123456].map(algorithmLabel)).toEqual([
    "ES256",
    "ESP256",
    "EdDSA (WebAuthn Ed25519, -8)",
    "Ed25519 (-19)",
    "ES384 (-35)",
    "COSE 123456",
  ]);
});

// Hand counts by account. Fir keeps an independent sign-in. Hazel starts without one.
const accounts = [
  // Account, baseline, ES256 only, four refusals, four after Cedar's proof.
  ["Aster", "O", "N", "N", "N"],
  ["Birch", "O", "O", "R", "R"],
  ["Cedar", "O", "O", "R", "T"],
  ["Dogwood", "O", "O", "U", "U"],
  ["Elm", "O", "O", "N", "N"],
  ["Fir", "O", "O", "O", "O"],
  ["Grove", "T", "T", "T", "T"],
  ["Hazel", "N", "N", "N", "N"],
] as const;
test.each([
  {
    name: "ES256",
    column: 2,
    remaining: 6,
    lost: 1,
    buckets: { T: 1, O: 5, R: 0, N: 2, U: 0 },
  },
  {
    name: "P-256 and Ed25519",
    column: 3,
    remaining: 2,
    lost: 5,
    buckets: { T: 1, O: 1, R: 2, N: 3, U: 1 },
  },
  {
    name: "after Cedar signs in",
    column: 4,
    remaining: 3,
    lost: 4,
    buckets: { T: 2, O: 1, R: 1, N: 3, U: 1 },
  },
] as const)(
  "Orchard $name agrees with the ledger by account and in aggregate",
  async ({ column, remaining, lost, buckets }) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "orchard-"));
    const proved = column === 4;
    const sample = orchardExample(proved ? "proved" : "pending");
    const path = input(dir.path, "inventory.json", sample);
    const policy =
      column === 2 ? "examples/es256-only.json" : "examples/nist-2028.json";
    const inputs = ["assess", "--inventory", path, "--policy", policy];
    const cmd = [...inputs, "--reference-time", reference];
    const result = await run(...cmd);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      asOf: "2027-10-15T12:00:00.000Z",
      snapshotAgeMs: 86400000,
      scope: { rp: "orchard" },
      basis: "point-in-time-model",
      population: { included: 8, declared: 8, omitted: 0 },
      cutoff: {
        kind: "planned",
        at: cutoff,
        refused: column === 2 ? [-7] : four,
      },
      credentials: {
        rows: 10,
        sourceRows: 8,
        sourceBearingAccounts: 7,
        sourceOnlyOnFile: 5,
        mixedOnFile: 2,
        pendingProofRows: proved ? 0 : 1,
      },
      current: {
        direct: { yes: 7, no: 1, unknown: 0 },
        buckets: { T: proved ? 2 : 1, O: proved ? 5 : 6, R: 0, N: 1, U: 0 },
      },
      retireNow: {
        direct: { yes: remaining, no: 1 + lost, unknown: 0 },
        buckets,
        recovery: { yes: 2, no: 5, unknown: 1 },
      },
      loss: {
        certain: lost,
        possible: 0,
        alreadyWithoutDirect: 1,
        retireNowWithoutDirect: { min: 1 + lost, max: 1 + lost },
      },
    });
    const terminal = await run(...cmd, "--format", "terminal");
    expect(terminal.exitCode).toBe(0);
    const saved = join(dir.path, "saved.json");
    expect(await run(...cmd, "--bundle", "--out", saved)).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    const html = join(dir.path, "report.html");
    expect(
      await run("report", "--input", saved, "--format", "html", "--out", html),
    ).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const rendered = readFileSync(html, "utf8");
    for (const text of [terminal.stdout, rendered]) {
      expect(text).toContain("1 January 2028");
      expect(text).toContain("15 October 2027");
      expect(text).toContain("not a forecast");
      expect(text).toContain(
        column === 2
          ? "refuse ES256 sign-ins"
          : "Ed25519 (-19), ESP256, EdDSA (WebAuthn Ed25519, -8), ES256",
      );
      expect(text).not.toContain("NIST");
    }
    for (const text of [
      result.stdout,
      terminal.stdout,
      rendered,
      readFileSync(saved, "utf8"),
    ]) {
      for (const [alias] of accounts) expect(text).not.toContain(alias);
      for (const row of sample.credentials)
        expect(text).not.toContain(row.credential);
      for (const fact of sample.evidence) expect(text).not.toContain(fact.id);
    }
    for (const row of accounts) {
      const [alias, before] = row;
      const out = join(dir.path, alias + ".json");
      expect(
        await run(
          ...inputs,
          "--rp",
          "orchard",
          "--explain-account",
          alias,
          "--out",
          out,
        ),
      ).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(statSync(out).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({
        account: alias,
        current: { bucket: proved && alias === "Cedar" ? "T" : before },
        retireNow: {
          bucket: row[column],
          direct: ["T", "O"].includes(row[column]) ? "yes" : "no",
          recovery:
            alias === "Dogwood"
              ? "unknown"
              : alias === "Birch" || alias === "Cedar"
                ? "yes"
                : "no",
        },
      });
    }
  },
);

async function assessSample(
  sample: ReturnType<typeof orchardExample>,
  policy: unknown = broad,
) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "orchard-"));
  return await run(
    "assess",
    "--inventory",
    input(dir.path, "inventory.json", sample),
    "--policy",
    input(dir.path, "policy.json", policy),
  );
}

test("an unknown baseline cannot become a confirmed loss", async () => {
  for (const gap of ["conflict", "missing", "unreadable"]) {
    const sample = orchardExample();
    const key = sample.credentials.find(
      (row) => row.credential === "Aster-key1",
    );
    assert(key);
    if (gap === "conflict") key.curve = 2;
    else if (gap === "missing") key.curve = null;
    else {
      key.alg = null;
      key.keyType = null;
      key.curve = null;
      key.storage = { algorithm: "unreadable-key", lastUsedAt: null };
      for (const fact of sample.evidence)
        if (fact.subject === key.credential) fact.scope.alg = null;
    }
    const result = await assessSample(sample);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      current: { direct: { yes: 6, unknown: 1 } },
      loss: { certain: 4, possible: 1 },
      credentials: {
        unknownAlgorithmRows: gap === "unreadable" ? 1 : 0,
        unreadableKeyRows: gap === "unreadable" ? 1 : 0,
        sourceRows: gap === "unreadable" ? 7 : 8,
      },
    });
    if (gap === "conflict") {
      expect(JSON.parse(result.stdout)).toHaveProperty(
        "current.reasons",
        expect.arrayContaining([
          {
            code: "CONTRADICTORY_WEBAUTHN_KEY",
            status: "unknown",
            accounts: 1,
          },
        ]),
      );
      expect(JSON.parse(result.stdout)).toMatchObject({
        retireNow: { direct: { yes: 2, no: 6, unknown: 0 } },
      });
    }
  }
});

test("a session from Cedar's old key cannot prove the replacement", async () => {
  const sample = orchardExample();
  sample.sessions.push({
    rp: "orchard",
    account: "Cedar",
    authority: "Cedar-key1",
    count: 1,
    since: "2027-10-12T09:00:00.000Z",
    until: null,
    incidentExposure: "unknown",
    evidence: [],
  });
  const result = await assessSample(sample);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout)).toMatchObject({
    loss: { certain: 5 },
    retireNow: { buckets: { T: 1, R: 2 } },
  });
});

test("Cedar needs current proof for the exact replacement", async () => {
  const sample = orchardExample("proved");
  const proof = sample.evidence.find((row) => row.id === "Cedar-key2-assert");
  assert(proof);
  proof.expiresAt = sample.snapshot.asOf;
  const expired = await assessSample(sample);
  expect(expired).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(expired.stdout)).toMatchObject({
    loss: { certain: 5 },
    retireNow: { buckets: { T: 1, R: 2 } },
  });
  proof.expiresAt = null;
  proof.subject = "Cedar-key1";
  const wrong = await assessSample(sample);
  expect(wrong.exitCode).toBe(2);
  expect(JSON.parse(wrong.stderr)).toMatchObject({
    code: "EVIDENCE_SCOPE_MISMATCH",
  });
});

test("only the immediate, isolated next refusal can supply a planned cutoff", async () => {
  const [first, next] = broad.revisions;
  assert(first && next);
  const late = orchardExample();
  late.snapshot.asOf = cutoff;
  for (const [sample, policy, code] of [
    [late, broad, "AMBIGUOUS_RETIREMENT_SET"],
    [orchardExample(), { ...broad, rp: "other" }, "ASSESSMENT_SCOPE_MISMATCH"],
    [
      orchardExample(),
      { ...broad, revisions: [first, { ...next, authenticate: [-35, -257] }] },
      "INCOMPATIBLE_PLANNED_POLICY",
    ],
  ] as const) {
    const result = await assessSample(sample, policy);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr)).toMatchObject({ code });
  }
});

// Both recovery checks were recorded at noon UTC on 13 October. The limit is exclusive.
test.each([
  ["2027-11-12T11:59:59.999Z", 2, 3],
  ["2027-11-12T12:00:00.000Z", 0, 5],
  ["2027-12-31T23:59:59.999Z", 0, 5],
] as const)(
  "Orchard recovery evidence at %s",
  async (asOf, eligible, noMethod) => {
    const sample = orchardExample();
    sample.snapshot.asOf = asOf;
    const result = await assessSample(sample);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const report: unknown = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      cutoff: { kind: "planned", at: cutoff, refused: four },
      current: { direct: { yes: 7 } },
      retireNow: {
        direct: { yes: 2, unknown: 0 },
        recovery: { yes: eligible, unknown: 1 },
        buckets: { T: 1, O: 1, R: eligible, N: noMethod, U: 1 },
      },
      loss: { certain: 5, possible: 0 },
    });
    if (eligible === 0)
      expect(report).toHaveProperty(
        "retireNow.reasons",
        expect.arrayContaining([
          { code: "PROOF_OUTSIDE_WINDOW", status: "no", accounts: 2 },
        ]),
      );
  },
);
