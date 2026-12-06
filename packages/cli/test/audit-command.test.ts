import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeDocument } from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import environment from "../../../examples/audit-environment.json" with { type: "json" };
import rules from "../../../examples/audit-rules.json" with { type: "json" };
import { runCommand } from "../src/command.ts";
import type { AuditFileReport } from "../src/public-result.ts";

const environmentPath = "examples/audit-environment.json";
const policy = "examples/cutoff.json";
const rulePath = "examples/audit-rules.json";
const capabilities = "examples/retirement-control-capabilities.json";
const audit = (...args: string[]) =>
  runCommand(["audit", ...args], new AbortController().signal);

function report(response: Awaited<ReturnType<typeof audit>>) {
  expect(response).toMatchObject({ exitCode: 0, stderr: "" });
  return JSON.parse(response.stdout) as AuditFileReport;
}

function copyPrivate(root: string, file: string) {
  const path = join(root, file);
  writeFileSync(path, readFileSync(join("examples", file)), { mode: 0o600 });
  return path;
}

test("audit is deterministic and retains a configuration conflict and missing required evidence", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const original = await audit("--environment", environmentPath);
  const parsed = report(original);
  expect(parsed).toMatchObject({
    kind: "result",
    schemaVersion: "1.0",
    command: "audit",
    basis: "declared-evidence",
    disposition: {
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "not-requested",
    },
    inputDigests: {
      inventory: null,
      policy: null,
      capabilities: null,
      rules: null,
    },
    sources: [
      { id: "example-code", state: "not-selected" },
      { id: "example-ddl", state: "not-selected" },
    ],
  });
  expect(parsed.outcomes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: "DATA-ARTIFACTS",
        status: "not-evaluated",
      }),
      expect.objectContaining({ rule: "DATA-ROSTER", status: "not-evaluated" }),
      expect.objectContaining({
        rule: "DATA-CONFIG",
        condition: "configuration_registration_separate-proof",
        status: "potential-finding",
      }),
      expect.objectContaining({
        rule: "SIZE",
        condition:
          "capacity-persistence_signature_characters_base64url_signature-text",
        status: "confirmed-finding",
      }),
    ]),
  );
  const reordered = join(temp.path, "reordered.json");
  writeFileSync(
    reordered,
    JSON.stringify({
      ...environment,
      components: environment.components.toReversed(),
      facts: environment.facts.toReversed(),
    }),
    { mode: 0o600 },
  );
  expect(await audit("--environment", reordered)).toEqual(original);
});

test("audit binds inventory, policy and capability evidence while malformed source stays uncovered", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const inventory = copyPrivate(temp.path, "provider-inventory.json");
  const source = join(temp.path, "private-synthetic-input.ts");
  const sentinel = "this inert text is not code and must not be emitted\n";
  writeFileSync(source, sentinel, { mode: 0o600 });
  const args = [
    "--environment",
    environmentPath,
    "--policy",
    policy,
    "--capabilities",
    capabilities,
    "--inventory",
    inventory,
  ];
  const response = await audit(...args, "--source", `example-code=${source}`);
  const result = report(response);
  expect(result).toMatchObject({
    population: { included: 1, declared: 1, omitted: 0 },
    sources: [
      {
        id: "example-code",
        state: "inspected",
        bytes: Buffer.byteLength(sentinel),
        sha256: createHash("sha256").update(sentinel).digest("hex"),
      },
      { id: "example-ddl", state: "not-selected" },
    ],
  });
  const inspected = result.sources[0];
  expect(inspected?.state).toBe("inspected");
  if (inspected?.state === "inspected") {
    expect(
      inspected.patterns.map(({ status, matches, gaps }) => [
        status,
        matches,
        gaps[0]?.reason,
      ]),
    ).toEqual(Array.from({ length: 3 }, () => ["uncovered", 0, "parse-error"]));
  }
  expect(
    result.outcomes.find(({ rule }) => rule === "DATA-ROSTER")?.status,
  ).toBe("pass");
  expect(response.stdout).not.toContain(sentinel.trim());
  expect(response.stdout).not.toContain(source);
  expect(readFileSync(source, "utf8")).toBe(sentinel);
  const normalized = join(temp.path, "normalized.ndjson");
  const reencoded = await runCommand(
    ["normalize", "--input", inventory, "--out", normalized],
    new AbortController().signal,
  );
  expect(reencoded).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(
    await audit(
      ...args.slice(0, -1),
      normalized,
      "--source",
      `example-code=${source}`,
    ),
  ).toEqual(response);
});

