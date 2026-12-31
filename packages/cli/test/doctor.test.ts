import {
  chmodSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  doctorResultSchema,
  parseStrictJson,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import { doctorExamples } from "../../../examples/doctor.ts";
import supabase from "../../../examples/doctor/supabase.json" with { type: "json" };
import keycloak from "../../../examples/doctor/keycloak.json" with { type: "json" };
import { runCommand } from "../src/command.ts";

const canary = "PrivateCanary418";
function stage(root: string, name: string, content: string | Uint8Array) {
  const path = join(root, canary + "=" + name);
  writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  return path;
}

function run(...args: string[]) {
  return runCommand(["doctor", ...args], new AbortController().signal);
}
async function receipt(code: number, ...args: string[]) {
  const result = await run(...args);
  expect(result.exitCode).toBe(code);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain(canary);
  return doctorResultSchema.parse(parseStrictJson(Buffer.from(result.stdout)));
}

const ids = [
  "server-passkey",
  "auth-hook",
  "credential-use",
  "uv-use",
  "credential-binding",
  "algorithm-field",
  "event-link",
  "event-uv",
  "event-scope",
  "weak-markers",
];
const before = [
  "present",
  "not-seen",
  "not-checked",
  "not-checked",
  "present",
  "not-seen",
  "not-seen",
  "not-seen",
  "not-seen",
  "present",
];
const after = Array<string>(10).fill("present");

test.each(["before", "after"] as const)(
  "the %s demonstration matches independent expectations on selected files",
  async (phase) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const pair = doctorExamples[phase];
    const ts = stage(
      root.path,
      "a.ts",
      pair.ts + "// " + canary + "\\x1b[31m\n",
    );
    const sql = stage(root.path, "t.sql", pair.sql + "-- " + canary + "\n");
    const auth = ["--source", "auth=" + ts];
    const db = ["--source", "db=" + sql];
    const example = await receipt(0, "--example", phase);
    expect(example.mode).toBe("example");
    expect(example.checks.map((c) => c.id)).toEqual(ids);
    expect(example.checks.map((c) => c.state)).toEqual(
      phase === "before" ? before : after,
    );
    expect(example.followUp.map((q) => q.id)).toEqual([
      "event-integrity",
      "retention",
      "roster",
      "alternative-sign-in",
      "recovery",
    ]);
    const gate = ["--require", "event-uv", "--require", "event-link"];
    const result = await receipt(
      phase === "before" ? 1 : 0,
      ...auth,
      ...db,
      ...gate,
    );
    expect(result.mode).toBe("selected");
    expect(result.checks).toEqual(example.checks);
    expect(result.runtime).toBe("unverified");
    expect(result.gate.unmet).toEqual(
      phase === "before" ? ["event-link", "event-uv"] : [],
    );
    expect(
      await run(
        ...db,
        ...auth,
        "--require",
        "event-link",
        "--require",
        "event-uv",
      ),
    ).toEqual(await run(...auth, ...db, ...gate));
    const terminal = await run(
      ...db,
      ...auth,
      "--format",
      "terminal",
      "--detail",
    );
    expect(terminal.stdout).not.toContain(canary);
    expect(terminal.stdout).not.toContain(root.path);
    for (const id of ids) expect(terminal.stdout).toContain(id);
    expect(terminal.stdout).not.toContain("\x1b");
  },
);

test("no arguments is synthetic and color requires an interactive terminal", async () => {
  expect((await receipt(0)).checks.map((c) => c.state)).toEqual(before);
  const interactive = (args: string[]) =>
    runCommand(["doctor", ...args], new AbortController().signal, true);
  expect((await interactive([])).stdout).toContain("\x1b[");
  const { stdout } = await interactive(["--no-color"]);
  expect(stdout).toContain("No project files inspected");
  expect(stdout).toContain("P or Q");
  expect(stdout).toContain("latchmap doctor --source auth=auth.ts");
  expect(stdout).not.toContain("\x1b");
  expect(stdout.split("\n").every((line) => line.length <= 80)).toBe(true);
  expect(stdout.split("\n").slice(0, 20).join("\n")).toContain("Next step");
  expect((await interactive(["--example", "after"])).stdout).toContain(
    "discards",
  );
});

