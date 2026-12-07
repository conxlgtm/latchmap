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

function snapshot(root: string, skip?: string) {
  return digest(
    JSON.stringify(
      [".", ...entries(root)].sort().flatMap((name) => {
        if (name === skip) return [];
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
  readonly archiveMembers: number;
  readonly installedFiles: number;
  readonly unexpectedNetworkSyscalls: number;
  readonly ownedTreeChangesOutsideOutputs: number;
} {
  const work = join(install.workRoot, "input");
  const temp = join(install.workRoot, "tmp");
  mkdirSync(work, { mode: 0o700 });
  mkdirSync(temp, { mode: 0o700 });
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

  let cases = 0;
  let rejected = 0;
  let interrupted = 0;
  const run = (
    stage: string,
    args: readonly string[],
    options: {
      readonly status?: number;
      readonly out?: string;
      readonly detail?: boolean;
      readonly preload?: string;
    } = {},
  ) => {
    const { status = 0, out, detail = false, preload } = options;
    const before = snapshot(install.workRoot);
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
        !result.error && result.signal === null,
        `${stage}: process failure`,
      );
      assert.equal(result.status, status, `${stage}: unexpected exit`);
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
      snapshot(install.workRoot, join("input", out)) === before,
      `${stage}: changed files outside output`,
    );
    const path = join(work, out);
    const stat = lstatSync(path);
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

  const assess = ["assess", "--inventory", input, "--policy", policy];
  const savedName = "private-aggregate.json";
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

  const privateName = "detail.json";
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
    out: "rejected.json",
  });
  run(
    "detail-share",
    ["report", "--input", privateName, "--format", "html", "--share"],
    { status: 2, out: "rejected.html" },
  );

  const html = ["report", "--input", savedName, "--format", "html"];
  const privateHtml = run("private-html", html, { out: "private.html" });
  assert.ok(
    /<strong>6<\/strong><span>of 12 included accounts/u.test(privateHtml),
    "private HTML: aggregate counts missing",
  );
  const shared = run("share", [...html, "--share"], { out: "share.html" });
  assert.ok(
    shared.includes("default-src 'none'") &&
      !/<table|<svg|<pre|2027-|included accounts can still sign in/u.test(
        shared,
      ),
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
    out = "rejected.json",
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
        out: "interrupted.json",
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
  assert.ok(
    snapshot(install.packageRoot) === installedBefore,
    "installed package changed",
  );

  return {
    canaries: markers.length,
    cases,
    rejected,
    interrupted,
    archiveMembers: members.length,
    installedFiles: installedMembers.size,
    unexpectedNetworkSyscalls: 0,
    ownedTreeChangesOutsideOutputs: 0,
  };
}