test.each([
  [".mjs", "javascript"],
  [".mts", "typescript"],
] as const)(
  "a selected %s without import or export retains strict module syntax",
  async (suffix, language) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
    const manifest = join(temp.path, "environment.json");
    const source = join(temp.path, `selected${suffix}`);
    writeFileSync(
      manifest,
      JSON.stringify({
        ...environment,
        sources: [{ id: "example-code", component: "rp-service", language }],
      }),
      { mode: 0o600 },
    );
    writeFileSync(
      source,
      `with ({}) {}
navigator.credentials.create({publicKey: {pubKeyCredParams: [{type: "public-key", alg: -7}]}});
`,
      { mode: 0o600 },
    );
    const result = report(
      await audit(
        "--environment",
        manifest,
        "--source",
        `example-code=${source}`,
      ),
    );
    expect(result.sources).toMatchObject([
      {
        patterns: [
          {
            pattern: "webauthn-offers",
            status: "uncovered",
            matches: 0,
            gaps: [{ reason: "parse-error" }],
          },
          { pattern: "verifier-allowlist", status: "uncovered", matches: 0 },
        ],
      },
    ]);
  },
);

test("selected literal sources produce scoped spans without executing code or SQL", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const source = join(temp.path, "selected.ts");
  const sql = copyPrivate(temp.path, "audit-source.sql");
  const marker = join(temp.path, "side-effect");
  const text =
    readFileSync("examples/audit-source.ts.txt", "utf8") +
    `\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "private synthetic marker");\n`;
  writeFileSync(source, text, { mode: 0o600 });
  const response = await audit(
    "--environment",
    environmentPath,
    "--source",
    `example-code=${source}`,
    "--source",
    `example-ddl=${sql}`,
  );
  const result = report(response);
  expect(result.sources).toMatchObject([
    {
      id: "example-code",
      state: "inspected",
      sha256: createHash("sha256").update(text).digest("hex"),
      patterns: [
        { pattern: "webauthn-offers", status: "matched", matches: 1 },
        { pattern: "verifier-allowlist", status: "matched", matches: 1 },
        { pattern: "length-guard", status: "matched", matches: 1 },
      ],
    },
    {
      id: "example-ddl",
      state: "inspected",
      patterns: [{ pattern: "postgres-column", status: "matched", matches: 1 }],
    },
  ]);
  expect(
    result.outcomes.find(
      ({ rule, condition }) =>
        rule === "REG" && condition === "offer-allowlist",
    ),
  ).toMatchObject({ status: "potential-finding" });
  const sqlLimit = result.outcomes
    .find(
      ({ rule, condition }) =>
        rule === "SIZE" && condition.endsWith("_signature-text"),
    )
    ?.evidence.find(
      (item) =>
        item.kind === "schema-limit" &&
        item.provenance.kind === "static-source",
    );
  expect(sqlLimit).toMatchObject({
    limit: 2048,
    provenance: { source: "example-ddl", span: { startLine: 2, endLine: 2 } },
  });
  expect(result.disposition.evidence).toBe("partial");
  expect(existsSync(marker)).toBe(false);
  expect(response.stdout).not.toContain(temp.path);
  expect(response.stdout).not.toContain("signature_wire");
  expect(response.stdout).not.toContain("private synthetic marker");
});

