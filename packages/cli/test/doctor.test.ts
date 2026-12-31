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
  const after = (await interactive(["--example", "after", "--no-color"]))
    .stdout;
  for (const example of [stdout, after]) {
    expect(example).not.toContain("\x1b");
    expect(example).not.toMatch(/latchmap doctor|--source|No source locations/);
    const lines = example.split("\n");
    expect(lines.every((line) => line.length <= 80)).toBe(true);
    expect(lines.slice(0, 12).join("\n")).toMatch(/Next step[\s\S]*unverified/);
  }
  expect(stdout).toContain("same command with --example after");
  expect(stdout).toContain(
    "Not seen     Credential reference on the login event",
  );
  expect(after).toContain(
    "Found        Credential reference on the login event",
  );
  expect(after).toContain("discards both");
  expect(after).toContain("each passkey on a test account");
});

async function terminal(code: number, ...args: string[]) {
  const result = await run(...args, "--format", "terminal", "--no-color");
  expect(result).toMatchObject({ exitCode: code, stderr: "" });
  expect(result.stdout).not.toContain(canary);
  expect(result.stdout).not.toContain("\x1b");
  expect(result.stdout).not.toContain("latchmap doctor");
  expect(result.stdout.split("\n").every((line) => line.length <= 80)).toBe(
    true,
  );
  return result.stdout;
}

const login =
  "CREATE TABLE login_event (account_ref text, occurred_at timestamptz, outcome text, user_verified bool, rp_id text, environment_id int, credential_ref text);";
const events = ["event-link", "event-uv", "event-scope"];

test.each(events)(
  "the %s gate explains the missing credential on the same event",
  async (id) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const gap = stage(
      root.path,
      "gap.sql",
      login.replace(", credential_ref text", ""),
    );
    const selected = ["--source", "db=" + gap];
    const args = [...selected, "--require", id];
    const result = await receipt(1, ...args);
    expect(result.gate.unmet).toEqual([id]);
    for (const row of result.checks.filter((row) => events.includes(row.id))) {
      expect(row).toMatchObject({
        state: "not-seen",
        reason: "missing-credential",
      });
      expect(row.action).toMatch(
        /internal credential reference.*same login event/,
      );
      expect(row.action).not.toMatch(/user_verified|rp_ref|environment_ref/);
    }
    for (const view of [
      await terminal(1, ...args),
      await terminal(0, ...selected, "--detail"),
    ]) {
      expect(
        view.split("Next step\n")[1]?.split("\n\n")[0]?.replaceAll("\n", " "),
      ).toMatch(/internal credential reference.*same login event/);
      expect(view).toContain("User verification linked to a credential");
      if (id === "event-scope")
        expect(view).toContain("RP and environment linked to a credential");
      expect(view).not.toMatch(
        /Not seen +(?:User verification|RP and environment) field/,
      );
    }
  },
);

test.each([
  ["account_ref text, ", "account", "account reference"],
  ["occurred_at timestamptz, ", "time", "timestamp"],
  ["outcome text, ", "outcome", "outcome"],
])("a missing %s prevents the whole event link", async (field, reason, cue) => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const sql = stage(root.path, "gap.sql", login.replace(field, ""));
  const args = ["--source", "db=" + sql, "--require", "event-uv"];
  const result = await receipt(1, ...args);
  for (const row of result.checks.filter((row) => events.includes(row.id))) {
    expect(row.reason).toBe("missing-" + reason);
    expect(row.action).toContain(cue);
  }
  const view = await terminal(1, ...args, "--detail");
  expect(view).not.toMatch(
    /Not seen +(?:Credential reference|User verification field|RP and environment fields)/,
  );
});

