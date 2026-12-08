import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import twelve from "../../../examples/twelve-inventory.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const sample = new URL("../../../examples/inventory-csv/", import.meta.url);
const tables = [
  "accounts",
  "credentials",
  "methods",
  "evidence",
  "sessions",
] as const;
const date = "2027-01-30T12:00:00Z";
const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
const json = (text: string): unknown => JSON.parse(text);

function write(path: string, data: string | Uint8Array) {
  writeFileSync(path, data, { mode: 0o600 });
}

function privateExample(directory: string) {
  mkdirSync(directory, { mode: 0o700 });
  for (const file of readdirSync(sample))
    write(join(directory, file), readFileSync(new URL(file, sample)));
}

// This exporter uses the published headers, not the CSV reader's mapping.
function quote(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function header(table: (typeof tables)[number]): string {
  return readFileSync(new URL(`${table}.csv`, sample), "utf8")
    .split("\n", 1)
    .join("");
}

const optionalNotNull = new Set([
  "activity",
  "sessionCoverage",
  "storage",
  "account",
]);

function cell(field: string, row: object): string {
  if (!Object.hasOwn(row, field))
    return optionalNotNull.has(field) ? "" : "\\N";
  const value: unknown = Object.getOwnPropertyDescriptor(row, field)?.value;
  if (value === null) return "";
  if (typeof value === "string" && field !== "coverage") return value;
  return JSON.stringify(value);
}

function writeBundle(
  bundle: string,
  source: Record<(typeof tables)[number], readonly object[]> & {
    snapshot: object;
  },
) {
  write(
    join(bundle, "manifest.json"),
    JSON.stringify({
      kind: "inventory-manifest",
      schemaVersion: "1.0",
      snapshot: source.snapshot,
      files: Object.fromEntries(tables.map((table) => [table, `${table}.csv`])),
    }),
  );
  for (const table of tables) {
    const first = header(table);
    const fields = first.split(",");
    const rows = source[table]
      .slice()
      .reverse()
      .map((row) => fields.map((field) => quote(cell(field, row))).join(","));
    write(
      join(bundle, `${table}.csv`),
      `\ufeff${[first, ...rows].join("\r\n")}\r\n`,
    );
  }
}

test("CSV, JSON and NDJSON preserve all tables and the scored cutoff decisions", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-csv-"));
  const bundle = join(tmp.path, "bundle.ndjson");
  const document = join(tmp.path, "source.json");
  const lines = join(tmp.path, "line.ndjson");
  const csvLines = join(tmp.path, "csv-line.ndjson");
  const accounts = twelve.accounts.map((row) =>
    row.account === "J" ? { ...row, account: "0007" } : row,
  );
  const evidence = twelve.evidence.map((row, index) =>
    index === 0
      ? { ...row, rationale: '=SYNTHETIC("é")\r\nkeep this value' }
      : row,
  );
  const sessions = [
    {
      rp: "demo",
      account: "0007",
      authority: null,
      count: 2,
      since: date,
      until: null,
      incidentExposure: "unknown",
      evidence: [],
    },
  ];
  const source = { ...twelve, accounts, evidence, sessions };
  mkdirSync(bundle, { mode: 0o700 });
  write(document, JSON.stringify(source));
  writeBundle(bundle, source);
  expect(
    await run("normalize", "--input", document, "--out", lines),
  ).toMatchObject({ exitCode: 0 });
  expect(
    await run("normalize", "--input", `${bundle}/`, "--out", csvLines),
  ).toEqual({ exitCode: 0, stderr: "", stdout: "" });
  const normalized = readFileSync(csvLines);
  expect(normalized).toEqual(readFileSync(lines));
  expect(normalized.toString()).toContain('"account":"0007"');
  const validation = await run("validate", "--input", bundle);
  expect(validation).toEqual(await run("validate", "--input", document));
  expect(validation).toEqual(await run("validate", "--input", lines));
  expect(json(validation.stdout)).toMatchObject({
    summary: { rows: { accounts: 12, sessions: 1 } },
  });
  const assess = (path: string) =>
    run("assess", "--inventory", path, "--policy", "examples/cutoff.json");
  const result = await assess(bundle);
  expect(result).toEqual(await assess(document));
  expect(result).toEqual(await assess(lines));
  expect(json(result.stdout)).toMatchObject({
    population: { declared: 12, included: 12 },
    current: { direct: { yes: 10 } },
    retireNow: {
      direct: { yes: 6 },
      buckets: { T: 3, O: 3, R: 2, N: 2, U: 2 },
    },
    loss: { certain: 4, possible: 1 },
  });
  expect(result.stdout).not.toContain("SYNTHETIC(");
});

