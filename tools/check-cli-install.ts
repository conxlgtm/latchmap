import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdirSync,
  mkdtempDisposableSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import manifest from "../packages/cli/package.json" with { type: "json" };

using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-install-"));
const consumer = join(scratch.path, "consumer");
mkdirSync(consumer);
writeFileSync(join(consumer, "package.json"), '{"private":true}\n');
const userconfig = join(scratch.path, "empty.npmrc");
writeFileSync(userconfig, "");
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
  PATHEXT: process.env.PATHEXT,
  HOME: scratch.path,
  USERPROFILE: scratch.path,
  TMPDIR: scratch.path,
  TEMP: scratch.path,
  TMP: scratch.path,
  npm_config_engine_strict: "true",
  npm_config_userconfig: userconfig,
  npm_config_cache: join(scratch.path, "cache"),
  npm_config_pack_destination: scratch.path,
  npm_config_update_notifier: "false",
  npm_config_offline: "true",
};
function run(command: string, cwd = consumer) {
  return execSync(command, { cwd, env, encoding: "utf8" }).trim();
}
const cli = resolve(import.meta.dirname, "../packages/cli");
const filename = run("npm pack --offline --ignore-scripts --silent", cli);
const packageSlug = manifest.name.replace(/^@/, "").replace("/", "-");
assert.equal(filename, `${packageSlug}-${manifest.version}.tgz`);
const tarball = join(scratch.path, "cli.tgz");
renameSync(join(scratch.path, filename), tarball);
const hash = createHash("sha256");
for await (const chunk of createReadStream(tarball)) {
  assert.ok(Buffer.isBuffer(chunk));
  hash.update(chunk);
}

run(
  "npm install --offline --omit=dev --ignore-scripts --no-audit --no-fund ../cli.tgz",
);
const version = run(
  process.platform === "win32"
    ? "node_modules\\.bin\\latchmap.cmd --version"
    : "./node_modules/.bin/latchmap --version",
);
assert.equal(version, manifest.version);
console.log(
  JSON.stringify({
    probe: "offline-cli-install",
    node: process.versions.node,
    npm: run("npm --version"),
    version,
    tarballSha256: hash.digest("hex"),
    install: "offline, empty cache, production dependencies, scripts disabled",
  }),
);