test.each([
  ["", "", ""],
  ["user_verified bool, ", "event-uv", "missing-uv"],
  ["rp_id text, ", "event-scope", "missing-rp"],
  ["environment_id int, ", "event-scope", "missing-environment"],
])(
  "after adding the credential reference, removing '%s' affects only its check",
  async (field, unmet, reason) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
    const path = stage(root.path, "linked.sql", login.replace(field, ""));
    const result = await receipt(
      unmet ? 1 : 0,
      "--source",
      "db=" + path,
      ...events.flatMap((id) => ["--require", id]),
    );
    expect(result.runtime).toBe("unverified");
    expect(result.gate.unmet).toEqual(unmet ? [unmet] : []);
    for (const row of result.checks.filter((row) => events.includes(row.id))) {
      if (row.id === unmet) expect(row.reason).toBe(reason);
      else expect(row.state).toBe("present");
    }
  },
);

test("a passing selection names sources without locations and never promises to check every handler", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const direct = `import { verifyAuthenticationResponse as verify } from "@simplewebauthn/server";
const v = await verify(options);
void v.authenticationInfo.credentialID;
void v.authenticationInfo.userVerified;`;
  const indirect = `import * as webauthn from "@simplewebauthn/server";
const w = await webauthn.verifyAuthenticationResponse(options);`;
  const first = ["--source", "primary=" + stage(root.path, "one.ts", direct)];
  const second = [
    "--source",
    "secondary=" + stage(root.path, "two.ts", indirect),
  ];
  const both = [
    "--source",
    "both=" + stage(root.path, "both.ts", direct + "\n" + indirect),
  ];
  const reads = ["--require", "credential-use", "--require", "uv-use"];
  const reverse = ["--require", "uv-use", "--require", "credential-use"];
  const args = [...first, ...second, ...reads];
  const result = await receipt(0, ...args);
  expect(result.gate.status).toBe("passed");
  expect(
    new Set(
      result.checks.flatMap((row) => row.locations.map((loc) => loc.alias)),
    ),
  ).toEqual(new Set(["primary"]));
  expect(await run(...args)).toEqual(
    await run(...second, ...first, ...reverse),
  );
  const view = await terminal(0, ...args);
  expect(view).toBe(await terminal(0, ...second, ...first, ...reverse));
  expect(view).toMatch(
    /No source locations for 1 of 2 selected files \(secondary\)[\s\S]*Structural gate · passed/,
  );
  expect(view).not.toContain(root.path);
  for (const selection of [first, both]) {
    const single = await terminal(0, ...selection, ...reads);
    expect(single).toMatch(/only recognized patterns/i);
    expect(single).not.toContain("No source locations");
  }
  expect((await receipt(1, ...second, ...reads)).gate.unmet).toEqual([
    "credential-use",
    "uv-use",
  ]);
  expect(await terminal(1, ...second, ...reads)).toContain("named import");
  const out = join(root.path, "report.txt");
  expect(await run(...args, "--format", "terminal", "--out", out)).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
  expect(readFileSync(out, "utf8")).toBe(view);
});

test("a compact warning lists three aliases and a count, detail keeps every alias", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const aliases = Array.from({ length: 64 }, (_, i) =>
    ("slot" + String(i).padStart(2, "0")).padEnd(96, "x"),
  );
  const args = aliases
    .toReversed()
    .flatMap((id, i) => [
      "--source",
      id +
        "=" +
        stage(root.path, i + ".ts", i % 2 ? "" : "const x = 1; // " + canary),
    ]);
  const short = await terminal(0, ...args);
  expect(short).toContain("No source locations for 64 of 64 selected files");
  expect(short).toContain("61 more");
  expect(short.length).toBeLessThan(1500);
  const unwrapped = (text: string) =>
    text.replace(/\s+/g, "").match(/slot\d\dx{90}/g);
  expect(unwrapped(short)).toEqual(aliases.slice(0, 3));
  expect(unwrapped(await terminal(0, ...args, "--detail"))).toEqual(aliases);
  const limits = stage(
    root.path,
    "limit.json",
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxOutputBytes: Buffer.byteLength(short) - 1,
    }),
  );
  expect(
    await run(...args, "--format", "terminal", "--limits", limits),
  ).toMatchObject({ exitCode: 3, stdout: "" });
});

