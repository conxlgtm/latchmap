import { execFileSync } from "node:child_process";
import {
  appendFile,
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  publishFile,
  publishLines,
  readLocalFile,
  readObservedFile,
  writeNewFile,
} from "@latchmap/adapters/local-files";

const signal = new AbortController().signal;
const body = new TextEncoder().encode("synthetic result\n");

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "latchmap-files-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("local input files", () => {
  test("a private reader refuses a group-readable source before decoding it", async () => {
    const file = join(await workspace(), "source");
    await writeFile(file, body, { mode: 0o600 });
    await chmod(file, 0o640);
    await expect(
      readLocalFile(file, body.length, signal, { ownerOnly: true }),
    ).rejects.toMatchObject({ code: "non-private-input" });
    await chmod(file, 0o600);
    expect(
      await readLocalFile(file, body.length, signal, { ownerOnly: true }),
    ).toEqual(body);
  });

  test("reads the full file at the byte limit and preserves its mtime", async () => {
    const file = join(await workspace(), "source");
    await writeFile(file, body);
    const before = await stat(file, { bigint: true });
    expect(await readLocalFile(file, body.length, signal)).toEqual(body);
    expect((await stat(file, { bigint: true })).mtimeNs).toBe(before.mtimeNs);
    await expect(
      readLocalFile(file, body.length - 1, signal),
    ).rejects.toMatchObject({
      exitCode: 3,
      code: "input-byte-limit",
    });
  });

  test("rejects growth after stat instead of returning a valid-looking prefix", async () => {
    const name = join(await workspace(), "source");
    await writeFile(name, body);
    const file = await open(name, "r");
    try {
      const observed = await file.stat({ bigint: true });
      await appendFile(name, "!");
      await expect(
        readObservedFile(file, observed, body.length, signal),
      ).rejects.toMatchObject({
        exitCode: 3,
        code: "input-byte-limit",
      });
    } finally {
      await file.close();
    }
  });

  test("rejects a same-size edit after the initial file observation", async () => {
    const name = join(await workspace(), "source");
    await writeFile(name, "old");
    const file = await open(name, "r");
    try {
      const observed = await file.stat({ bigint: true });
      await writeFile(name, "new");
      await utimes(name, 0, 0);
      await expect(
        readObservedFile(file, observed, 3, signal),
      ).rejects.toMatchObject({
        exitCode: 3,
        code: "input-changed",
      });
    } finally {
      await file.close();
    }
  });

  test.each([
    "../result",
    "nested/../result",
    "https://example.invalid/result",
    "file:///sample",
    "//host/share/file",
    "C:\\folder\\file",
    "$HOME/result",
    "${HOME}/result",
    "%HOME%/result",
    "~/result",
    "bad\u0000name",
    "result/",
    "-",
  ])("rejects nonlocal or ambiguous path %j", async (path) => {
    await expect(readLocalFile(path, 8, signal)).rejects.toMatchObject({
      exitCode: 2,
      code: "invalid-path",
    });
  });

  test("refuses a directory, FIFO without a writer, and device", async () => {
    const root = await workspace();
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    for (const path of [root, fifo, "/dev/null"]) {
      await expect(readLocalFile(path, 8, signal)).rejects.toMatchObject({
        exitCode: 2,
        code: "invalid-path",
      });
    }
  });

  test("does not follow input links or use a linked output directory", async () => {
    const root = await workspace();
    const real = join(root, "real");
    await mkdir(real);
    await writeFile(join(real, "source"), body);
    await symlink(real, join(root, "alias"));
    await symlink(join(real, "source"), join(root, "leaf"));
    for (const path of [join(root, "alias/source"), join(root, "leaf")]) {
      await expect(readLocalFile(path, 128, signal)).rejects.toMatchObject({
        exitCode: 2,
        code: "invalid-path",
      });
    }
    await expect(
      publishFile(join(root, "alias/out"), body, signal),
    ).rejects.toMatchObject({
      exitCode: 2,
      code: "invalid-path",
    });
    expect(await readdir(real)).toEqual(["source"]);
  });

  test("rejects unsupported filesystem roots before opening their files", async () => {
    await expect(
      readLocalFile("/proc/synthetic-latchmap", 16, signal),
    ).rejects.toMatchObject({
      exitCode: 3,
      code: "unsupported-filesystem",
    });
  });
});