test.each([
  ["credentials", "A", "A-target", "reachable-credential", "negative"],
  ["credentials", "A", "A-target", "user-verification", "negative"],
  ["credentials", "A", "A-target", "phishing-resistance", "inconclusive"],
  ["methods", "D", "D-direct", "user-verification", "negative"],
  ["methods", "D", "D-direct", "phishing-resistance", "inconclusive"],
] as const)(
  "%s %s/%s rejects unlinked %s (%s) in all formats",
  async (table, account, subject, claim, outcome) => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-csv-"));
    const bundle = join(tmp.path, "bundle");
    mkdirSync(bundle, { mode: 0o700 });
    const document = join(tmp.path, "source.json");
    const lines = join(tmp.path, "source.ndjson");
    const witness = twelve.evidence.find(
      (row) => row.subject === subject && row.claim === claim,
    );
    if (witness === undefined) throw new Error("Missing synthetic witness.");
    const assurance = claim !== "reachable-credential";
    const adverse = {
      ...witness,
      id: "contradictory-observation",
      at: assurance ? witness.at : twelve.snapshot.asOf,
      outcome,
    };
    const { kind, schemaVersion } = twelve;
    const snapshot = { ...twelve.snapshot, accountUniverse: 1 };
    const inputHeader = { kind, schemaVersion, snapshot };
    const credentials = twelve.credentials.filter(
      (row) => row.account === account,
    );
    const methods = twelve.methods.filter((row) => row.account === account);
    const source = {
      ...inputHeader,
      accounts: twelve.accounts.filter((row) => row.account === account),
      credentials,
      methods,
      evidence: twelve.evidence.filter((row) => row.account === account),
      sessions: [],
    };
    function save(mode: "unlinked" | "linked" | "unrelated") {
      const cites = (row: { evidence: string[] }) =>
        mode === "linked" ? [...row.evidence, adverse.id] : row.evidence;
      const observations =
        mode === "unrelated"
          ? [
              { ...adverse, id: "other-source", source: "another-observer" },
              {
                ...adverse,
                id: "other-artifact",
                artifactDigest: "a".repeat(64),
              },
              { ...adverse, id: "other-instant", at: twelve.snapshot.asOf },
              {
                ...adverse,
                id: "expired-observation",
                expiresAt: twelve.snapshot.asOf,
              },
            ]
          : [adverse];
      const input = {
        ...source,
        credentials: credentials.map((row) =>
          table === "credentials" && row.credential === subject
            ? { ...row, evidence: cites(row) }
            : row,
        ),
        methods: methods.map((row) =>
          table === "methods" && row.method === subject
            ? { ...row, evidence: cites(row) }
            : row,
        ),
        evidence: [...source.evidence, ...observations],
      };
      write(document, JSON.stringify(input));
      writeBundle(bundle, input);
      const records = tables.flatMap((table) =>
        input[table].map((row) => JSON.stringify({ table, row })),
      );
      write(lines, `${[JSON.stringify(inputHeader), ...records].join("\n")}\n`);
    }
    const assess = (path: string) =>
      run("assess", "--inventory", path, "--policy", "examples/cutoff.json");

    save("unlinked");
    for (const [input, path] of [
      [
        document,
        table === "credentials"
          ? "/credentials/1/evidence"
          : "/methods/0/evidence",
      ],
      [lines, "/lines/4/row/evidence"],
      [bundle, `/tables/${table}/records/2/evidence`],
    ] as const) {
      const blocked = await assess(input);
      expect(blocked).toMatchObject({ exitCode: 2, stdout: "" });
      expect(json(blocked.stderr)).toMatchObject({
        code: "UNLINKED_ADVERSE_EVIDENCE",
        path,
      });
      expect(blocked.stderr).not.toContain(adverse.id);
    }

    save("linked");
    for (const input of [document, lines, bundle]) {
      const assessed = await assess(input);
      expect(assessed).toMatchObject({ exitCode: 0, stderr: "" });
      expect(json(assessed.stdout)).toMatchObject({
        current: { direct: { yes: 1 } },
        retireNow: { direct: { yes: 0, unknown: assurance ? 1 : 0 } },
        loss: { certain: assurance ? 0 : 1, possible: assurance ? 1 : 0 },
      });
    }

    if (assurance) {
      save("unrelated");
      for (const input of [document, lines, bundle]) {
        const assessed = await assess(input);
        expect(assessed).toMatchObject({ exitCode: 0, stderr: "" });
        expect(json(assessed.stdout)).toMatchObject({
          retireNow: { direct: { yes: 1, unknown: 0 } },
          loss: { certain: 0, possible: 0 },
        });
      }
    }
  },
);