test("an uncertain change keeps every span without blaming the first declaration", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const alter = "ALTER TABLE login_event DROP COLUMN user_verified;";
  const create = stage(root.path, "a.sql", login);
  const change = stage(root.path, "z.sql", alter);
  const gate = ["--require", "event-uv"];
  for (const [left, right] of [
    [create, change],
    [change, create],
  ]) {
    const a = ["--source", "a=" + left];
    const z = ["--source", "z=" + right];
    const args = [...a, ...z, ...gate];
    const result = await receipt(1, ...args);
    const uv = result.checks.find((row) => row.id === "event-uv");
    expect(uv?.state).toBe("unknown");
    expect(uv?.locations.map((loc) => loc.alias)).toEqual(["a", "z"]);
    const view = await terminal(1, ...args);
    expect(view).toBe(await terminal(1, ...z, ...a, ...gate));
    expect(view).toMatch(
      /Unknown +User verification field on the event\s+2 locations · use --detail/,
    );
    const detail = await terminal(1, ...args, "--detail");
    expect(detail).toMatch(
      /event-uv\s+uncertain-order\s+a:1:\d+–1:\d+\s+z:1:\d+–1:\d+/,
    );
  }
  const one = stage(root.path, "one.sql", login + "\n" + alter);
  expect(await terminal(1, "--source", "one=" + one, ...gate)).toContain(
    "2 locations",
  );
  const narrow = await runCommand(
    ["doctor", "--no-color", "--source", "one=" + one, ...gate],
    new AbortController().signal,
    true,
    40,
  );
  expect(narrow.exitCode).toBe(1);
  expect(narrow.stdout).toContain("2 locations · use --detail");
  expect(narrow.stdout).not.toContain("\x1b");
  expect(narrow.stdout.split("\n").every((line) => line.length <= 40)).toBe(
    true,
  );
  expect(await terminal(1, "--source", "single=" + change, ...gate)).toContain(
    "single:1:",
  );
});

test("one statement affecting two tables has only one source location", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const sql = stage(
    root.path,
    "drop.sql",
    "DROP TABLE IF EXISTS login_event, login_events;",
  );
  const view = await terminal(
    1,
    "--source",
    "change=" + sql,
    "--require",
    "event-uv",
  );
  expect(view).toContain("change:1:1");
  expect(view).not.toContain("2 locations");
});

test("split tables need separate checks even when every column exists somewhere", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "doctor-"));
  const sql = stage(
    root.path,
    "split.sql",
    login.replace(", credential_ref text", "") +
      "CREATE TABLE login_events (credential_ref text, user_verified bool, rp_id text, environment_id int);",
  );
  const report = await receipt(
    1,
    "--source",
    "db=" + sql,
    "--require",
    "event-uv",
  );
  const uv = report.checks.find((c) => c.id === "event-uv");
  expect(uv?.reason).toBe("multiple-subjects");
  expect(uv?.action).toContain("each login table separately");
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
    if (state === "conflict")
      expect(await terminal(1, ...first, ...second, ...require)).toContain(
        "2 locations",
      );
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
    await terminal(
      0,
      "--source",
      "a=" + a,
      "--source",
      "b=" + client,
      "--require",
      "credential-use",
    ),
  ).toContain("No source locations for 1 of 2 selected files (b)");
  expect(await terminal(0, "--source", "dynamic=" + c)).not.toContain(
    "No source locations",
  );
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
    expect(await terminal(0, ...args)).not.toContain("No source locations");
    expect(await terminal(0, ...args, "--source", "db=" + sql)).not.toContain(
      "No source locations",
    );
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
    const view = await terminal(
      1,
      "--source",
      "auth=" + path,
      "--source",
      "db=" + table,
      "--require",
      "auth-hook",
    );
    expect(view).toMatch(
      /syntax gap[\s\S]*No source locations for 1 of 2 selected files \(auth\)/,
    );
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
