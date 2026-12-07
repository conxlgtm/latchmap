import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";

const writes = [
  "write-file",
  "remove-dir",
  "remove-file",
  "make-char",
  "make-dir",
  "make-reg",
  "make-sock",
  "make-fifo",
  "make-block",
  "make-sym",
  "refer",
  "truncate",
].join(",");

export function writeBoundary(allowed: readonly string[]) {
  return [
    "setpriv",
    "--no-new-privs",
    "--landlock-access",
    `fs:${writes}`,
    ...allowed.flatMap((path) => [
      "--landlock-rule",
      `path-beneath:${writes}:${path}`,
    ]),
    "--landlock-rule",
    "path-beneath:write-file:/dev/null",
    "--",
  ] as const;
}

export function verifyWriteBoundary(
  allowed: string,
  denied: string,
  env: NodeJS.ProcessEnv,
): void {
  using privateOutput = mkdtempDisposableSync(join(allowed, "write-control-"));
  using privateNeighbor = mkdtempDisposableSync(join(denied, "write-control-"));
  const [program, ...flags] = writeBoundary([allowed]);
  const probe = spawnSync(
    program,
    [
      ...flags,
      process.execPath,
      "--input-type=module",
      "--eval",
      `import { unlinkSync, writeFileSync } from 'node:fs';
const [inside, outside] = process.argv.slice(1);
writeFileSync(inside, 'test', { flag: 'wx', mode: 0o600 });
unlinkSync(inside);
try {
  writeFileSync(outside, 'test', { flag: 'wx', mode: 0o600 });
  process.exitCode = 1;
} catch (error) {
  if (error.code !== 'EACCES') process.exitCode = 2;
}`,
      join(privateOutput.path, "proof"),
      join(privateNeighbor.path, "proof"),
    ],
    { env, encoding: "utf8", timeout: 5_000 },
  );
  assert.ok(
    probe.status === 0 && probe.stdout === "" && probe.stderr === "",
    "The kernel write-fence control did not pass",
  );
}
