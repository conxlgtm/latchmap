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
const packageDirectory = resolve(import.meta.dirname, "../packages/cli");

function npmEntry() {
  const bin = dirname(process.execPath);
  const bundled = resolve(
    bin,
    process.platform === "win32" ? "node_modules" : "../lib/node_modules",
    "npm/bin/npm-cli.js",
  );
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
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    PATHEXT: process.env.PATHEXT,
    HOME: scratch,
    USERPROFILE: scratch,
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
    return execFileSync(process.execPath, [npm, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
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
        symlinkSync(child, join(directory, "linked"), "junction");
        validate("linked/input.json");
      });
      return hash("sha256", canonicalJson({ builtIn, aliases, normalized }));
    },
  );
}

function privateFile(path: string) {
  if (process.platform === "win32") {
    // Mode bits do not establish a Windows ACL.
    execFileSync(
      "pwsh",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference = 'Stop'; $file = Get-Acl -LiteralPath $env:LATCHMAP_PROBE_FILE; " +
          "$sid = [System.Security.Principal.SecurityIdentifier]; " +
          "$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
          "$rules = $file.GetAccessRules($true, $true, $sid); " +
          "if (!$file.AreAccessRulesProtected -or $file.GetOwner($sid).Value -ne $owner -or !$rules -or " +
          "($rules | Where-Object { $_.IdentityReference.Value -ne $owner -or $_.AccessControlType -ne 'Allow' })) { exit 1 }",
      ],
      {
        env: { ...process.env, LATCHMAP_PROBE_FILE: path },
        stdio: "ignore",
        timeout: 15_000,
      },
    );
    return;
  }
  if (process.platform === "darwin") {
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
    result.status === 0 ? result.stdout : result.stderr,
  );
  assert(data !== null && typeof data === "object" && !Array.isArray(data));
  return data;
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
  const readOnly = ["--permission", "--allow-fs-read=*"];
  const options = {
    cwd: directory,
    env: npm.env,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  } as const;
  const cli: RunCli = (args, expected, restrict) => {
    const result = spawnSync(
      process.execPath,
      [...(restrict ? readOnly : []), main, ...args],
      options,
    );
    assert.equal(result.status, expected);
    if (result.status !== 0) assert.equal(result.stdout, "");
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
    execFileSync(
      process.execPath,
      [
        ...readOnly,
        "--eval",
        "if (process.permission.has('net')) process.exit(1)",
      ],
      options,
    );
  });
  return use(cli, directory, join(dist, "examples"));
}
