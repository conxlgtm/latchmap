import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  checkReleaseBenchmark,
  checkScheduledBenchmark,
} from "./release-benchmark.ts";
import {
  collectReleaseReceipts,
  readReleaseJson,
  receiptSuffix,
} from "./release-evidence-files.ts";
import {
  checkReleaseLabOutput,
  releaseLabPlan,
  requireReleaseLabPlatform,
} from "./release-lab.ts";
import {
  isReleaseLane,
  releaseBoundaryTools,
  RELEASE_MATRIX,
} from "./release-matrix.ts";
import type { ReleaseLane } from "./release-matrix.ts";
import {
  packageSha256,
  packRelease,
  probeInstalledCli,
} from "./release-package.ts";
import type { ReleaseStep } from "./release-package.ts";
import { verifyRelease } from "./release-receipts.ts";
import type { ReleaseReceipt } from "./release-receipts.ts";
import { isWorkspaceEvidence, workspacePassed } from "./release-workspace.ts";
import type { WorkspaceEvidence } from "./release-workspace.ts";

const root = resolve(import.meta.dirname, "..");
const lockDigest = (source = root) =>
  hash("sha256", readFileSync(join(source, "pnpm-lock.yaml")));
const timestamp = () => new Date().toISOString();

function command(file: string, args: readonly string[], env = process.env) {
  const result = spawnSync(file, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 12 * 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, 0);
  return result.stdout.trimEnd();
}

function checkout(revision: string, source = root) {
  const git = (args: readonly string[]) =>
    command("git", ["-C", source, ...args]);
  assert.equal(git(["rev-parse", "--show-toplevel"]), source);
  assert.equal(git(["rev-parse", "HEAD"]), revision);
  assert.equal(
    git([
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "--untracked-files=normal",
    ]),
    "",
  );
}

function evidenceSource() {
  const path = process.env.LATCHMAP_EVIDENCE_SOURCE;
  if (path === undefined) return root;
  assert(isAbsolute(path));
  return realpathSync(path);
}

function cliVersion(source: string): string {
  const manifest = readReleaseJson(join(source, "packages/cli/package.json"));
  assert(
    manifest !== null &&
      typeof manifest === "object" &&
      "version" in manifest &&
      typeof manifest.version === "string",
  );
  return manifest.version;
}

function expectedDigest(variable: string) {
  const value = process.env[variable];
  assert(value !== undefined && /^[a-f0-9]{64}$/u.test(value));
  return value;
}

function boundaryVersion(tool: "strace" | "setpriv", version: string): string {
  const header = command(tool, ["--version"], {
    ...process.env,
    LC_ALL: "C",
  }).split("\n", 1)[0];
  assert.equal(
    header,
    tool === "strace"
      ? `strace -- version ${version}`
      : `setpriv from util-linux ${version}`,
  );
  return version;
}

function packedProbe(tarball: string, sha256: string, fence: boolean) {
  const raw = command(process.execPath, [
    "tools/check-cli-install.ts",
    ...(fence ? ["--write-boundary"] : []),
    "--tarball",
    tarball,
  ]);
  const observed: unknown = JSON.parse(raw);
  assert.partialDeepStrictEqual(observed, {
    probe: "offline-cli-install",
    tarballSha256: sha256,
    packedPrivacy: { writeBoundary: fence ? "enforced" : "not-run" },
  });
}

