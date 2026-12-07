import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import inventory from "../examples/inventory-small.json" with { type: "json" };
import { canonicalJson } from "../packages/adapters/src/contracts/canonical.ts";
import manifest from "../packages/cli/package.json" with { type: "json" };

export type ReleaseStep = <result>(id: string, check: () => result) => result;
const maximumPackBytes = 32 * 1024 * 1024;
const npmVersion = "11.21.3";
const darwin = process.platform === "darwin";
const darwinSandbox = "(version 1) (allow default) (deny network*)";

function runOffline(
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly encoding: "utf8";
    readonly timeout: number;
    readonly maxBuffer: number;
  },
  mode?: "read-only",
) {
  return spawnSync(
    darwin ? "/usr/bin/sandbox-exec" : process.execPath,
    darwin
      ? [
          "-p",
          mode === "read-only"
            ? `${darwinSandbox} (deny file-write*)`
            : darwinSandbox,
          process.execPath,
          ...args,
        ]
      : args,
    { ...options, stdio: ["ignore", "pipe", "pipe"] },
  );
}
const packageDirectory = resolve(import.meta.dirname, "../packages/cli");

function npmEntry() {
  const bin = dirname(process.execPath);
  const bundled = resolve(bin, "../lib/node_modules", "npm/bin/npm-cli.js");
  if (existsSync(bundled)) return bundled;
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const name = join(directory, "npm");
    if (!existsSync(name)) continue;
    const entry = realpathSync(name);
    if (entry.endsWith("npm-cli.js")) return entry;
  }
  throw new Error("pinned-npm-missing");
}

function isolatedNpm(scratch: string) {
  const config = join(scratch, "empty.npmrc");
  writeFileSync(config, "", { mode: 0o600 });
  const env = {
    PATH: process.env.PATH,
    HOME: scratch,
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
    npm_config_userconfig: config,
    npm_config_globalconfig: join(scratch, "global.npmrc"),
    npm_config_update_notifier: "false",
    npm_config_engine_strict: "true",
    npm_config_cache: join(scratch, "cache"),
    npm_config_offline: "true",
  };
  const npm = npmEntry();
  function run(cwd: string, ...args: string[]) {
    const result = runOffline([npm, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 1024 * 1024,
    });
    assert.equal(result.status, 0, "offline npm command failed");
    return result.stdout.trim();
  }
  return { env, run };
}

export function packageSha256(path: string) {
  const file = openSync(path, "r");
  try {
    const stats = fstatSync(file);
    assert(stats.isFile() && stats.size > 0 && stats.size <= maximumPackBytes);
    const bytes = readFileSync(file);
    assert.equal(bytes.byteLength, stats.size);
    return hash("sha256", bytes);
  } finally {
    closeSync(file);
  }
}

