import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  mkdtempDisposableSync,
  writeFileSync,
} from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { RELEASE_MATRIX } from "./release-matrix.ts";
import { probeInstalledCli, type ReleaseStep } from "./release-package.ts";
import type { ReleaseReceipt } from "./release-receipts.ts";

// Bundle this entry with the private kit. It needs only the pinned Node release
// and the exact tarball next to it, not a checkout or registry access.
function main() {
  const directory = import.meta.dirname;
  const lane = "cli-darwin-arm64";
  const platform = RELEASE_MATRIX.lanes[lane];
  assert.equal(process.platform, platform.platform);
  assert.equal(process.arch, platform.arch);
  assert.equal(process.versions.node, RELEASE_MATRIX.node);
  const [
    revision,
    batch,
    lockSha256,
    packageSha256,
    expectedSemantic,
    ...extra
  ] = process.argv.slice(2);
  assert(revision && /^[a-f0-9]{40}$/u.test(revision));
  assert(batch && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(batch));
  assert(lockSha256 && /^[a-f0-9]{64}$/u.test(lockSha256));
  assert(packageSha256 && /^[a-f0-9]{64}$/u.test(packageSha256));
  assert(expectedSemantic && /^[a-f0-9]{64}$/u.test(expectedSemantic));
  assert(extra.length === 0);

  const receiptPath = join(directory, `${lane}.receipt.json`);
  assert(!existsSync(receiptPath));
  using scratch = mkdtempDisposableSync(join(directory, ".receipt-"));
  const startedAt = new Date().toISOString();
  const counts = { passed: 0, failed: 0, skipped: 0, inconclusive: 0 };
  const artifacts: ReleaseReceipt["artifacts"][number][] = [];
  let active = "approved-package";
  const step: ReleaseStep = (id, check) => {
    active = id;
    const result = check();
    counts.passed++;
    return result;
  };
  try {
    // The inputs were bound by the approved Linux pack receipt. The install
    // checks the actual archive before and after running offline npm.
    counts.passed++;
    const semantic = probeInstalledCli(
      join(directory, "release.tgz"),
      packageSha256,
      step,
    );
    step("semantic-parity", () => assert.equal(semantic, expectedSemantic));
    artifacts.push(
      { role: "package", sha256: packageSha256 },
      { role: "semantic", sha256: semantic },
    );
  } catch {
    counts.failed++;
    console.error(JSON.stringify({ lane, step: active, status: "failed" }));
  }
  const receipt: ReleaseReceipt = {
    kind: "release-receipt",
    schemaVersion: RELEASE_MATRIX.schemaVersion,
    lane,
    revision,
    lockSha256,
    batch,
    startedAt,
    endedAt: new Date().toISOString(),
    counts,
    status: counts.failed > 0 ? "failed" : "passed",
    evidence: { workspace: null, durableRaces: null, performanceSmoke: null },
    seeds: [],
    artifacts,
    environment: {
      platform: process.platform,
      arch: process.arch,
      osRelease: release(),
      node: process.versions.node,
      postgres: null,
      chromium: null,
      strace: null,
      setpriv: null,
    },
  };
  const staged = join(scratch.path, "receipt.json");
  writeFileSync(staged, `${JSON.stringify(receipt)}\n`, {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  linkSync(staged, receiptPath);
  console.log(JSON.stringify({ lane, status: receipt.status, counts }));
  return receipt.status === "passed" ? 0 : 1;
}

try {
  process.exitCode = main();
} catch {
  console.error(
    "Use the pinned native Apple Silicon Node release and a fresh, private copy of the kit.",
  );
  process.exitCode = 1;
}