function workspace(
  step: ReleaseStep,
  lane: "workspace" | "workspace-full",
  record: (evidence: WorkspaceEvidence) => void,
) {
  using scratch = mkdtempDisposableSync(
    join(tmpdir(), "latchmap-release-checks-"),
  );
  const counts = join(scratch.path, "vitest.json");
  step(
    lane === "workspace-full"
      ? "release-generated-histories"
      : "fast-workspace",
    () => {
      let evidence: WorkspaceEvidence | undefined;
      try {
        command("pnpm", ["check"], {
          ...process.env,
          CI: "true",
          LATCHMAP_TEST_COUNTS: counts,
          LATCHMAP_RELEASE_HISTORIES: lane === "workspace-full" ? "1" : "0",
        });
      } finally {
        if (existsSync(counts)) {
          const observed = readReleaseJson(counts);
          if (isWorkspaceEvidence(observed)) {
            evidence = observed;
            record(observed);
          }
        }
      }
      assert(
        evidence !== undefined &&
          workspacePassed(evidence, RELEASE_MATRIX.histories[lane]),
      );
    },
  );
  step("secret-scan", () => {
    const config = join(scratch.path, "gitleaks.toml");
    writeFileSync(config, "[extend]\nuseDefault = true\n", { mode: 0o600 });
    assert.equal(command("gitleaks", ["version"]), "8.30.1");
    command("gitleaks", [
      "git",
      "--no-banner",
      "--redact",
      "--log-level=error",
      "--ignore-gitleaks-allow",
      "--gitleaks-ignore-path",
      scratch.path,
      "--config",
      config,
      "--log-opts=--full-history -m HEAD",
      root,
    ]);
  });
}