describe("private file publication", () => {
  test("preserves existing files, aliases, contents, and modification times", async () => {
    const root = await workspace();
    const source = join(root, "source");
    const existing = join(root, "existing");
    await writeFile(source, "synthetic input");
    await writeFile(existing, "earlier result");
    await link(source, join(root, "hard"));
    await symlink(source, join(root, "soft"));
    await symlink(join(root, "absent"), join(root, "dangling"));
    await mkdir(join(root, "directory"));
    const original = await stat(source, { bigint: true });
    const previous = await stat(existing, { bigint: true });
    for (const name of [
      "existing",
      "source",
      "hard",
      "soft",
      "dangling",
      "directory",
    ]) {
      await expect(
        publishFile(join(root, name), body, signal),
      ).rejects.toMatchObject({
        exitCode: 2,
        code: "output-exists",
      });
    }
    expect(await readFile(source, "utf8")).toBe("synthetic input");
    expect(await readFile(existing, "utf8")).toBe("earlier result");
    expect((await stat(source, { bigint: true })).mtimeNs).toBe(
      original.mtimeNs,
    );
    expect((await stat(existing, { bigint: true })).mtimeNs).toBe(
      previous.mtimeNs,
    );
  });

  test("publishes owner-only bytes in an owned ordinary directory", async () => {
    const root = await workspace();
    await chmod(root, 0o755);
    const dest = join(root, "result");
    await publishFile(dest, body, signal);
    expect((await stat(dest)).mode & 0o777).toBe(0o600);
    expect(await readFile(dest, "utf8")).toBe("synthetic result\n");
    expect(await readdir(root)).toEqual(["result"]);
  });

  test("stream publication keeps the exact UTF-8 bytes across buffered and oversized chunks", async () => {
    const dest = join(await workspace(), "population.ndjson");
    const lines = [
      `{"record":"${"x".repeat(50_000)}"}\n`,
      `{"record":"${"é".repeat(34_001)}"}\n`,
      '{"record":"tail"}\n',
    ];
    const expected = lines.join("");
    await publishLines(
      dest,
      lines,
      { maxRecordBytes: 68_016, maxStreamBytes: Buffer.byteLength(expected) },
      signal,
    );
    expect(await readFile(dest, "utf8")).toBe(expected);
    expect((await stat(dest)).mode & 0o777).toBe(0o600);
  });

  test("interrupting a stream after its first write leaves no published or staged file", async () => {
    const root = await workspace();
    const interrupted = new AbortController();
    function* lines() {
      yield `{"record":"${"x".repeat(70_000)}"}\n`;
      interrupted.abort();
      yield '{"record":"tail"}\n';
    }
    await expect(
      publishLines(
        join(root, "population.ndjson"),
        lines(),
        { maxRecordBytes: 100_000, maxStreamBytes: 200_000 },
        interrupted.signal,
      ),
    ).rejects.toMatchObject({ exitCode: 130, code: "interrupted" });
    expect(await readdir(root)).toEqual([]);
  });

  test("rejects shared destinations and nonsticky writable ancestors", async () => {
    const root = await workspace();
    const child = join(root, "child");
    await mkdir(child);
    await chmod(root, 0o775);
    for (const parent of [root, child]) {
      await expect(
        publishFile(join(parent, "out"), body, signal),
      ).rejects.toMatchObject({
        exitCode: 2,
        code: "unsafe-directory",
      });
    }
    await chmod(root, 0o1777);
    await expect(
      publishFile(join(root, "out"), body, signal),
    ).rejects.toMatchObject({
      exitCode: 2,
      code: "unsafe-directory",
    });
    expect(await readdir(root)).toEqual(["child"]);
    expect(await readdir(child)).toEqual([]);
  });

  test("a full disk after a partial write leaves no artifact or scratch", async () => {
    const root = await workspace();
    let scratchMode: number | undefined;
    let bodyMode: number | undefined;
    const operation = writeNewFile(
      join(root, "result"),
      body.length,
      signal,
      async (file) => {
        await file.write(body.subarray(0, 3));
        const staged = await readlink(`/proc/self/fd/${file.fd}`);
        scratchMode = (await stat(dirname(staged))).mode & 0o777;
        bodyMode = (await file.stat()).mode & 0o777;
        throw Object.assign(new Error(`full: ${root}`), { code: "ENOSPC" });
      },
    );
    await expect(operation).rejects.toMatchObject({
      name: "LocalFileFault",
      exitCode: 3,
      message: "file-io",
    });
    expect(scratchMode).toBe(0o700);
    expect(bodyMode).toBe(0o600);
    expect(await readdir(root)).toEqual([]);
  });

  test("a short write cannot publish a truncated result", async () => {
    const root = await workspace();
    const operation = writeNewFile(join(root, "out"), 3, signal, (file) =>
      file.writeFile("x"),
    );
    await expect(operation).rejects.toMatchObject({
      exitCode: 3,
      code: "file-io",
    });
    expect(await readdir(root)).toEqual([]);
  });

  test("two fully staged writers produce one winner without replacing it", async () => {
    const root = await workspace();
    const dest = join(root, "result");
    let staged = 0;
    const bothReady = Promise.withResolvers<void>();
    const writers = ["one", "two"].map((text) =>
      writeNewFile(dest, 3, signal, async (file) => {
        await file.writeFile(text);
        if (++staged === 2) bothReady.resolve();
        await bothReady.promise;
      }),
    );
    const [first, second] = await Promise.allSettled(writers);
    const firstWon = first?.status === "fulfilled";
    expect(firstWon ? second : first).toMatchObject({
      status: "rejected",
      reason: { exitCode: 2, code: "output-exists" },
    });
    expect(firstWon ? first : second).toMatchObject({ status: "fulfilled" });
    expect(await readFile(dest, "utf8")).toBe(firstWon ? "one" : "two");
    expect(await readdir(root)).toEqual(["result"]);
  });

  test("interrupt after writing discards complete but uncommitted bytes", async () => {
    const root = await workspace();
    const controller = new AbortController();
    const operation = writeNewFile(
      join(root, "result"),
      body.length,
      controller.signal,
      async (file) => {
        await file.writeFile(body);
        controller.abort();
      },
    );
    await expect(operation).rejects.toMatchObject({
      exitCode: 130,
      code: "interrupted",
    });
    expect(await readdir(root)).toEqual([]);
  });

  test("an ancestor swap cannot redirect either commit or cleanup", async () => {
    const root = await workspace();
    const parent = join(root, "parent");
    const moved = join(root, "moved");
    const other = join(root, "other");
    await mkdir(parent);
    await mkdir(other);
    await writeNewFile(
      join(parent, "out"),
      body.length,
      signal,
      async (file) => {
        await file.writeFile(body);
        await rename(parent, moved);
        await symlink(other, parent);
      },
    );
    expect(await readdir(other)).toEqual([]);
    expect(await readdir(moved)).toEqual(["out"]);
    expect(await readFile(join(moved, "out"), "utf8")).toBe(
      "synthetic result\n",
    );
  });
});