test("competing mapped SQL declarations do not establish migration order across files", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const first = copyPrivate(temp.path, "audit-source.sql");
  const second = join(temp.path, "selected-migration.sql");
  writeFileSync(second, readFileSync(first, "utf8").replace("2048", "4096"), {
    mode: 0o600,
  });
  const ddl = environment.sources.find(({ id }) => id === "example-ddl");
  if (!ddl) throw new Error("Expected synthetic SQL declaration");
  const manifest = join(temp.path, "environment.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      ...environment,
      sources: [
        ddl,
        {
          ...ddl,
          id: "second-ddl",
          fields: ddl.fields.map((binding) => ({
            ...binding,
            field: "other-logical-name",
          })),
        },
      ],
    }),
    { mode: 0o600 },
  );
  const assessPair = async () =>
    report(
      await audit(
        "--environment",
        manifest,
        "--source",
        `example-ddl=${first}`,
        "--source",
        `second-ddl=${second}`,
      ),
    );
  const result = await assessPair();
  expect(
    result.sources.map((entry) =>
      entry.state === "inspected" ? entry.patterns[0] : null,
    ),
  ).toMatchObject(
    Array.from({ length: 2 }, () => ({
      status: "uncovered",
      matches: 0,
      gaps: [{ reason: "ambiguous-order" }],
    })),
  );
  expect(
    result.outcomes.some(({ evidence }) =>
      evidence.some(
        (item) =>
          item.kind === "schema-limit" &&
          item.provenance.kind === "static-source",
      ),
    ),
  ).toBe(false);
  writeFileSync(
    second,
    "ALTER TABLE public.synthetic_credentials ALTER signature_wire TYPE text;\n",
  );
  const withUnsupported = await assessPair();
  expect(withUnsupported.sources).toMatchObject([
    {
      patterns: [
        {
          status: "uncovered",
          matches: 0,
          gaps: [{ reason: "ambiguous-order" }],
        },
      ],
    },
    {
      patterns: [
        {
          status: "uncovered",
          matches: 0,
          gaps: [{ reason: "unsupported-syntax" }],
        },
      ],
    },
  ]);
  writeFileSync(
    manifest,
    JSON.stringify({
      ...environment,
      sources: [
        ddl,
        { id: "second-ddl", component: ddl.component, language: "postgresql" },
      ],
    }),
  );
  writeFileSync(
    second,
    "ALTER TABLE synthetic_credentials DROP COLUMN signature_wire;\n",
  );
  const withoutSelector = await assessPair();
  expect(withoutSelector.sources[0]).toMatchObject({
    patterns: [
      {
        status: "uncovered",
        matches: 0,
        gaps: [{ reason: "ambiguous-order" }],
      },
    ],
  });
  for (const statement of [
    "ALTER FOREIGN TABLE public.synthetic_credentials ALTER COLUMN signature_wire TYPE text;",
    "ALTER EXTENSION fixture_extension UPDATE;",
    "ALTER TABLE aux.parent ATTACH PARTITION public.synthetic_credentials DEFAULT;",
    "DROP TABLE aux.parent CASCADE;",
    "ALTER TABLE IF EXISTS aux.parent ATTACH PARTITION public.synthetic_credentials DEFAULT;",
    "ALTER TABLE ONLY aux.parent ALTER total TYPE numeric(10), DROP COLUMN related CASCADE;",
    "IMPORT FOREIGN SCHEMA source FROM SERVER fixture INTO public;",
    "SELECT signature_wire INTO TABLE public.synthetic_credentials FROM imported;",
    "(SELECT signature_wire INTO TABLE public.synthetic_credentials FROM imported);",
    "ALTER TABLE IF EXISTS aux.parent * ALTER COLUMN signature_wire TYPE text, ADD COLUMN note text;",
    "ALTER TABLE aux.parent ALTER COLUMN signature_wire TYPE text;",
    "ALTER TABLE IF EXISTS aux.parent ALTER COLUMN signature_wire TYPE text;",
  ]) {
    writeFileSync(second, statement);
    const changed = await assessPair();
    expect(changed.sources).toMatchObject([
      {
        patterns: [
          {
            status: "uncovered",
            matches: 0,
            gaps: [{ reason: "ambiguous-order" }],
          },
        ],
      },
      { patterns: [{ status: "uncovered", matches: 0 }] },
    ]);
  }
  writeFileSync(
    second,
    "ALTER TABLE fixture_db.public.synthetic_credentials DROP COLUMN signature_wire;\n",
  );
  const qualified = await assessPair();
  expect(qualified.sources[0]).toMatchObject({
    patterns: [
      {
        status: "uncovered",
        matches: 0,
        gaps: [{ reason: "ambiguous-order" }],
      },
    ],
  });
  writeFileSync(
    second,
    "ALTER TABLE ONLY other.synthetic_credentials DROP COLUMN signature_wire;\n",
  );
  const separateSchema = await assessPair();
  expect(separateSchema.sources[0]).toMatchObject({
    patterns: [{ status: "matched", matches: 1, gaps: [] }],
  });
});

