import { appendFileSync, truncateSync } from "node:fs";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { forEachLocalLine } from "../src/local-files.ts";

const signal = new AbortController().signal;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function source(text: string) {
  const root = await mkdtemp(join(tmpdir(), "latchmap-lines-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "source");
  await writeFile(path, text, { mode: 0o600 });
  return path;
}

test.each([
  ["\n", 3],
  ["\r\n", 4],
])("includes the %j delimiter in both byte limits", async (eol, cap) => {
  const path = await source(`a\né${eol}`);
  const seen: [number, string][] = [];
  function consume(bytes: Uint8Array, line: number) {
    seen.push([line, decoder.decode(bytes)]);
  }
  const limits = { maxRecordBytes: cap, maxStreamBytes: cap + 2 };
  await forEachLocalLine(path, limits, signal, consume);
  expect(seen).toEqual([
    [1, "a"],
    [2, "é"],
  ]);

  seen.length = 0;
  await expect(
    forEachLocalLine(
      path,
      { ...limits, maxRecordBytes: cap - 1 },
      signal,
      consume,
    ),
  ).rejects.toMatchObject({
    exitCode: 3,
    code: "input-record-limit",
    path: "/lines/2",
  });
  expect(seen).toEqual([[1, "a"]]);

  seen.length = 0;
  await expect(
    forEachLocalLine(
      path,
      { ...limits, maxStreamBytes: cap + 1 },
      signal,
      consume,
    ),
  ).rejects.toMatchObject({ exitCode: 3, code: "input-byte-limit" });
  expect(seen).toEqual([]);
});

test("keeps UTF-8 and CRLF intact across read boundaries", async () => {
  const chunk = 64 * 1024;
  const payload = `${"a".repeat(chunk - 1)}é${"b".repeat(chunk - 2)}`;
  const path = await source(`${payload}\r\na\n`);
  const seen: [number, string][] = [];
  await forEachLocalLine(
    path,
    { maxRecordBytes: 2 * chunk + 1, maxStreamBytes: 2 * chunk + 3 },
    signal,
    (bytes, line) => seen.push([line, decoder.decode(bytes)]),
  );
  expect(seen).toEqual([
    [1, payload],
    [2, "a"],
  ]);
});

test("rejects an unterminated final record before passing it to the callback", async () => {
  const path = await source("a\nlast\r");
  const seen: string[] = [];
  await expect(
    forEachLocalLine(
      path,
      { maxRecordBytes: 5, maxStreamBytes: 7 },
      signal,
      (bytes) => seen.push(decoder.decode(bytes)),
    ),
  ).rejects.toMatchObject({
    exitCode: 2,
    code: "unterminated-record",
    path: "/lines/2",
  });
  expect(seen).toEqual(["a"]);
});

test("preserves a decoder fault", async () => {
  const path = await source("a\n");
  const fault = new Error("synthetic decoder fault");
  await expect(
    forEachLocalLine(
      path,
      { maxRecordBytes: 2, maxStreamBytes: 2 },
      signal,
      () => {
        throw fault;
      },
    ),
  ).rejects.toBe(fault);
});

test("rejects non-private input and symlinks", async () => {
  const path = await source("a\n");
  const limits = { maxRecordBytes: 2, maxStreamBytes: 2 };
  function consume() {
    throw new Error("Unexpected record");
  }
  await chmod(path, 0o640);
  await expect(
    forEachLocalLine(path, limits, signal, consume, { ownerOnly: true }),
  ).rejects.toMatchObject({ exitCode: 2, code: "non-private-input" });
  const link = join(dirname(path), "link");
  await symlink(path, link);
  await expect(
    forEachLocalLine(link, limits, signal, consume),
  ).rejects.toMatchObject({ exitCode: 2, code: "invalid-path" });
});

test.each([
  ["growth", (path: string) => appendFileSync(path, "b\n")],
  ["truncation", (path: string) => truncateSync(path, 0)],
])("rejects %s after reading a valid prefix", async (_label, mutate) => {
  const path = await source("a\n");
  await expect(
    forEachLocalLine(
      path,
      { maxRecordBytes: 2, maxStreamBytes: 8 },
      signal,
      () => mutate(path),
    ),
  ).rejects.toMatchObject({ exitCode: 3, code: "input-changed" });
});

test("stops on interrupt even when more records are buffered", async () => {
  const path = await source("a\nb\n");
  const controller = new AbortController();
  const seen: string[] = [];
  await expect(
    forEachLocalLine(
      path,
      { maxRecordBytes: 2, maxStreamBytes: 4 },
      controller.signal,
      (bytes) => {
        seen.push(decoder.decode(bytes));
        controller.abort();
      },
    ),
  ).rejects.toMatchObject({ exitCode: 130, code: "interrupted" });
  expect(seen).toEqual(["a"]);
});