const accountRow =
  'demo,0007,standard,"""inherit""",\\N,,,\\N,\\N,\\N,complete,\\N';
const methodRow =
  "demo,absent-synthetic,temporary,direct,unknown,,unknown,[],\\N,\\N,\\N,\\N,\\N,\\N";
const sessionRow = "demo,0007,,2,,,unknown,[]";
const invalidCases = [
  [
    "accounts",
    "account,rp" + header("accounts").slice("rp,account".length) + "\n",
    "INVALID_CSV_HEADER",
    "/tables/accounts/records/1",
  ],
  [
    "accounts",
    header("accounts").replace("rp,account", "rp,rp") + "\n",
    "INVALID_CSV_HEADER",
    "/tables/accounts/records/1",
  ],
  [
    "accounts",
    `${header("accounts")}\n${accountRow},extra\n`,
    "INVALID_CSV",
    "/tables/accounts/records/2",
  ],
  [
    "accounts",
    `${header("accounts")}\n${accountRow.replace("standard", "")}\n`,
    "INVALID_CSV",
    "/tables/accounts/records/2/assurance",
  ],
  [
    "accounts",
    `${header("accounts")}\n${accountRow.replace("0007", "7.00E+03")}\n`,
    "INVALID_DOCUMENT",
    "/tables/accounts/records/2/account",
  ],
  [
    "accounts",
    `${header("accounts")}\n${accountRow.replace("0007", "=SYNTHETIC")}\n`,
    "INVALID_DOCUMENT",
    "/tables/accounts/records/2/account",
  ],
  [
    "accounts",
    `${header("accounts")}\n${accountRow}\n${accountRow}\n`,
    "DUPLICATE_ACCOUNT",
    "/tables/accounts/records/3/account",
  ],
  [
    "methods",
    `${header("methods")}\n${methodRow}\n`,
    "UNKNOWN_ACCOUNT",
    "/tables/methods/records/2/account",
  ],
  [
    "sessions",
    `${header("sessions")}\n${sessionRow.replace(",2,", ",9e0,")}\n`,
    "INVALID_NUMBER",
    "/tables/sessions/records/2/count",
  ],
  [
    "sessions",
    `${header("sessions")}\n${sessionRow.replace(",2,", ",9007199254740992,")}\n`,
    "INVALID_NUMBER",
    "/tables/sessions/records/2/count",
  ],
  [
    "sessions",
    `${header("sessions")}\n${sessionRow.replace(",2,", ",2,01/02/2027")}\n`,
    "INVALID_DOCUMENT",
    "/tables/sessions/records/2/since",
  ],
  [
    "sessions",
    `${header("sessions")}\n${sessionRow.replace(",2,", ",2,2027-02-30T12:00:00Z")}\n`,
    "INVALID_UTC",
    "/tables/sessions/records/2/since",
  ],
  [
    "sessions",
    `${header("sessions")}\n${sessionRow}\n"outside the record`,
    "INVALID_CSV",
    "/tables/sessions/records/3",
  ],
] as const;