test("conflicts and mixed scopes prevent a false pass in either order", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const full = stage(root.path, "a.sql", doctorExamples.after.sql);
  const conflict = stage(root.path, "b.sql", doctorExamples.before.sql);
  const mixed = stage(
    root.path,
    "c.sql",
    "CREATE TABLE other.login_event (account_ref text);",
  );
  const alter = stage(
    root.path,
    "d.sql",
    "ALTER TABLE login_event DROP COLUMN credential_ref;",
  );
  const irrelevant = stage(
    root.path,
    "e.sql",
    "CREATE TABLE other.widgets (id text);",
  );
  for (const [path, state] of [
    [conflict, "conflict"],
    [mixed, "unknown"],
    [alter, "unknown"],
    [irrelevant, "present"],
  ] as const) {
    const first = ["--source", "a=" + full];
    const second = ["--source", "b=" + path];
    const require = ["--require", "event-link"];
    const result = await receipt(
      state === "present" ? 0 : 1,
      ...first,
      ...second,
      ...require,
    );
    expect(result.checks.find((c) => c.id === "event-link")?.state).toBe(state);
    expect(await run(...first, ...second, ...require)).toEqual(
      await run(...second, ...first, ...require),
    );
  }
});

test("inactive, dynamic and mixed handlers do not supply missing reads", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const a = stage(root.path, "a.ts", doctorExamples.after.ts);
  const b = stage(root.path, "b.ts", doctorExamples.before.ts);
  const c = stage(
    root.path,
    "c.ts",
    doctorExamples.before.ts.replace("pk()", "pk({...options})"),
  );
  const client = stage(
    root.path,
    "client.js",
    'import {passkeyClient} from "@better-auth/passkey/client"; passkeyClient();',
  );
  for (const other of [b, c]) {
    const mixed = await receipt(
      1,
      "--source",
      "a=" + a,
      "--source",
      "b=" + other,
      "--require",
      "credential-use",
    );
    expect(mixed.checks[2]?.state).toBe("unknown");
  }
  expect(
    (await receipt(1, "--source", "a=" + a, "--require", "event-link")).gate
      .unmet,
  ).toEqual(["event-link"]);
  const direct = await receipt(
    0,
    "--source",
    "a=" + a,
    "--source",
    "b=" + client,
    "--require",
    "credential-use",
  );
  expect(direct.checks[2]?.state).toBe("present");
  expect(
    (await run("--source", "a=" + client, "--format", "terminal")).stdout,
  ).toContain("server handler");
});

test.each([supabase, keycloak])(
  "$profile declarations never satisfy a source gate",
  async (settings) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const path = stage(root.path, "settings.json", JSON.stringify(settings));
    const sql = stage(root.path, "schema.sql", doctorExamples.after.sql);
    const args = ["--profile", settings.profile, "--settings", path];
    const result = await receipt(0, ...args);
    expect(result.checks.every((c) => c.state === "not-checked")).toBe(true);
    expect(result.providerChecks.map((c) => c.state)).toEqual([
      "present",
      "present",
      "not-seen",
      "unknown",
    ]);
    const drift = stage(
      root.path,
      "drift.json",
      JSON.stringify({ ...settings, version: "99.0.0" }),
    );
    const mixed = await receipt(
      1,
      "--profile",
      settings.profile,
      "--settings",
      drift,
      "--source",
      "db=" + sql,
      "--require",
      "auth-hook",
      "--require",
      "event-uv",
    );
    expect(mixed.providerChecks.every((c) => c.state === "unknown")).toBe(true);
    expect(mixed.gate.unmet).toEqual(["auth-hook"]);
    const invalid = [
      JSON.stringify({ ...settings, [canary]: false }),
      JSON.stringify(settings).replace("{", '{"kind":"doctor-settings",'),
      JSON.stringify(settings) + " " + canary,
      "\ufeff" + JSON.stringify(settings),
      JSON.stringify({ ...settings, profile: "other" }),
      JSON.stringify({ ...settings, version: "01.2.3" }),
      JSON.stringify({ ...settings, schemaVersion: "2.0" }),
      JSON.stringify(keycloak).replace("604800", "1.000000000000000001"),
      Buffer.from([0xff]),
    ];
    for (const [i, bytes] of invalid.entries()) {
      const bad = stage(root.path, i + ".json", bytes);
      const result = await run(
        "--profile",
        settings.profile,
        "--settings",
        bad,
      );
      expect(result).toMatchObject({ exitCode: 2, stdout: "" });
      expect(result.stderr).not.toContain(canary);
    }
  },
);