export function packRelease(destination: string, step: ReleaseStep) {
  // A sibling file keeps the final link on the destination filesystem.
  using scratch = mkdtempDisposableSync(join(dirname(destination), ".pack-"));
  const npm = isolatedNpm(scratch.path);
  step("npm-version", () =>
    assert.equal(npm.run(scratch.path, "--version"), npmVersion),
  );
  const filename = step("npm-pack", () => {
    const expected = `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
    const packed = npm.run(
      packageDirectory,
      "pack",
      "--offline",
      "--ignore-scripts",
      "--silent",
      "--pack-destination",
      scratch.path,
    );
    assert.equal(packed, expected);
    return join(scratch.path, expected);
  });
  return step("publish-pack", () => {
    const digest = packageSha256(filename);
    chmodSync(filename, 0o600);
    const file = openSync(filename, "r+");
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    linkSync(filename, destination);
    return digest;
  });
}

export function probeInstalledCli(
  tarball: string,
  expectedPackage: string,
  step: ReleaseStep,
) {
  return usingInstalled(
    tarball,
    expectedPackage,
    step,
    (cli, directory, examples) => {
      copyFileSync(
        join(examples, "cutoff.json"),
        join(directory, "cutoff.json"),
      );
      const args = ["assess", "--policy", "cutoff.json", "--format", "json"];
      const input = {
        ...inventory,
        accounts: [
          { ...inventory.accounts[0], account: "able" },
          { ...inventory.accounts[1], account: "Able" },
        ],
      };
      const lf = `${JSON.stringify(input, null, 2)}\n`;
      writeFileSync(join(directory, "Input LF.json"), lf, {
        mode: 0o600,
        flag: "wx",
      });
      writeFileSync(
        join(directory, "Input CRLF.json"),
        lf.replaceAll("\n", "\r\n"),
        { mode: 0o600, flag: "wx" },
      );

      const builtIn = step("synthetic-assessment", () => {
        const report = json(cli([...args, "--example", "twelve"], 0, true));
        assert.partialDeepStrictEqual(report, {
          kind: "result",
          schemaVersion: "1.0",
          command: "assess",
          population: { included: 12 },
          current: { direct: { yes: 10 } },
          retireNow: { direct: { yes: 6 } },
          loss: { certain: 4 },
        });
        return report;
      });
      const aliases = step("newlines-and-aliases", () => {
        const report = json(
          cli([...args, "--inventory", "Input LF.json"], 0, true),
        );
        assert.deepEqual(
          json(cli([...args, "--inventory", "Input CRLF.json"], 0, true)),
          report,
        );
        assert.partialDeepStrictEqual(report, {
          kind: "result",
          population: { included: 2, declared: 2, omitted: 0 },
          current: { buckets: { T: 0, O: 0, R: 0, N: 2, U: 0 } },
        });
        return report;
      });
      const normalized = step("private-normalize", () => {
        const result = cli(
          ["normalize", "--input", "Input LF.json", "--out", "New file.ndjson"],
          0,
          false,
        );
        assert.equal(result.stdout, "");
        const path = join(directory, "New file.ndjson");
        const bytes = readFileSync(path, "utf8");
        assert(bytes.endsWith("\n") && !bytes.includes("\r"));
        const rows = bytes
          .trimEnd()
          .split("\n")
          .slice(1)
          .map((line) => JSON.parse(line) as unknown);
        assert.deepEqual(
          rows.map((row) => {
            assert(
              row !== null &&
                typeof row === "object" &&
                "row" in row &&
                row.row !== null &&
                typeof row.row === "object" &&
                "account" in row.row,
            );
            return row.row.account;
          }),
          ["Able", "able"],
        );
        privateFile(path);
        assert.partialDeepStrictEqual(
          json(
            cli(
              [
                "normalize",
                "--input",
                "Input CRLF.json",
                "--out",
                "New file.ndjson",
              ],
              2,
              false,
            ),
          ),
          { code: "output-exists" },
        );
        assert.equal(readFileSync(path, "utf8"), bytes);
        return bytes;
      });
      step("offline-report-workflows", () => {
        cli(["examples", "--out", "examples"], 0, false);
        assert.partialDeepStrictEqual(
          json(cli([...args, "--inventory", "New file.ndjson"], 0, false)),
          { population: { included: 2, declared: 2 } },
        );
        assert.partialDeepStrictEqual(
          json(
            cli(
              [
                "validate",
                "--input",
                "examples/inventory-csv",
                "--format",
                "json",
              ],
              0,
              false,
            ),
          ),
          { disposition: { execution: "complete" } },
        );
        assert.partialDeepStrictEqual(
          json(
            cli(
              [
                "audit",
                "--environment",
                "examples/audit-environment.json",
                "--format",
                "json",
              ],
              0,
              true,
            ),
          ),
          { command: "audit" },
        );
        for (const [example, at] of [
          ["deadline", "2027-01-03T00:00:00.000Z"],
          ["emergency", "2027-01-01T00:00:00.000Z"],
        ] as const) {
          assert.partialDeepStrictEqual(
            json(
              cli(
                ["simulate", "--example", example, "--format", "json"],
                0,
                true,
              ),
            ),
            { basis: "modeled", accounts: 8, boundary: { at } },
          );
        }
        cli(
          [
            ...args,
            "--example",
            "twelve",
            "--bundle",
            "--out",
            "assessment.json",
          ],
          0,
          false,
        );
        cli(
          [
            "compare",
            "--before",
            "assessment.json",
            "--after",
            "assessment.json",
            "--out",
            "comparison.json",
          ],
          0,
          false,
        );
        const gatePath = "examples/release-gate.json";
        const check = [
          "check",
          "--input",
          "comparison.json",
          "--format",
          "json",
          "--gate",
        ];
        assert.partialDeepStrictEqual(
          json(cli([...check, gatePath], 0, true)),
          {
            disposition: { execution: "complete", gate: "pass" },
          },
        );
        const gate: unknown = JSON.parse(
          readFileSync(join(directory, gatePath), "utf8"),
        );
        assert(
          gate &&
            typeof gate === "object" &&
            "conditions" in gate &&
            Array.isArray(gate.conditions),
        );
        writeFileSync(
          join(directory, "strict-gate.json"),
          JSON.stringify({
            ...gate,
            conditions: gate.conditions.map((condition: unknown) => {
              assert(condition && typeof condition === "object");
              return { ...condition, expected: 4 };
            }),
          }),
          { mode: 0o600, flag: "wx" },
        );
        assert.partialDeepStrictEqual(
          json(cli([...check, "strict-gate.json"], 1, true)),
          {
            disposition: { execution: "complete", gate: "fail" },
            payload: { conditions: [{ reason: "THRESHOLD_NOT_MET" }] },
          },
        );
        const argsHtml = [
          "report",
          "--input",
          "assessment.json",
          "--format",
          "html",
        ];
        assert.match(
          cli(argsHtml, 0, true).stdout,
          /<strong>6<\/strong><span>of 12 included accounts/u,
        );
        assert.doesNotMatch(
          cli([...argsHtml, "--share"], 0, true).stdout,
          /<script|<table|<svg|<pre|2027-/u,
        );
        privateFile(join(directory, "assessment.json"));
      });
      if (darwin) {
        step("darwin-enforced-ownership", () =>
          checkDarwinOwnership(directory, cli),
        );
        step("darwin-acl-boundaries", () => {
          execFileSync(
            "/bin/chmod",
            ["+a", "everyone allow read", "Input LF.json"],
            { cwd: directory },
          );
          assert.partialDeepStrictEqual(
            json(cli([...args, "--inventory", "Input LF.json"], 2, true)),
            { code: "non-private-input" },
          );
          mkdirSync(join(directory, "acl-output"), { mode: 0o700 });
          execFileSync(
            "/bin/chmod",
            ["+a", "everyone allow add_file", "acl-output"],
            { cwd: directory },
          );
          assert.partialDeepStrictEqual(
            json(
              cli(
                [
                  ...args,
                  "--example",
                  "twelve",
                  "--out",
                  "acl-output/result.json",
                ],
                2,
                false,
              ),
            ),
            { code: "unsafe-directory" },
          );
          assert.equal(
            existsSync(join(directory, "acl-output/result.json")),
            false,
          );
        });
      }
      step("reject-path-escape", () => {
        const child = join(directory, "child");
        mkdirSync(child, { mode: 0o700 });
        const validate = (input: string) =>
          assert.partialDeepStrictEqual(
            json(
              cli(["validate", "--input", input, "--format", "json"], 2, true),
            ),
            { code: "invalid-path" },
          );
        validate("child/../Input LF.json");
        copyFileSync(
          join(directory, "Input LF.json"),
          join(child, "input.json"),
        );
        symlinkSync(child, join(directory, "linked"), "dir");
        validate("linked/input.json");
      });
      return hash("sha256", canonicalJson({ builtIn, aliases, normalized }));
    },
  );
}

function privateFile(path: string) {
  if (darwin) {
    assert.doesNotMatch(
      execFileSync("/bin/ls", ["-le", path], { encoding: "utf8" }),
      /^\s+\d+:/mu,
    );
  }
  assert.equal(statSync(path).mode & 0o777, 0o600);
}

type CliResult = { stdout: string; stderr: string; status: number };
type RunCli = (
  args: readonly string[],
  expected: number,
  readOnly: boolean,
) => CliResult;
function json(result: CliResult) {
  const data: unknown = JSON.parse(
    result.status < 2 ? result.stdout : result.stderr,
  );
  assert(data !== null && typeof data === "object" && !Array.isArray(data));
  return data;
}

function checkDarwinOwnership(directory: string, cli: RunCli): void {
  const name = "ownership-probe";
  const mount = join(realpathSync(directory), name);
  const image = join(directory, "ownership-probe.sparseimage");
  mkdirSync(mount, { mode: 0o700 });
  const diskImage = (args: readonly string[]) =>
    execFileSync("/usr/bin/hdiutil", args, {
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  diskImage([
    "create",
    "-quiet",
    "-size",
    "128m",
    "-type",
    "SPARSE",
    "-fs",
    "APFS",
    image,
  ]);
  // This image holds only the synthetic probe input. Do not change an existing volume.
  diskImage([
    "attach",
    "-quiet",
    "-owners",
    "off",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    mount,
    image,
  ]);
  try {
    const mounted = execFileSync("/sbin/mount", {
      encoding: "utf8",
      timeout: 5_000,
    });
    const separator = ` on ${mount} (`;
    const entry = mounted.split("\n").find((line) => line.includes(separator));
    const flags = entry
      ?.slice(entry.indexOf(separator) + separator.length, -1)
      .split(", ");
    assert(
      flags?.includes("apfs") && flags.includes("noowners"),
      "ownership control did not mount as requested",
    );
    copyFileSync(
      join(directory, "Input LF.json"),
      join(mount, "inventory.json"),
    );
    for (const [args, readOnly] of [
      [
        ["validate", "--input", `${name}/inventory.json`, "--format", "json"],
        true,
      ],
      [["examples", "--out", `${name}/unsafe-output`], false],
    ] as const) {
      assert.partialDeepStrictEqual(json(cli(args, 3, readOnly)), {
        code: "unsupported-filesystem",
      });
    }
    assert.equal(existsSync(join(mount, "unsafe-output")), false);
  } finally {
    diskImage(["detach", "-quiet", mount]);
  }
}

function usingInstalled<result>(
  tarball: string,
  expectedPackage: string,
  step: ReleaseStep,
  use: (cli: RunCli, directory: string, examples: string) => result,
): result {
  using scratch = mkdtempDisposableSync(
    join(tmpdir(), "latchmap-native-pack-"),
  );
  const directory = join(scratch.path, "consumer");
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(join(directory, "package.json"), '{"private":true}\n', {
    mode: 0o600,
  });
  const npm = isolatedNpm(scratch.path);
  step("install-exact-package", () => {
    assert.equal(packageSha256(tarball), expectedPackage);
    assert.equal(npm.run(scratch.path, "--version"), npmVersion);
    npm.run(
      directory,
      "install",
      "--offline",
      "--ignore-scripts",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      resolve(tarball),
    );
    assert.equal(packageSha256(tarball), expectedPackage);
  });
  const dist = join(directory, "node_modules", manifest.name, "dist");
  const main = join(dist, "main.js");
  const nodeReadOnly = ["--permission", "--allow-fs-read=*"];
  const options = {
    cwd: directory,
    env: npm.env,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  } as const;
  const cli: RunCli = (args, expected, readOnly) => {
    const result = runOffline(
      [...(readOnly && !darwin ? nodeReadOnly : []), main, ...args],
      options,
      readOnly ? "read-only" : undefined,
    );
    assert.equal(result.status, expected);
    if (expected >= 2) assert.equal(result.stdout, "");
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  };
  step("installed-entry", () => {
    assert.equal(cli(["--version"], 0, true).stdout.trim(), manifest.version);
    assert.match(cli(["--help"], 0, true).stdout, /assess/u);
    assert.match(cli(["--help"], 0, true).stdout, /simulate/u);
    if (darwin) {
      const network = runOffline(
        [
          "--input-type=module",
          "--eval",
          "import { createServer } from 'node:net'; " +
            "const server = createServer(); " +
            "server.on('error', ({code}) => { if (code !== 'EPERM' && code !== 'EACCES') process.exitCode = 1; }); " +
            "server.listen(0, '127.0.0.1', () => { server.close(); process.exitCode = 1; });",
        ],
        options,
      );
      assert.equal(network.status, 0, "native offline fence missing");
      const writeProbe = "write-fence-control";
      const deniedWrite = runOffline(
        [
          "--input-type=module",
          "--eval",
          "import { writeFileSync } from 'node:fs'; " +
            "try { writeFileSync(process.argv[1], '', { mode: 0o600, flag: 'wx' }); process.exitCode = 1; } " +
            "catch (e) { if (e?.code !== 'EPERM' && e?.code !== 'EACCES') process.exitCode = 1; }",
          writeProbe,
        ],
        options,
        "read-only",
      );
      assert.equal(deniedWrite.status, 0, "native write fence missing");
      assert.equal(existsSync(join(directory, writeProbe)), false);
      const permission = runOffline(
        [
          ...nodeReadOnly,
          "--allow-fs-write=*",
          "--disable-warning=SecurityWarning",
          "--allow-addons",
          main,
          "examples",
          "--out",
          "unsafe-examples",
        ],
        options,
      );
      assert.equal(permission.status, 3);
      assert.partialDeepStrictEqual(JSON.parse(permission.stderr), {
        code: "unsupported-filesystem",
      });
      assert.equal(existsSync(join(directory, "unsafe-examples")), false);
      return;
    }
    execFileSync(
      process.execPath,
      [
        ...nodeReadOnly,
        "--eval",
        "if (process.permission.has('net')) process.exit(1)",
      ],
      options,
    );
  });
  return use(cli, directory, join(dist, "examples"));
}
