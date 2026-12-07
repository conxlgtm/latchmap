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