test.each([
  ["--example", "after", "--profile", "generic"],
  ["--example", "before", "--source", "db=x.sql"],
  ["--profile", "better-auth"],
  ["--require", "auth-hook"],
  ["--detail"],
  ["--bundle"],
  ["--format", "html"],
  ["--profile", "supabase"],
  ["--settings", "s.json"],
  ["--source", "a=secret.json"],
  ["--source", "a=x.ts", "--source", "a=y.sql"],
  ["--source", "a=x.ts", "--source", "b=./x.ts"],
  ["--source", "a=x.ts", "--require", "weak-markers"],
  ["--source", "a=x.ts", "--require", "event-uv", "--require", "event-uv"],
  ["--source", "a=x.ts", "--profile", "keycloak", "--settings", "s.json"],
  ["--source", "a=x.ts", "--require", "keycloak-listener"],
  ["--source", "a=x.ts", "--out", "./x.ts"],
  ["--limits", "l", "--out", "l"],
  ["--profile", "supabase", "--settings", "s", "--out", "s"],
])("invalid selections fail before inspection %j", async (...args) => {
  const result = await run(...args);
  expect(result).toMatchObject({ exitCode: 2, stdout: "" });
  expect(result.stderr).not.toContain("secret");
  expect(result.stderr).not.toContain("file-io");
});

test("private paths, exclusive publication and cancellation protect both ends", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const input = stage(root.path, "ddl.sql", doctorExamples.before.sql);
  const out = join(root.path, "new.json");
  const args = ["--source", "db=" + input, "--out", out];
  chmodSync(input, 0o644);
  const readable = await run(...args);
  expect(readable).toMatchObject({ exitCode: 2, stdout: "" });
  expect(readable.stderr).toContain("owner-only");
  chmodSync(input, 0o600);
  const link = join(root.path, "secret.sql");
  symlinkSync(input, link);
  const dir = join(root.path, "dir-link");
  symlinkSync(root.path, dir);
  for (const path of [
    link,
    input.replace(root.path, dir),
    stage(root.path, "bad.ts", Buffer.from([255])),
    stage(
      root.path,
      "rows.sql",
      "INSERT INTO login_event VALUES ('" + canary + "');",
    ),
  ]) {
    const result = await run("--source", "db=" + path, "--out", out);
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(result.stderr).not.toContain(canary);
  }
  const controller = new AbortController();
  const pending = runCommand(["doctor", ...args], controller.signal);
  controller.abort();
  expect((await pending).exitCode).toBe(130);
  expect(existsSync(out)).toBe(false);
  expect(await run(...args, "--require", "event-link")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "",
  });
  const old = readFileSync(out);
  expect(old.toString()).not.toContain(canary);
  expect(doctorResultSchema.parse(parseStrictJson(old)).gate.status).toBe(
    "failed",
  );
  expect(statSync(out).mode & 0o077).toBe(0);
  expect((await run(...args)).exitCode).toBe(2);
  expect(readFileSync(out)).toEqual(old);
  for (const command of ["validate", "report"])
    expect(
      (
        await runCommand(
          [command, "--input", out],
          new AbortController().signal,
        )
      ).exitCode,
    ).toBe(2);
});