test.each(invalidCases)(
  "rejects an invalid %s table without publishing: %#",
  async (table, content, code, path) => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-csv-"));
    const bundle = join(tmp.path, "csv");
    const out = join(tmp.path, "must-not-exist.json");
    privateExample(bundle);
    write(join(bundle, `${table}.csv`), content);
    const outcome = await run("validate", "--input", bundle, "--out", out);
    expect(outcome).toMatchObject({ exitCode: 2, stdout: "" });
    expect(json(outcome.stderr)).toMatchObject({
      code,
      path,
      disposition: { execution: "failed" },
    });
    expect(outcome.stderr).not.toMatch(
      /absent-synthetic|SYNTHETIC|outside the record|7\.00E\+03/u,
    );
    expect(existsSync(out)).toBe(false);
  },
);

test("does not follow table links, skip named tables or write into a bundle", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-csv-"));
  const bundle = join(tmp.path, "csv");
  const path = join(bundle, "credentials.csv");
  const held = join(tmp.path, "private-table.csv");
  privateExample(bundle);
  const attached = readFileSync(path);
  const out = join(bundle, "not-a-table.ndjson");
  const collision = await run("normalize", "--input", bundle, "--out", out);
  expect(collision).toMatchObject({ exitCode: 2, stdout: "" });
  expect(json(collision.stderr)).toMatchObject({
    code: "output-in-input-directory",
  });
  expect(existsSync(out)).toBe(false);
  chmodSync(bundle, 0o755);
  expect(json((await run("validate", "--input", bundle)).stderr)).toMatchObject(
    { code: "non-private-input-directory" },
  );
  chmodSync(bundle, 0o700);
  chmodSync(path, 0o644);
  expect(json((await run("validate", "--input", bundle)).stderr)).toMatchObject(
    { code: "non-private-input", path: "/files/credentials" },
  );
  chmodSync(path, 0o600);
  renameSync(path, held);
  const missing = await run("validate", "--input", bundle);
  expect(missing).toMatchObject({ exitCode: 2, stdout: "" });
  expect(json(missing.stderr)).toMatchObject({
    code: "missing-bundle-file",
    path: "/files/credentials",
  });
  expect(
    await run("validate", "--input", join(bundle, "manifest.json")),
  ).toMatchObject({ exitCode: 0 });
  for (const link of [symlinkSync, linkSync]) {
    link(held, path);
    const rejected = await run("validate", "--input", bundle);
    expect(rejected).toMatchObject({ exitCode: 2, stdout: "" });
    expect(json(rejected.stderr)).toMatchObject({
      code: "invalid-path",
      path: "/files/credentials",
    });
    rmSync(path);
  }
  expect(readFileSync(held)).toEqual(attached);
});

test("applies row, account and raw bundle limits before publishing a result", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "latchmap-csv-"));
  const bundle = join(tmp.path, "csv");
  const controls = join(tmp.path, "limits.json");
  privateExample(bundle);
  const total = readdirSync(bundle).reduce(
    (sum, file) => sum + statSync(join(bundle, file)).size,
    0,
  );
  for (const [caps, code] of [
    [{ maxStreamBytes: total - 1 }, "INPUT_TOO_LARGE"],
    [{ maxRows: 1 }, "MAX_ROWS"],
    [{ maxAccounts: 1 }, "MAX_ACCOUNTS"],
  ] as const) {
    write(
      controls,
      JSON.stringify({ kind: "limits", schemaVersion: "1.0", ...caps }),
    );
    const out = join(tmp.path, "must-not-exist.ndjson");
    const rejected = await run(
      "normalize",
      "--input",
      bundle,
      "--limits",
      controls,
      "--out",
      out,
    );
    expect(rejected).toMatchObject({ exitCode: 3, stdout: "" });
    expect(json(rejected.stderr)).toMatchObject({ code });
    expect(existsSync(out)).toBe(false);
  }
  write(
    controls,
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxStreamBytes: total,
      maxRows: 2,
      maxAccounts: 2,
    }),
  );
  expect(
    await run("validate", "--input", bundle, "--limits", controls),
  ).toMatchObject({ exitCode: 0 });
});
