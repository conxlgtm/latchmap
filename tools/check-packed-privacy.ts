import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import inventory from "../examples/twelve-inventory.json" with { type: "json" };
import {
  verifyWriteBoundary,
  writeBoundary,
} from "./privacy-write-boundary.ts";

function digest(bytes: string | Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function json(text: string, stage: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${stage}: invalid JSON`);
  }
}

function matches(actual: unknown, expected: object, stage: string) {
  try {
    assert.partialDeepStrictEqual(actual, expected);
  } catch {
    throw new Error(`${stage}: unexpected result fields`);
  }
}

function* entries(parent: string, prefix = ""): Generator<string> {
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    yield path;
    if (entry.isDirectory()) yield* entries(join(parent, entry.name), path);
  }
}

function snapshot(root: string, skip: readonly string[] = []) {
  return digest(
    JSON.stringify(
      [".", ...entries(root)].sort().flatMap((name) => {
        if (
          skip.some((entry) => name === entry || name.startsWith(`${entry}/`))
        )
          return [];
        const path = join(root, name);
        const stat = lstatSync(path, { bigint: true });
        return [
          [
            name,
            String(stat.mode),
            String(stat.uid),
            String(stat.gid),
            stat.isDirectory() ? null : String(stat.mtimeNs),
            stat.isSymbolicLink()
              ? readlinkSync(path)
              : stat.isFile()
                ? digest(readFileSync(path))
                : null,
          ],
        ];
      }),
    ),
  );
}

interface PackedInstall {
  readonly fence: boolean;
  readonly installed: string;
  readonly packageRoot: string;
  readonly tarball: string;
  readonly allowedMembers: ReadonlySet<string>;
  readonly workRoot: string;
  readonly captureRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly traceArgs: readonly string[];
  readonly interrupt: string;
  readonly policy: string;
}

export function checkPackedPrivacy(install: PackedInstall): {
  readonly canaries: number;
  readonly cases: number;
  readonly rejected: number;
  readonly interrupted: number;
  readonly crashed: number;
  readonly writeBoundary: "enforced" | "not-run";
  readonly archiveMembers: number;
  readonly installedFiles: number;
  readonly unexpectedNetworkSyscalls: number;
  readonly ownedTreeChangesOutsideOutputs: number;
} {
  const work = join(install.workRoot, "input");
  const temp = join(install.workRoot, "tmp");
  const outputDirectory = join(work, "out");
  mkdirSync(work, { mode: 0o700 });
  mkdirSync(temp, { mode: 0o700 });
  mkdirSync(outputDirectory, { mode: 0o700 });
  if (install.fence) verifyWriteBoundary(outputDirectory, work, install.env);
  const fence = install.fence ? writeBoundary([outputDirectory, temp]) : [];
  const nonce = randomUUID();
  const account = `account-${nonce}`;
  const credential = `credential-${nonce}`;
  const name = `name-${nonce}`;
  const source = `literal-${nonce}`;
  const filename = `private-${nonce}`;
  const rareGroup = `rare-${nonce}`;
  const sessionTime = "2027-01-31T13:59:47";
  const markers = [
    account,
    credential,
    name,
    source,
    filename,
    rareGroup,
    sessionTime,
  ];
  const forbidden = [...markers, install.workRoot, install.captureRoot];
  const scrubbed = (
    bytes: string | Buffer,
    stage: string,
    allowed: readonly string[] = [],
  ) => {
    assert.ok(
      forbidden.every(
        (marker) => allowed.includes(marker) || !bytes.includes(marker),
      ),
      `${stage}: prohibited data`,
    );
  };
  const put = (relative: string, data: string | Buffer) =>
    writeFileSync(join(work, relative), data, { mode: 0o600, flag: "wx" });

  const archive = spawnSync("tar", ["-tzf", install.tarball], {
    env: install.env,
    encoding: "utf8",
  });
  assert.equal(archive.status, 0, "cannot list packed archive");
  scrubbed(archive.stdout, "archive names");
  scrubbed(archive.stderr, "archive diagnostics");
  const members = archive.stdout.trimEnd().split("\n");
  const packed = new Set(members);
  assert.ok(
    packed.size === members.length &&
      packed.size === install.allowedMembers.size &&
      [...install.allowedMembers].every((path) =>
        packed.has(`package/${path}`),
      ),
    "package archives only the reviewed files",
  );
  const installedMembers = new Set<string>();
  for (const entry of entries(install.packageRoot)) {
    scrubbed(entry, "installed names");
    const path = join(install.packageRoot, entry);
    const stat = lstatSync(path);
    if (stat.isFile()) {
      scrubbed(readFileSync(path), "installed bytes");
      installedMembers.add(entry);
    } else {
      assert.ok(stat.isDirectory(), "package contains a link or special file");
    }
  }
  assert.ok(
    installedMembers.size === install.allowedMembers.size &&
      [...installedMembers].every((path) => install.allowedMembers.has(path)),
    "installed file inventory changed",
  );
  const installedBefore = snapshot(install.packageRoot);

  const input = `${filename}.json`;
  const sourceFile = `${filename}.ts`;
  const sourceText = `const inert = ${JSON.stringify(source)};\n`;
  const policy = "policy.json";
  const environment = "audit-environment.json";
  put(policy, readFileSync(install.policy));
  put(
    environment,
    readFileSync(join(install.packageRoot, "dist/examples", environment)),
  );
  put(sourceFile, sourceText);
  const invalidSettings = filename + "-settings.json";
  put(
    invalidSettings,
    JSON.stringify({
      kind: "doctor-settings",
      profile: "keycloak",
      schemaVersion: "1.0",
      [name]: source,
    }),
  );
  const doctorSql = filename + ".sql";
  put(
    doctorSql,
    "-- " +
      source +
      "\n" +
      readFileSync(
        join(install.packageRoot, "dist/examples/doctor/after.sql.txt"),
        "utf8",
      ),
  );
  put(
    input,
    JSON.stringify({
      ...inventory,
      accounts: inventory.accounts.map((row) =>
        row.account === "K" ? { ...row, cohort: rareGroup } : row,
      ),
      sessions: [
        {
          rp: "demo",
          account: "K",
          authority: "K-source-1",
          count: 1,
          since: `${sessionTime}Z`,
          until: null,
          incidentExposure: "unknown",
          evidence: [],
        },
      ],
    })
      .replaceAll('"K"', JSON.stringify(account))
      .replaceAll('"K-source-1"', JSON.stringify(credential)),
  );
  const header = JSON.stringify({
    kind: inventory.kind,
    schemaVersion: inventory.schemaVersion,
    snapshot: inventory.snapshot,
  });
  put(
    "malformed.ndjson",
    `${header}\n{"table":"accounts","row":{"name":${JSON.stringify(name)},\n`,
  );
  const sentinel = join(install.workRoot, "sentinel.json");
  writeFileSync(sentinel, readFileSync(join(work, input)), {
    mode: 0o600,
    flag: "wx",
  });
  symlinkSync(sentinel, join(work, "alias.json"));

  const model = inventory.accounts[0];
  assert(model !== undefined);
  put(
    "crash.ndjson",
    [
      JSON.stringify({
        kind: inventory.kind,
        schemaVersion: inventory.schemaVersion,
        snapshot: { ...inventory.snapshot, accountUniverse: 2 },
      }),
      ...[account, "crash-control-b"].map((id) =>
        JSON.stringify({ table: "accounts", row: { ...model, account: id } }),
      ),
      "",
    ].join("\n"),
  );
  const crashHook = `import { subscribe } from 'node:diagnostics_channel';
let inserted = 0;
subscribe('sqlite.db.query', ({sql}) => {
  if (sql.trimStart().startsWith('INSERT INTO records') && ++inserted === 2)
    process.kill(process.pid, 'SIGKILL');
});`;
  put(
    "limits.json",
    JSON.stringify({
      kind: "limits",
      schemaVersion: "1.0",
      maxOutputBytes: 64,
    }),
  );

  let cases = 0;
  let rejected = 0;
  let interrupted = 0;
  let crashed = 0;
  const run = (
    stage: string,
    args: readonly string[],
    options: {
      readonly status?: 0 | 2 | 3 | 130 | "killed";
      readonly out?: string;
      readonly detail?: boolean;
      readonly tree?: boolean;
      readonly preload?: string;
    } = {},
  ) => {
    const { status = 0, out, detail = false, tree = false, preload } = options;
    const killed = status === "killed";
    const before = snapshot(install.workRoot, killed ? ["tmp"] : []);
    const capture = (suffix: string) =>
      join(install.captureRoot, `${stage}.${suffix}`);
    const stdoutPath = capture("stdout");
    const stderrPath = capture("stderr");
    const tracePath = capture("trace");
    for (const path of [stdoutPath, stderrPath, tracePath])
      writeFileSync(path, "", { mode: 0o600, flag: "wx" });
    const stdout = openSync(stdoutPath, "w");
    const stderr = openSync(stderrPath, "w");
    try {
      const result = spawnSync(
        "strace",
        [
          ...install.traceArgs,
          "-o",
          tracePath,
          ...fence,
          process.execPath,
          ...(preload === undefined ? [] : ["--import", preload]),
          install.installed,
          ...args,
          ...(out === undefined ? [] : ["--out", out]),
        ],
        {
          cwd: work,
          env: {
            ...install.env,
            HOME: temp,
            TMPDIR: temp,
            TEMP: temp,
            TMP: temp,
          },
          stdio: ["ignore", stdout, stderr],
          timeout: 10_000,
        },
      );
      assert.ok(
        !result.error && result.signal === (killed ? "SIGKILL" : null),
        `${stage}: process failure`,
      );
      assert.equal(
        result.status,
        killed ? null : status,
        `${stage}: unexpected exit`,
      );
    } finally {
      closeSync(stderr);
      closeSync(stdout);
    }
    const trace = readFileSync(tracePath);
    const output = readFileSync(stdoutPath, "utf8");
    const diagnostic = readFileSync(stderrPath, "utf8");
    assert.equal(trace.length, 0, `${stage}: unexpected network syscall`);
    scrubbed(output, `${stage} stdout`);
    scrubbed(diagnostic, `${stage} stderr`);
    cases++;
    if (killed) {
      assert.ok(
        output === "" && diagnostic === "",
        "Crash emitted process output",
      );
      const staged = readdirSync(outputDirectory).filter((name) =>
        /^\.latchmap-[A-Za-z0-9]{6}$/u.test(name),
      );
      const [entry] = staged;
      assert(staged.length === 1 && entry !== undefined);
      const stagedDirectory = join(outputDirectory, entry);
      const stageFiles = readdirSync(stagedDirectory);
      assert.ok(
        stageFiles.length === 1 && stageFiles[0] === "body",
        "Unexpected output staging residue",
      );
      const stagedStat = lstatSync(stagedDirectory);
      assert.ok(
        stagedStat.isDirectory() &&
          (stagedStat.mode & 0o777) === 0o700 &&
          stagedStat.uid === process.getuid?.(),
      );
      const body = lstatSync(join(stagedDirectory, "body"));
      assert.ok(
        body.isFile() &&
          (body.mode & 0o777) === 0o600 &&
          body.uid === stagedStat.uid &&
          body.size === 0,
      );
      assert.ok(
        snapshot(install.workRoot, ["tmp", join("input", "out", entry)]) ===
          before,
        "Crash changed input or published a result",
      );
      const remaining = readdirSync(temp);
      assert.equal(
        remaining.length,
        1,
        "Crash did not reach private import scratch",
      );
      const [scratch] = remaining;
      assert(
        typeof scratch === "string" && scratch.startsWith(".latchmap-import-"),
      );
      const directory = join(temp, scratch);
      const importStat = lstatSync(directory);
      assert.ok(
        importStat.isDirectory() &&
          (importStat.mode & 0o777) === 0o700 &&
          importStat.uid === process.getuid?.(),
      );
      const importFiles = readdirSync(directory);
      assert.ok(
        importFiles.includes("inventory.sqlite") &&
          importFiles.every(
            (name) =>
              name === "inventory.sqlite" ||
              name === "inventory.sqlite-journal",
          ),
        "Unexpected SQLite scratch residue",
      );
      for (const name of importFiles) {
        const file = lstatSync(join(directory, name));
        assert.ok(
          file.isFile() &&
            (file.mode & 0o777) === 0o600 &&
            file.uid === importStat.uid,
        );
      }
      crashed++;
      return diagnostic;
    }
    if (status !== 0) {
      assert.ok(output.length === 0, `${stage}: failure wrote to stdout`);
      matches(
        json(diagnostic, stage),
        { disposition: { execution: "failed" } },
        stage,
      );
      assert.ok(
        snapshot(install.workRoot) === before,
        `${stage}: rejected operation changed files`,
      );
      if (status === 130) interrupted++;
      else rejected++;
      return diagnostic;
    }
    assert.ok(diagnostic.length === 0, `${stage}: unexpected diagnostic`);
    if (out === undefined) {
      assert.ok(
        snapshot(install.workRoot) === before,
        `${stage}: stdout operation changed files`,
      );
      return output;
    }
    assert.ok(
      output.length === 0,
      `${stage}: published output also went to stdout`,
    );
    assert.ok(
      snapshot(install.workRoot, [join("input", out)]) === before,
      `${stage}: changed files outside output`,
    );
    const path = join(work, out);
    const stat = lstatSync(path);
    if (tree) {
      assert.ok(
        stat.isDirectory() &&
          (stat.mode & 0o777) === 0o700 &&
          stat.uid === process.getuid?.(),
        `${stage}: output directory is not private`,
      );
      for (const entry of entries(path)) {
        const item = join(path, entry);
        const child = lstatSync(item);
        assert.ok(child.uid === stat.uid, `${stage}: unexpected example owner`);
        if (child.isDirectory()) assert.equal(child.mode & 0o777, 0o700);
        else {
          assert.ok(child.isFile(), `${stage}: example is not a regular file`);
          assert.equal(child.mode & 0o777, 0o600);
          scrubbed(readFileSync(item), stage);
        }
      }
      return readFileSync(join(path, "SHA256SUMS"), "utf8");
    }
    assert.ok(
      stat.isFile() &&
        (stat.mode & 0o777) === 0o600 &&
        stat.uid === process.getuid?.(),
      `${stage}: output is not owner-only`,
    );
    const text = readFileSync(path, "utf8");
    scrubbed(text, stage, detail ? [account, credential] : []);
    return text;
  };

  const examplesIndex = run("examples", ["examples"], {
    out: "out/examples",
    tree: true,
  });
  assert.equal(
    examplesIndex,
    readFileSync(join(install.packageRoot, "dist/examples/SHA256SUMS"), "utf8"),
  );

  // Use only the files copied by this installation, under the same network and write checks.
  for (const [policyName, refused, certain, remaining, buckets] of [
    ["es256-only", [-7], 1, 6, { T: 1, O: 5, R: 0, N: 2, U: 0 }],
    ["nist-2028", [-19, -9, -8, -7], 5, 2, { T: 1, O: 1, R: 2, N: 3, U: 1 }],
  ] as const) {
    const bundle = `out/${policyName}.json`;
    const result = run(
      policyName,
      [
        "assess",
        "--inventory",
        "out/examples/orchard.json",
        "--policy",
        `out/examples/${policyName}.json`,
        "--reference-time",
        "2027-10-16T12:00:00Z",
        "--bundle",
      ],
      { out: bundle },
    );
    matches(
      json(result, policyName),
      {
        payload: {
          report: {
            cutoff: {
              kind: "planned",
              at: "2028-01-01T00:00:00.000Z",
              refused,
            },
            current: { direct: { yes: 7 } },
            retireNow: { direct: { yes: remaining }, buckets },
            loss: { certain, possible: 0, alreadyWithoutDirect: 1 },
          },
        },
      },
      policyName,
    );
  }
  const orchardHtml = run(
    "orchard-html",
    ["report", "--input", "out/nist-2028.json", "--format", "html"],
    { out: "out/orchard.html" },
  );
  assert.match(orchardHtml, /5 accounts would lose direct sign-in/u);
  assert.ok(
    orchardHtml.includes(
      "Ed25519 (-19), ESP256, EdDSA (WebAuthn Ed25519, -8), ES256 sign-ins on 1 January 2028",
    ),
  );
  assert.doesNotMatch(
    orchardHtml,
    /Aster|Birch|Cedar|Dogwood|Elm|Fir|Grove|Hazel/u,
  );

  const assess = ["assess", "--inventory", input, "--policy", policy];
  const savedName = "out/private-aggregate.json";
  const saved = json(
    run("aggregate", [...assess, "--bundle"], { out: savedName }),
    "aggregate",
  );
  matches(
    saved,
    {
      disposition: { execution: "complete" },
      payload: {
        report: {
          scope: { rp: "demo" },
          population: {
            included: 12,
            declared: 12,
            omitted: 0,
            coverage: "complete",
          },
          current: { direct: { yes: 10 } },
          retireNow: {
            buckets: { T: 3, O: 3, R: 2, N: 2, U: 2 },
            direct: { yes: 6 },
          },
          loss: { certain: 4 },
        },
      },
    },
    "aggregate",
  );

  const privateName = "out/detail.json";
  const detailArgs = [...assess, "--rp", "demo", "--explain-account", account];
  const detail = json(
    run("detail", detailArgs, { out: privateName, detail: true }),
    "detail",
  );
  assert.ok(
    typeof detail === "object" &&
      detail !== null &&
      "account" in detail &&
      detail.account === account &&
      "current" in detail &&
      "retireNow" in detail,
    "detail: wrong account",
  );
  function redactSubjects(view: unknown) {
    assert.ok(
      typeof view === "object" &&
        view !== null &&
        "paths" in view &&
        Array.isArray(view.paths),
      "detail: missing path records",
    );
    return {
      ...view,
      paths: view.paths.map((path: unknown) =>
        typeof path === "object" &&
        path !== null &&
        "subject" in path &&
        path.subject === credential
          ? { ...path, subject: null }
          : path,
      ),
    };
  }
  scrubbed(
    JSON.stringify({
      ...detail,
      account: null,
      current: redactSubjects(detail.current),
      retireNow: redactSubjects(detail.retireNow),
    }),
    "detail outside scoped aliases",
  );
  matches(
    detail,
    {
      basis: "private-account-explanation",
      rp: "demo",
      current: { bucket: "O" },
    },
    "detail",
  );
  run("detail-bundle", [...detailArgs, "--bundle"], {
    status: 2,
    out: "out/rejected.json",
  });
  run(
    "detail-share",
    ["report", "--input", privateName, "--format", "html", "--share"],
    { status: 2, out: "out/rejected.html" },
  );

  const html = ["report", "--input", savedName, "--format", "html"];
  const privateHtml = run("private-html", html, { out: "out/private.html" });
  assert.ok(
    /\b6 of 12\b/u.test(privateHtml),
    "private HTML: aggregate counts missing",
  );
  const shared = run("share", [...html, "--share"], { out: "out/share.html" });
  assert.ok(
    shared.includes("default-src 'none'") &&
      !/<table|<svg|<pre|2027-|\b6 of 12\b/u.test(shared),
    "share HTML: private breakdown exposed or offline policy missing",
  );
  assert.ok(
    typeof saved === "object" &&
      saved !== null &&
      "payloadDigest" in saved &&
      typeof saved.payloadDigest === "string",
    "aggregate: missing digest",
  );
  assert.ok(
    !shared.includes(saved.payloadDigest) &&
      !shared.includes(digest(readFileSync(join(work, input)))),
    "share HTML: input or aggregate digest exposed",
  );

  const compare = ["compare", "--before", savedName, "--after"];
  matches(
    json(run("compare", [...compare, savedName]), "compare"),
    {
      kind: "comparison",
      payload: {
        comparability: { kind: "same-population", accounts: true },
        deltas: { directLossUpper: 0 },
      },
    },
    "compare",
  );
  put("downgraded.json", JSON.stringify({ ...saved, schemaVersion: "0.9" }));
  put(
    "tampered.json",
    JSON.stringify({ ...saved, payloadDigest: "0".repeat(64) }),
  );
  const rejectedWith = (
    stage: string,
    args: readonly string[],
    code: string,
    out = "out/rejected.json",
  ) =>
    matches(json(run(stage, args, { status: 2, out }), stage), { code }, stage);
  rejectedWith(
    "downgrade",
    [...compare, "downgraded.json"],
    "UNSUPPORTED_VERSION",
  );
  rejectedWith(
    "tamper",
    ["report", "--input", "tampered.json"],
    "RESULT_DIGEST_MISMATCH",
    savedName,
  );
  const assessInput = (path: string) => [
    "assess",
    "--inventory",
    path,
    "--policy",
    policy,
  ];
  rejectedWith("malformed", assessInput("malformed.ndjson"), "INVALID_JSON");
  rejectedWith("traversal", assessInput("../sentinel.json"), "invalid-path");
  rejectedWith("symlink", assessInput("alias.json"), "invalid-path");
  matches(
    json(
      run("interrupt", assess, {
        out: "out/interrupted.json",
        status: 130,
        preload: install.interrupt,
      }),
      "interrupt",
    ),
    { code: "interrupted" },
    "interrupt",
  );
  matches(
    json(
      run("execution-fault", [...assess, "--limits", "limits.json"], {
        out: "out/fault.json",
        status: 3,
      }),
      "execution-fault",
    ),
    { code: "output-byte-limit" },
    "execution-fault",
  );
  run("crash", ["normalize", "--input", "crash.ndjson"], {
    out: "out/crashed.ndjson",
    status: "killed",
    preload: `data:text/javascript,${encodeURIComponent(crashHook)}`,
  });

  matches(
    json(
      run("audit", [
        "audit",
        "--environment",
        environment,
        "--source",
        `example-code=${sourceFile}`,
      ]),
      "audit",
    ),
    {
      command: "audit",
      sources: [
        {
          id: "example-code",
          state: "inspected",
          bytes: Buffer.byteLength(sourceText),
          sha256: digest(sourceText),
        },
        { id: "example-ddl", state: "not-selected" },
      ],
    },
    "audit",
  );
  const selectedDoctor = [
    "doctor",
    "--source",
    "auth=" + sourceFile,
    "--source",
    "db=" + doctorSql,
    "--require",
    "event-link",
  ];
  matches(
    json(run("doctor", selectedDoctor, { out: "out/doctor.json" }), "doctor"),
    {
      kind: "doctor-result",
      mode: "selected",
      runtime: "unverified",
      gate: { status: "passed" },
    },
    "doctor",
  );
  run("doctor-detail", [...selectedDoctor, "--format", "terminal", "--detail"]);
  matches(
    json(
      run(
        "doctor-settings",
        ["doctor", "--profile", "keycloak", "--settings", invalidSettings],
        { status: 2, out: "out/invalid.json" },
      ),
      "doctor-settings",
    ),
    { code: "DOCTOR_SETTINGS" },
    "doctor-settings",
  );
  // A full inventory hits the byte limit before the settings decoder.
  matches(
    json(
      run(
        "doctor-oversize",
        ["doctor", "--profile", "keycloak", "--settings", input],
        { status: 3 },
      ),
      "doctor-oversize",
    ),
    { code: "input-byte-limit" },
    "doctor-oversize",
  );
  assert.ok(
    snapshot(install.packageRoot) === installedBefore,
    "installed package changed",
  );

  return {
    canaries: markers.length,
    cases,
    rejected,
    interrupted,
    crashed,
    writeBoundary: install.fence ? "enforced" : "not-run",
    archiveMembers: members.length,
    installedFiles: installedMembers.size,
    unexpectedNetworkSyscalls: 0,
    ownedTreeChangesOutsideOutputs: 0,
  };
}