test("file, aggregate, output and settings limits fail without a partial result", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const before = doctorExamples.before;
  const ts = stage(root.path, "a.ts", before.ts);
  const sql = stage(root.path, "b.sql", before.sql);
  const args = ["--source", "auth=" + ts, "--source", "db=" + sql];
  const bytes = Buffer.byteLength(before.sql) + Buffer.byteLength(before.ts);
  const size = Buffer.byteLength((await run(...args)).stdout);
  for (const [name, n] of [
    ["maxInventoryBytes", bytes],
    ["maxInputBytes", Buffer.byteLength(before.sql)],
    ["maxOutputBytes", size],
  ] as const) {
    for (const delta of [-1, 0, 1]) {
      const limits = stage(
        root.path,
        name + delta + ".json",
        JSON.stringify({
          kind: "limits",
          schemaVersion: "1.0",
          [name]: n + delta,
        }),
      );
      const output = join(root.path, name + delta + "-report.json");
      const r = await run(...args, "--limits", limits, "--out", output);
      expect(r.exitCode).toBe(delta < 0 ? 3 : 0);
      expect(existsSync(output)).toBe(delta >= 0);
    }
  }
  const settings = stage(
    root.path,
    "large.json",
    JSON.stringify(keycloak).padEnd(16385),
  );
  expect(
    (await run("--profile", "keycloak", "--settings", settings)).exitCode,
  ).toBe(3);
  expect(
    (await run("--source", "db=" + "p/".repeat(32) + "x.sql")).exitCode,
  ).toBe(3);
});

test("each source stays bounded and the whole selection shares a budget", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const files: string[] = [];
  for (let i = 0; i < 8; i++) {
    const name = stage(root.path, i + ".sql", "--".padEnd(2 * 1024 * 1024));
    files.push("--source", "s" + i + "=" + name);
  }
  expect((await run(...files)).exitCode).toBe(0);
  const extra = stage(root.path, "extra.sql", " ");
  const tooBig = await run(...files, "--source", "extra=" + extra);
  expect(tooBig).toMatchObject({ exitCode: 3, stdout: "" });
  const ddl = [
    "--source",
    "a=" +
      stage(
        root.path,
        "many.sql",
        "CREATE TABLE other (id text);".repeat(1024),
      ),
  ];
  const next = stage(root.path, "other.sql", "CREATE TABLE other (id text);");
  expect((await run(...ddl)).exitCode).toBe(0);
  expect((await run(...ddl, "--source", "b=" + next)).exitCode).toBe(3);
  const one =
    "import {verifyAuthenticationResponse as verify} from '@simplewebauthn/server';\n";
  const four: string[] = [];
  for (let i = 0; i < 4; i++) {
    const module = stage(
      root.path,
      i + ".ts",
      one + "verify(opts);".repeat(256),
    );
    four.push("--source", "t" + i + "=" + module);
  }
  expect((await run(...four)).exitCode).toBe(0);
  const last = stage(root.path, "last.ts", one + "verify(opts);");
  expect(await run(...four, "--source", "last=" + last)).toMatchObject({
    exitCode: 3,
    stdout: "",
  });
});

test("a structural pass leaves two possible runtime histories", async () => {
  const report = await receipt(0, "--example", "after");
  expect(report.checks.find((c) => c.id === "event-link")?.state).toBe(
    "present",
  );
  // A synthetic integration test of the guide's retest. A listener sees a
  // verified assertion even if no transaction commits. A retry is a new event.
  const fixture = [
    {
      account: "River",
      credential: "P",
      at: 1,
      verified: false,
      committed: false,
    },
    {
      account: "River",
      credential: "P",
      at: 2,
      verified: true,
      committed: false,
    },
    {
      account: "River",
      credential: "Q",
      at: 3,
      verified: true,
      committed: true,
    },
    {
      account: "Lake",
      credential: "R",
      at: 4,
      verified: true,
      committed: true,
    },
  ];
  const listener = fixture.filter((e) => e.verified && e.account === "River");
  const storedAt = (day: number) =>
    listener.filter((e) => e.committed && day >= e.at && day - e.at < 7);
  expect(listener.map((e) => e.credential)).toEqual(["P", "Q"]);
  expect(storedAt(2)).toEqual([]);
  expect(storedAt(3).map((e) => e.credential)).toEqual(["Q"]);
  expect(storedAt(9)).toHaveLength(1);
  expect(storedAt(10)).toHaveLength(0);
  expect(report.runtime).toBe("unverified");
  expect(report.followUp.map((q) => q.id)).toContain("retention");
});

