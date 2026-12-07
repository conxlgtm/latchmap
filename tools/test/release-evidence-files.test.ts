import { hash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { collectReleaseReceipts } from "../release-evidence-files.ts";

function artifact(root: string, name: string) {
  const directory = join(root, "receipts", `latchmap-${name}-receipts`);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  return directory;
}

test("contradictory files with the same name in separate downloads block verification", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-receipts-"));
  const linux = artifact(scratch.path, "linux");
  const mac = artifact(scratch.path, "cli-darwin-arm64");
  writeFileSync(
    join(linux, "pack.receipt.json"),
    '{"lane":"pack","status":"failed"}\n',
  );
  writeFileSync(
    join(mac, "pack.receipt.json"),
    '{"lane":"pack","status":"passed"}\n',
  );
  expect(collectReleaseReceipts(scratch.path)).toEqual({
    ok: false,
    code: "duplicate_receipt",
    lane: "pack",
  });
});

test("a receipt cannot claim another job's lane even with a unique name", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-receipts-"));
  const mac = artifact(scratch.path, "cli-darwin-arm64");
  writeFileSync(
    join(mac, "pack.receipt.json"),
    '{"lane":"pack","status":"passed"}\n',
  );
  expect(collectReleaseReceipts(scratch.path)).toEqual({
    ok: false,
    code: "invalid_receipt",
    lane: "pack",
  });
});

test("rejects a retired Windows receipt at the top level or in an artifact", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-receipts-"));
  const lane = "cli-win32-x64";
  const filename = `${lane}.receipt.json`;
  const bytes = `${JSON.stringify({ lane })}\n`;
  const windows = artifact(scratch.path, lane);
  writeFileSync(join(windows, filename), bytes);
  expect(collectReleaseReceipts(scratch.path)).toEqual({
    ok: false,
    code: "invalid_receipt",
  });
  using direct = mkdtempDisposableSync(join(tmpdir(), "latchmap-receipts-"));
  writeFileSync(join(direct.path, filename), bytes);
  expect(collectReleaseReceipts(direct.path)).toEqual({
    ok: false,
    code: "unknown_lane",
  });
});

test("the sorted receipt index binds exact bytes, not parsed values", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-receipts-"));
  const linux = artifact(scratch.path, "linux");
  const full = '{"lane":"workspace-full"}\n';
  const original = '{"lane":"workspace"}\n';
  const replacement = '{ "lane": "workspace" }\r\n';
  const file = join(linux, "workspace.receipt.json");
  writeFileSync(join(scratch.path, "workspace-full.receipt.json"), full);
  writeFileSync(file, original);

  const before = collectReleaseReceipts(scratch.path);
  writeFileSync(file, replacement);
  const after = collectReleaseReceipts(scratch.path);
  if (!before.ok || !after.ok) throw new Error("Receipt collection failed");

  const prefix = `{"workspace-full.receipt.json":"${hash("sha256", full)}",`;
  expect(before.index).toBe(
    `${prefix}"workspace.receipt.json":"${hash("sha256", original)}"}\n`,
  );
  expect(after.index).toBe(
    `${prefix}"workspace.receipt.json":"${hash("sha256", replacement)}"}\n`,
  );
  expect(after.receipts).toEqual(before.receipts);
  expect(hash("sha256", after.index)).not.toBe(hash("sha256", before.index));
});