test("oversized sources and links escaping the selected directory do not publish", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const file = join(temp.path, "too-large.ts");
  writeFileSync(file, "", { mode: 0o600 });
  truncateSync(file, 2 * 1024 * 1024 + 1);
  const output = join(temp.path, "report.json");
  const common = ["--environment", environmentPath, "--out", output];
  const tooLarge = await audit(...common, "--source", `example-code=${file}`);
  expect(tooLarge).toMatchObject({ exitCode: 3, stdout: "" });
  expect(JSON.parse(tooLarge.stderr)).toMatchObject({ path: "/source" });
  const other = join(temp.path, "other");
  mkdirSync(other, { mode: 0o700 });
  writeFileSync(join(other, "source.ts"), "throw new Error('not inspected');", {
    mode: 0o600,
  });
  const link = join(temp.path, "escape");
  symlinkSync(other, link);
  const escaped = await audit(
    ...common,
    "--source",
    `example-code=${join(link, "source.ts")}`,
  );
  expect(escaped).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(escaped.stderr)).toMatchObject({ path: "/source" });
  expect(existsSync(output)).toBe(false);
});

test("correcting only the tested verifier build resolves the compatibility gap", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const capabilityPath = join(temp.path, "verification.json");
  const gateFile = join(temp.path, "verifier-gate.json");
  writeFileSync(
    gateFile,
    JSON.stringify({
      kind: "gate",
      schemaVersion: "1.0",
      target: "saved-report",
      conditions: [
        {
          id: "verifier-evidence",
          scope: "report",
          metric: "required-rule",
          rule: "VER",
          operator: "eq",
          expected: true,
          missing: "fail",
        },
      ],
    }),
    { mode: 0o600 },
  );
  const synthetic = environment.compatibility[0];
  if (!synthetic) throw new Error("Expected synthetic verifier target");
  const verifierEnvironment = join(temp.path, "verifier-environment.json");
  writeFileSync(
    verifierEnvironment,
    JSON.stringify({
      ...environment,
      components: environment.components
        .filter(({ id }) => id === synthetic.component)
        .map((component) => ({ ...component, operations: ["authentication"] })),
      facts: [],
      sources: [],
    }),
    { mode: 0o600 },
  );
  const { alg, operation, lane, key, scope, peer } = synthetic.request;
  for (const [verifierBuild, status] of [
    ["example-2", "not-evaluated"],
    ["example-1", "pass"],
  ] as const) {
    writeFileSync(
      capabilityPath,
      JSON.stringify({
        kind: "capabilities",
        schemaVersion: "1.0",
        revision: "synthetic-verification",
        entries: [
          {
            id: "verification",
            alg,
            operation,
            lane,
            key,
            peer,
            scope: { ...scope, verifierBuild },
            class: "observed",
            subtype: "server-only",
            source: "synthetic-test",
            at: "2027-01-30T00:00:00.000Z",
            expiresAt: null,
            confidence: "high",
            rationale: "Synthetic observation for the CLI test.",
            outcome: "positive",
            reason: "completed",
            steps: ["fresh-assertion", "verified-signature"],
            supersedes: null,
          },
        ],
      }),
      { mode: 0o600 },
    );
    const saved = join(temp.path, `verifier-${verifierBuild}.json`);
    expect(
      await audit(
        "--environment",
        verifierEnvironment,
        "--capabilities",
        capabilityPath,
        "--bundle",
        "--out",
        saved,
      ),
    ).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const checked = await runCommand(
      ["check", "--input", saved, "--gate", gateFile],
      new AbortController().signal,
    );
    const pass = status === "pass";
    expect(checked).toMatchObject({ exitCode: pass ? 0 : 1, stderr: "" });
    expect(JSON.parse(checked.stdout)).toMatchObject({
      disposition: {
        execution: "complete",
        evidence: "partial",
        gate: pass ? "pass" : "fail",
      },
      payload: {
        conditions: [
          pass
            ? { actual: true, status: "pass" }
            : {
                actual: null,
                status: "unavailable",
                reason: "RULE_UNEVALUATED",
              },
        ],
      },
    });
    const result = decodeDocument(readFileSync(saved));
    if (
      result.kind !== "result" ||
      result.payload.report.basis !== "declared-evidence"
    )
      throw new Error("Expected a saved audit");
    expect(
      result.payload.report.outcomes.find(
        ({ rule, condition }) =>
          rule === "VER" && condition === "target-server-assertion-es256",
      ),
    ).toMatchObject({ status });
    expect(result.disposition).toEqual({
      execution: "complete",
      evidence: "partial",
      decision: "unevaluated",
      gate: "not-requested",
    });
  }
});