test("a receipt cannot contradict the gate, scope or positive locations", async () => {
  const valid = await receipt(0);
  const checks = valid.checks.map((c) => ({ ...c, locations: [] }));
  for (const invalid of [
    { checks },
    { mode: "selected" },
    { profile: "keycloak" },
    { runtime: "verified" },
    { gate: { status: "passed", required: ["event-link"], unmet: [] } },
    { checks: valid.checks.toReversed() },
    { followUp: valid.followUp.slice(1) },
  ])
    expect(doctorResultSchema.safeParse({ ...valid, ...invalid }).success).toBe(
      false,
    );
});

test.each(["const value =", "function incomplete() {", "const x =\n"])(
  "missing syntax at EOF remains a coverage gap for %s",
  async (text) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const path = stage(root.path, "unfinished.ts", text);
    const table = stage(root.path, "ddl.sql", doctorExamples.after.sql);
    const result = await receipt(
      1,
      "--source",
      "auth=" + path,
      "--source",
      "db=" + table,
      "--require",
      "auth-hook",
    );
    for (const check of result.checks.slice(0, 4)) {
      expect(check).toMatchObject({ state: "unknown", reason: "parse-error" });
    }
    expect(result.checks.find((c) => c.id === "event-link")?.state).toBe(
      "present",
    );
  },
);

test.each(["{}", "{plugins: []}"])(
  "a second Better Auth server with %s cannot borrow a plugin",
  async (options) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const path = stage(
      root.path,
      "apps.ts",
      doctorExamples.after.ts +
        "\nexport const other = betterAuth(" +
        options +
        ");",
    );
    const result = await receipt(
      1,
      "--source",
      "apps=" + path,
      "--require",
      "server-passkey",
      "--require",
      "credential-use",
    );
    expect(result.gate.unmet).toEqual(["credential-use", "server-passkey"]);
    for (const check of result.checks.slice(0, 4)) {
      expect(check.state).toBe("unknown");
      expect(check.locations).toHaveLength(2);
    }
  },
);

test("a credential table cannot answer which key was used for a login", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const path = stage(
    root.path,
    "keys.sql",
    "CREATE TABLE passkey(account_ref uuid,credential_ref uuid,cose_alg integer);",
  );
  const result = await run("--source", "db=" + path, "--format", "terminal");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(
    "Not checked  Credential reference on the login event",
  );
  expect(result.stdout).toContain("login_event");
  expect(result.stdout).toContain("registration");
});

test("a structural event gate describes fields without promising a working join", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const path = stage(
    root.path,
    "login.sql",
    "CREATE TABLE login_event(account_ref uuid,credential_ref uuid,occurred_at timestamp,outcome text);",
  );
  const result = await run(
    "--source",
    "db=" + path,
    "--format",
    "terminal",
    "--require",
    "event-link",
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(
    "Found        Credential reference on the login event",
  );
  expect(result.stdout).not.toMatch(/links one credential|can distinguish/);
});

test("Doctor also requires an owner-only limits document before reading sources", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const limits = stage(
    root.path,
    "limits.json",
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxInputBytes: 8192,
    }),
  );
  const out = join(root.path, "answer.json");
  chmodSync(limits, 0o644);
  const result = await run("--limits", limits, "--out", out);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("owner-only");
  expect(result.stderr).not.toContain(canary);
  expect(existsSync(out)).toBe(false);
  chmodSync(limits, 0o600);
  expect((await run("--limits", limits, "--out", out)).exitCode).toBe(0);
});