function run(
  lane: ReleaseLane,
  revision: string,
  batch: string,
  dir: string,
  benchmark?: string,
) {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const destination = join(dir, `${lane}${receiptSuffix}`);
  assert(!existsSync(destination));
  using scratch = mkdtempDisposableSync(join(dir, ".receipt-"));
  const tarball = join(dir, "release.tgz");
  const startedAt = timestamp();
  const source = lane === "performance" ? evidenceSource() : root;
  const lockSha256 = lockDigest(source);
  const counts = { passed: 0, failed: 0, skipped: 0, inconclusive: 0 };
  const artifacts: ReleaseReceipt["artifacts"][number][] = [];
  const seeds: string[] = [];
  let postgres: string | null = null;
  let chromium: string | null = null;
  let strace: string | null = null;
  let setpriv: string | null = null;
  let workspaceEvidence: ReleaseReceipt["evidence"]["workspace"] = null;
  let durableRaces: ReleaseReceipt["evidence"]["durableRaces"] = null;
  let performanceSmoke: ReleaseReceipt["evidence"]["performanceSmoke"] = null;
  let lastStep = "platform-and-revision";
  const step: ReleaseStep = (id, check) => {
    lastStep = id;
    const value = check();
    counts.passed++;
    return value;
  };
  try {
    const platform = RELEASE_MATRIX.lanes[lane];
    assert.equal(process.platform, platform.platform);
    assert.equal(process.arch, platform.arch);
    assert.equal(process.versions.node, RELEASE_MATRIX.node);
    checkout(revision, source);
    lastStep = "boundary-toolchain";
    const pinned = releaseBoundaryTools(lane);
    if (pinned.strace !== null)
      strace = boundaryVersion("strace", pinned.strace);
    if (pinned.setpriv !== null)
      setpriv = boundaryVersion("setpriv", pinned.setpriv);
    switch (lane) {
      case "workspace":
      case "workspace-full":
        seeds.push(
          "replacement:0x912c8d1f",
          "strict-json:0x43c0ffee",
          "receipts:0x45c0ffee",
        );
        workspace(step, lane, (coverage) => {
          workspaceEvidence = coverage;
        });
        break;
      case "pack": {
        step("frozen-build", () => command("pnpm", ["build"]));
        step("offline-adapter-compatibility", () =>
          command(process.execPath, [
            "packages/adapters/test/compat/offline.ts",
          ]),
        );
        const sha256 = packRelease(tarball, step);
        step("installed-package-boundary", () =>
          packedProbe(tarball, sha256, false),
        );
        artifacts.push({ role: "package", sha256 });
        break;
      }
      case "pack-strict": {
        const sha256 = step("approved-package", () => {
          const digest = packageSha256(tarball);
          assert.equal(digest, expectedDigest("LATCHMAP_PACKAGE_SHA256"));
          return digest;
        });
        step("strict-packed-privacy", () => packedProbe(tarball, sha256, true));
        artifacts.push({ role: "package", sha256 });
        break;
      }
      case "cli-linux-x64":
      case "cli-darwin-arm64": {
        const sha256 = step("approved-package", () =>
          expectedDigest("LATCHMAP_PACKAGE_SHA256"),
        );
        const semantic = probeInstalledCli(tarball, sha256, step);
        if (lane !== "cli-linux-x64") {
          step("semantic-parity", () =>
            assert.equal(semantic, expectedDigest("LATCHMAP_SEMANTIC_SHA256")),
          );
        }
        artifacts.push(
          { role: "package", sha256 },
          { role: "semantic", sha256: semantic },
        );
        break;
      }
      case "lab-smoke":
      case "lab-full-1":
      case "lab-full-2":
      case "lab-full-3": {
        lastStep = "lab-isolation";
        requireReleaseLabPlatform(lane);
        const browserCache = process.env.PLAYWRIGHT_BROWSERS_PATH;
        assert(browserCache !== undefined && isAbsolute(browserCache));
        // Chromium needs a writable home even with a separate temporary profile.
        using home = mkdtempDisposableSync(
          join(tmpdir(), "latchmap-release-lab-"),
        );
        const env = {
          PATH: process.env.PATH,
          HOME: home.path,
          PG17_BINDIR: process.env.PG17_BINDIR,
          PLAYWRIGHT_BROWSERS_PATH: browserCache,
        };
        for (const probe of releaseLabPlan(lane)) {
          step(probe.id, () => {
            const versions = checkReleaseLabOutput(
              probe,
              command(process.execPath, [probe.file, ...probe.args], env),
            );
            if (versions.postgres !== undefined) postgres = versions.postgres;
            if (versions.durableRaces !== undefined)
              durableRaces = versions.durableRaces;
            if (versions.chromium !== undefined) {
              if (chromium !== null) assert.equal(versions.chromium, chromium);
              chromium = versions.chromium;
            }
          });
        }
        assert(postgres !== null && chromium !== null);
        assert(lane === "lab-smoke" || durableRaces !== null);
        break;
      }
      case "dependency-audit":
        step("locked-dependency-audit", () => {
          using audit = mkdtempDisposableSync(
            join(tmpdir(), "latchmap-dependency-audit-"),
          );
          const config = join(audit.path, "empty.npmrc");
          writeFileSync(config, "", { mode: 0o600 });
          command(
            "pnpm",
            [
              "audit",
              "--audit-level",
              "low",
              "--json",
              "--registry",
              "https://registry.npmjs.org",
            ],
            {
              PATH: process.env.PATH,
              HOME: audit.path,
              XDG_CONFIG_HOME: audit.path,
              npm_config_userconfig: config,
            },
          );
        });
        break;
      case "docs":
        step("guide-markdown", () => command("pnpm", ["lint:markdown"]));
        step("schema-examples", () => command("pnpm", ["check:schemas"]));
        step("installed-guide-examples", () =>
          packedProbe(
            tarball,
            expectedDigest("LATCHMAP_PACKAGE_SHA256"),
            false,
          ),
        );
        break;
      case "performance-smoke":
        seeds.push("pml-control-1", "pml-mixed-1");
        performanceSmoke = step("bounded-benchmark", () => {
          using temporary = mkdtempDisposableSync(
            join("/benchmark-scratch", "latchmap-release-scale-"),
          );
          const results = join(temporary.path, "run");
          command("python3", [
            "tools/scale-benchmark.py",
            results,
            "--revision",
            revision,
            "--smoke",
            "--require-reference",
          ]);
          return checkScheduledBenchmark(
            join(results, "runs.ndjson"),
            revision,
            Date.now(),
          );
        });
        break;
      case "performance": {
        seeds.push("pml-control-1", "pml-mixed-1");
        const sha256 = step("full-benchmark-dossier", () => {
          assert(benchmark !== undefined);
          return checkReleaseBenchmark(
            benchmark,
            revision,
            Date.now(),
            cliVersion(source),
          );
        });
        artifacts.push({ role: "benchmark", sha256 });
        break;
      }
    }
    lastStep = "source-unchanged";
    checkout(revision, source);
    assert.equal(lockDigest(source), lockSha256);
  } catch {
    counts.failed++;
    console.error(JSON.stringify({ lane, step: lastStep, status: "failed" }));
  }
  const receipt: ReleaseReceipt = {
    kind: "release-receipt",
    schemaVersion: RELEASE_MATRIX.schemaVersion,
    lane,
    revision,
    batch,
    lockSha256,
    startedAt,
    endedAt: timestamp(),
    counts,
    evidence: { workspace: workspaceEvidence, durableRaces, performanceSmoke },
    status: counts.failed > 0 ? "failed" : "passed",
    seeds,
    artifacts,
    environment: {
      platform: process.platform,
      arch: process.arch,
      osRelease: release(),
      node: process.versions.node,
      postgres,
      chromium,
      strace,
      setpriv,
    },
  };
  const candidate = join(scratch.path, "receipt.json");
  writeFileSync(candidate, `${JSON.stringify(receipt)}\n`, {
    mode: 0o600,
    flush: true,
    flag: "wx",
  });
  linkSync(candidate, destination);
  console.log(JSON.stringify(receipt));
  return receipt.status === "passed" ? 0 : 1;
}