test("audit distinguishes matching, missing and mismatched history anchors", async () => {
  const emergency = "examples/retirement-control-emergency-policy.json";
  const anchor = "examples/retirement-control-emergency-anchor.json";
  for (const [policy, options, expected] of [
    [emergency, ["--history-anchor", anchor], "pass"],
    [emergency, [], "not-evaluated"],
    ["examples/cutoff.json", ["--history-anchor", anchor], "confirmed-finding"],
  ] as const) {
    const result = report(
      await audit(
        "--environment",
        environmentPath,
        "--policy",
        policy,
        ...options,
      ),
    );
    expect(
      result.outcomes.find(
        ({ rule, condition }) =>
          rule === "POL" && condition === "history-anchor",
      )?.status,
    ).toBe(expected);
  }
  const missing = await audit(
    "--environment",
    environmentPath,
    "--history-anchor",
    anchor,
  );
  expect(missing).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(missing.stderr)).toMatchObject({
    code: "AUDIT_ANCHOR_REQUIRES_POLICY",
    path: "/policy",
  });
});

test("a waiver at the exact expiry stays on the raw finding and is marked expired", async () => {
  const args = ["--environment", environmentPath, "--rules", rulePath];
  const missing = await audit(...args);
  expect(missing).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(missing.stderr)).toMatchObject({
    code: "AUDIT_REFERENCE_TIME_REQUIRED",
  });
  const before = report(
    await audit(...args, "--reference-time", "2027-01-31T23:59:59.999Z"),
  );
  const expired = report(
    await audit(...args, "--reference-time", "2027-02-01T00:00:00Z"),
  );
  const conflict = (data: AuditFileReport) =>
    data.outcomes.find(
      ({ condition }) =>
        condition === "configuration_registration_separate-proof",
    );
  expect(conflict(before)).toMatchObject({
    status: "potential-finding",
    waiver: { state: "active" },
  });
  expect(conflict(expired)).toMatchObject({
    status: "potential-finding",
    waiver: { state: "expired" },
  });
});

test("unknown rule fields and unpinned source aliases fail before publishing an audit", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const badRules = join(temp.path, "rules.json");
  const out = join(temp.path, "report.json");
  const stale = "prior private audit\n";
  writeFileSync(out, stale, { mode: 0o600 });
  writeFileSync(
    badRules,
    JSON.stringify({
      ...rules,
      rules: [
        { id: "DATA-ROSTER", inventedFlag: false, maxOmittedAccounts: 0 },
      ],
    }),
    { mode: 0o600 },
  );
  const invalid = await audit(
    "--environment",
    environmentPath,
    "--rules",
    badRules,
    "--out",
    out,
  );
  expect(invalid).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    code: "INVALID_DOCUMENT",
    path: "/rules/rules/0",
  });
  expect(readFileSync(out, "utf8")).toBe(stale);
  const unbound = await audit(
    "--environment",
    environmentPath,
    "--source",
    "undeclared=missing.ts",
  );
  expect(unbound).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(unbound.stderr)).toMatchObject({
    code: "UNDECLARED_AUDIT_SOURCE",
  });
  const link = join(temp.path, "source.ts");
  symlinkSync("missing.ts", link);
  const linked = await audit(
    "--environment",
    environmentPath,
    "--source",
    `example-code=${link}`,
  );
  expect(linked).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(linked.stderr)).toMatchObject({
    code: "invalid-path",
    path: "/source",
  });
});

test("a CSV audit rejects scratch inside its input before the source directory changes", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-audit-"));
  const bundle = join(temp.path, "input");
  mkdirSync(bundle, { mode: 0o700 });
  cpSync("examples/inventory-csv", bundle, { recursive: true });
  const nested = join(bundle, "nested");
  mkdirSync(nested, { mode: 0o700 });
  const outfile = join(temp.path, "report.json");
  for (const directory of [bundle, nested]) {
    const before = statSync(directory, { bigint: true });
    const result = spawnSync(
      process.execPath,
      [
        "packages/cli/src/main.ts",
        "audit",
        "--environment",
        environmentPath,
        "--inventory",
        bundle,
        "--out",
        outfile,
      ],
      {
        env: { ...process.env, TMPDIR: directory },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "scratch-in-input-directory",
    });
    expect(statSync(directory, { bigint: true }).mtimeNs).toBe(before.mtimeNs);
    expect(existsSync(outfile)).toBe(false);
  }
});
