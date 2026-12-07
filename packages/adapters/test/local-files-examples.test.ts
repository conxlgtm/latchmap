import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { publishExampleDirectory } from "../src/local-files.ts";

test("an interrupt during example publication removes the incomplete copy", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-examples-"));
  const controller = new AbortController();
  const bytes = Buffer.from("synthetic\n");
  const files = new Map([
    ["cutoff.json", bytes],
    ["inventory-csv/manifest.json", bytes],
  ]);
  await expect(
    publishExampleDirectory(
      join(scratch.path, "examples"),
      files,
      {
        name: "SHA256SUMS",
        get bytes() {
          controller.abort();
          return bytes;
        },
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ exitCode: 130, code: "interrupted" });
  expect(readdirSync(scratch.path)).toEqual([]);
});