function main() {
  const [operation, subject, revision, batch, directory, benchmark, ...extra] =
    process.argv.slice(2);
  assert(revision && /^[0-9a-f]{40}$/u.test(revision));
  assert(batch && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(batch));
  assert(directory && extra.length === 0);
  const dir = resolve(directory);
  if (operation === "run" && isReleaseLane(subject)) {
    assert((subject === "performance") === (benchmark !== undefined));
    return run(subject, revision, batch, dir, benchmark);
  }
  if (operation === "index" && subject === "receipts") {
    assert(benchmark === undefined);
    const inputs = collectReleaseReceipts(dir, { revision, batch });
    if (!inputs.ok) {
      console.log(JSON.stringify(inputs));
      return 1;
    }
    process.stdout.write(inputs.index);
    return 0;
  }
  assert(
    operation === "verify" &&
      (subject === "merge" ||
        subject === "candidate" ||
        subject === "scheduled"),
  );
  assert((subject === "candidate") === (benchmark !== undefined));
  const source = subject === "candidate" ? evidenceSource() : root;
  checkout(revision, source);
  const inputs = collectReleaseReceipts(dir);
  if (!inputs.ok) {
    console.log(JSON.stringify(inputs));
    return 1;
  }
  if (
    subject === "candidate" &&
    hash("sha256", inputs.index) !==
      expectedDigest("LATCHMAP_RECEIPT_INDEX_SHA256")
  ) {
    console.log(
      JSON.stringify({ ok: false, code: "receipt_index_digest_mismatch" }),
    );
    return 1;
  }
  const packageDigest = expectedDigest("LATCHMAP_PACKAGE_SHA256");
  assert.equal(packageSha256(join(dir, "release.tgz")), packageDigest);
  const expected = {
    revision,
    batch,
    verifiedAt: timestamp(),
    lockSha256: lockDigest(source),
    packageSha256: packageDigest,
    semanticSha256: expectedDigest("LATCHMAP_SEMANTIC_SHA256"),
  };
  const result = verifyRelease(
    inputs.receipts,
    subject === "candidate"
      ? {
          ...expected,
          profile: subject,
          benchmarkSha256: expectedDigest("LATCHMAP_BENCHMARK_SHA256"),
        }
      : { ...expected, profile: subject },
  );
  if (!result.ok) {
    console.log(JSON.stringify(result));
    return 1;
  }
  if (benchmark !== undefined) {
    assert.equal(
      checkReleaseBenchmark(
        benchmark,
        revision,
        Date.now(),
        cliVersion(source),
      ),
      expectedDigest("LATCHMAP_BENCHMARK_SHA256"),
    );
  }
  console.log(JSON.stringify(result));
  return 0;
}

try {
  process.exitCode = main();
} catch {
  console.error(
    JSON.stringify({ status: "failed", code: "release-input-or-io" }),
  );
  process.exitCode = 2;
}
