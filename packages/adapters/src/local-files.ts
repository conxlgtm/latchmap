import { type BigIntStats, constants, linkSync } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rmdir,
  statfs,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { jsonKindByteBudget, probeJsonKind } from "./contracts/json-kind.ts";

export class LocalFileFault extends Error {
  readonly exitCode: 2 | 3 | 130;
  readonly code: string;
  readonly path: string;

  constructor(exitCode: 2 | 3 | 130, code: string, path = "") {
    super(code);
    this.name = "LocalFileFault";
    this.exitCode = exitCode;
    this.code = code;
    this.path = path;
  }
}

class InputConsumerFault extends Error {
  constructor(cause: unknown) {
    super("The input consumer refused the data.", { cause });
  }
}

const readChunkBytes = 64 * 1024;

// Node does not expose Linux O_PATH. This value is for the Linux x64 ABI.
const pathOnly = 0o10000000 | constants.O_NOFOLLOW;
const directoryOnly = pathOnly | constants.O_DIRECTORY;
const localFileSystems = new Set([
  0xef53, // ext2/3/4
  0x58465342, // XFS
  0x9123683e, // Btrfs
  0x01021994, // tmpfs
  0x794c7630, // overlayfs with trusted local backing
]);

function fdPath(file: FileHandle): string {
  return `/proc/self/fd/${file.fd}`;
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new LocalFileFault(130, "interrupted");
}

function errno(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

function fileFault(error: unknown, signal: AbortSignal): LocalFileFault {
  checkAbort(signal);
  if (error instanceof LocalFileFault) return error;
  switch (errno(error)) {
    case "ELOOP":
    case "EISDIR":
    case "ENAMETOOLONG":
    case "ENOTDIR":
      return new LocalFileFault(2, "invalid-path");
    case "EEXIST":
      return new LocalFileFault(2, "output-exists");
    case "EXDEV":
    case "ENOSYS":
    case "EOPNOTSUPP":
      return new LocalFileFault(3, "unsupported-filesystem");
    default:
      return new LocalFileFault(3, "file-io");
  }
}

function pathParts(name: string) {
  const parts = name.split("/");
  const leaf = parts.pop();
  if (
    !leaf ||
    leaf === "." ||
    leaf === ".." ||
    name === "-" ||
    name.startsWith("//") ||
    /^[a-z][a-z0-9+.-]*:/i.test(name) ||
    /[\\$\p{Cc}]|%[^/%]+%|(?:^|\/)~/u.test(name) ||
    parts.includes("..")
  ) {
    throw new LocalFileFault(2, "invalid-path");
  }
  return { parts, leaf };
}

async function checkFileSystem(file: FileHandle): Promise<void> {
  const fs = await statfs(fdPath(file));
  if (!localFileSystems.has(fs.type >>> 0)) {
    throw new LocalFileFault(3, "unsupported-filesystem");
  }
}

async function checkDirectory(
  directory: FileHandle,
  uid: number,
  destinationParent: boolean,
): Promise<void> {
  const { uid: owner, mode } = await directory.stat();
  const trustedOwner = owner === uid || (!destinationParent && owner === 0);
  // A trusted sticky directory (such as /tmp) protects a trusted child's name.
  const shared = (mode & 0o022) !== 0;
  if (!trustedOwner || (shared && (destinationParent || !(mode & 0o1000)))) {
    throw new LocalFileFault(2, "unsafe-directory");
  }
}

async function withParent<T>(
  name: string,
  writing: boolean | "scratch",
  signal: AbortSignal,
  use: (parent: FileHandle, path: string) => Promise<T>,
): Promise<T> {
  try {
    checkAbort(signal);
    const { parts, leaf } = pathParts(name);
    if (
      process.platform !== "linux" ||
      process.arch !== "x64" ||
      !process.geteuid
    ) {
      throw new LocalFileFault(3, "unsupported-filesystem");
    }
    const uid = process.geteuid();
    let parent = await open(name.startsWith("/") ? "/" : ".", directoryOnly);
    try {
      for (const part of parts) {
        if (part === "" || part === ".") continue;
        checkAbort(signal);
        await checkFileSystem(parent);
        if (writing) await checkDirectory(parent, uid, false);
        const previous = parent;
        parent = await open(`${fdPath(previous)}/${part}`, directoryOnly);
        await previous.close();
      }
      await checkFileSystem(parent);
      if (writing) await checkDirectory(parent, uid, writing === true);
      checkAbort(signal);
      return await use(parent, `${fdPath(parent)}/${leaf}`);
    } finally {
      // This descriptor pins a directory. It has no pending writes to flush.
      // Its release must not turn a committed publication into a failed run.
      await Promise.allSettled([parent.close()]);
    }
  } catch (error) {
    if (error instanceof InputConsumerFault) {
      checkAbort(signal);
      throw error.cause;
    }
    throw fileFault(error, signal);
  }
}

async function removeInventoryScratchFiles(index: string) {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      await unlink(index + suffix);
    } catch (error) {
      if (errno(error) !== "ENOENT") throw error;
    }
  }
}

/** The caller closes the index before returning. Remove only files we created. */
export function withLocalInventoryScratch<T>(
  signal: AbortSignal,
  use: (databasePath: string) => Promise<T>,
): Promise<T> {
  return withParent(
    `${tmpdir()}/.latchmap-import-`,
    "scratch",
    signal,
    async (_parent, path) => {
      const directory = await mkdtemp(path);
      try {
        const root = await open(directory, directoryOnly);
        try {
          if (!isOwnerOnly(await root.stat({ bigint: true })))
            throw new LocalFileFault(3, "unsafe-directory");
          const index = `${fdPath(root)}/inventory.sqlite`;
          await (await open(index, "wx", 0o600)).close();
          try {
            return await use(index);
          } catch (error) {
            throw new InputConsumerFault(error);
          } finally {
            await removeInventoryScratchFiles(index);
          }
        } finally {
          await root.close();
        }
      } finally {
        await rmdir(directory);
      }
    },
  );
}

export async function readObservedFile(
  file: FileHandle,
  observed: BigIntStats,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (observed.size > maxBytes) throw new LocalFileFault(3, "input-byte-limit");
  const size = Number(observed.size);
  // Read one extra byte to detect growth. Never parse a truncated prefix.
  const data = new Uint8Array(size + 1);
  let offset = 0;
  for (;;) {
    checkAbort(signal);
    const { bytesRead } = await file.read(
      data,
      offset,
      Math.min(data.length - offset, readChunkBytes),
    );
    checkAbort(signal);
    offset += bytesRead;
    checkReadProgress(bytesRead, offset, size, maxBytes);
    if (!bytesRead) break;
  }
  await checkUnchanged(file, observed, signal);
  return data.subarray(0, offset);
}

function checkReadProgress(
  bytesRead: number,
  offset: number,
  size: number,
  maxBytes: number,
): void {
  if (offset > maxBytes) throw new LocalFileFault(3, "input-byte-limit");
  if (offset > size || (bytesRead === 0 && offset !== size)) {
    throw new LocalFileFault(3, "input-changed");
  }
}

async function checkUnchanged(
  file: FileHandle,
  observed: BigIntStats,
  signal: AbortSignal,
): Promise<void> {
  const end = await file.stat({ bigint: true });
  checkAbort(signal);
  if (
    end.size !== observed.size ||
    end.mtimeNs !== observed.mtimeNs ||
    end.ctimeNs !== observed.ctimeNs
  ) {
    throw new LocalFileFault(3, "input-changed");
  }
}

function isOwnerOnly(info: BigIntStats): boolean {
  return (
    Number(info.uid) === process.geteuid?.() && (info.mode & 0o077n) === 0n
  );
}

async function withPinnedFile<T>(
  name: string,
  signal: AbortSignal,
  options: { readonly ownerOnly?: boolean },
  use: (file: FileHandle, info: BigIntStats) => Promise<T>,
): Promise<T> {
  return withParent(name, false, signal, async (_parent, path) => {
    const { file, info } = await openObservedFile(path, options.ownerOnly);
    try {
      return await use(file, info);
    } finally {
      await file.close();
    }
  });
}

async function openObservedFile(path: string, ownerOnly = false) {
  // O_PATH inspects devices and FIFOs without opening them for I/O.
  const pin = await open(path, pathOnly);
  try {
    const info = await pin.stat({ bigint: true });
    if (!info.isFile()) throw new LocalFileFault(2, "invalid-path");
    if (ownerOnly && !isOwnerOnly(info))
      throw new LocalFileFault(2, "non-private-input");
    await checkFileSystem(pin);
    return { file: await open(fdPath(pin), constants.O_RDONLY), info };
  } finally {
    await pin.close();
  }
}

interface LocalBundleFile {
  readonly size: bigint;
  read(maxBytes: number): Promise<Uint8Array>;
  chunks(): AsyncIterable<Uint8Array>;
}

// The approved directory is the only root for references. Keep every descriptor
// until all tables pass, so a change to an earlier file also aborts the import.
export function withLocalInputDirectory<T>(
  name: string,
  signal: AbortSignal,
  consume: (
    entry: (basename: string, location: string) => Promise<LocalBundleFile>,
  ) => Promise<T>,
): Promise<T | undefined> {
  return withParent(
    name.replace(/\/+$/u, ""),
    false,
    signal,
    async (_parent, path) => {
      const root = await open(path, pathOnly);
      const opened: Awaited<ReturnType<typeof openObservedFile>>[] = [];
      try {
        const info = await root.stat({ bigint: true });
        if (!info.isDirectory()) return undefined;
        if (!isOwnerOnly(info))
          throw new LocalFileFault(2, "non-private-input-directory");
        await checkFileSystem(root);
        let data: T;
        try {
          data = await consume(async (basename, location) => {
            checkAbort(signal);
            try {
              if (pathParts(basename).parts.length !== 0)
                throw new LocalFileFault(2, "invalid-path");
              const entry = await openObservedFile(
                `${fdPath(root)}/${basename}`,
                true,
              );
              opened.push(entry);
              if (entry.info.nlink !== 1n || entry.info.dev !== info.dev)
                throw new LocalFileFault(2, "invalid-path");
              return {
                size: entry.info.size,
                read: (maxBytes) =>
                  readObservedFile(entry.file, entry.info, maxBytes, signal),
                chunks: () =>
                  probeFile(entry.file, Number(entry.info.size), signal, false),
              };
            } catch (error) {
              const fault =
                errno(error) === "ENOENT"
                  ? new LocalFileFault(2, "missing-bundle-file")
                  : fileFault(error, signal);
              throw new LocalFileFault(fault.exitCode, fault.code, location);
            }
          });
        } catch (error) {
          throw new InputConsumerFault(error);
        }
        for (const entry of opened)
          await checkUnchanged(entry.file, entry.info, signal);
        await checkUnchanged(root, info, signal);
        return data;
      } finally {
        await Promise.allSettled([
          root.close(),
          ...opened.map(({ file }) => file.close()),
        ]);
      }
    },
  );
}

export async function readLocalFile(
  name: string,
  maxBytes: number,
  signal: AbortSignal,
  options: { readonly ownerOnly?: boolean } = {},
): Promise<Uint8Array> {
  return withPinnedFile(name, signal, options, (file, info) =>
    readObservedFile(file, info, maxBytes, signal),
  );
}

// Positional reads leave the descriptor at the start for the validated read.
async function* probeFile(
  file: FileHandle,
  size: number,
  signal: AbortSignal,
  reuseBuffer = true,
): AsyncIterableIterator<Uint8Array> {
  const shared = reuseBuffer
    ? Buffer.allocUnsafe(Math.min(readChunkBytes, size))
    : undefined;
  for (let offset = 0; offset < size;) {
    const chunk =
      shared ?? Buffer.allocUnsafe(Math.min(readChunkBytes, size - offset));
    checkAbort(signal);
    const { bytesRead } = await file.read(
      chunk,
      0,
      Math.min(chunk.length, size - offset),
      offset,
    );
    checkAbort(signal);
    if (bytesRead === 0) throw new LocalFileFault(3, "input-changed");
    offset += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
}

/** Return permissions from the same pinned observation used for the bytes. */
export function readLocalJsonWithPrivacy(
  name: string,
  limits: {
    readonly documentBytes: number;
    readonly inventoryBytes: number;
    readonly resultBytes?: number;
  },
  signal: AbortSignal,
) {
  return withPinnedFile(name, signal, {}, async (file, info) => {
    const ownerOnly = isOwnerOnly(info);
    const {
      documentBytes,
      inventoryBytes,
      resultBytes = documentBytes,
    } = limits;
    const ceiling = Math.max(documentBytes, inventoryBytes, resultBytes);
    if (info.size > ceiling) throw new LocalFileFault(3, "input-byte-limit");
    let budget = Math.min(documentBytes, inventoryBytes, resultBytes);
    if (info.size > budget) {
      const kind = await probeJsonKind(
        probeFile(file, Number(info.size), signal),
      );
      await checkUnchanged(file, info, signal);
      if ((kind === "inventory" || kind === "result") && !ownerOnly)
        throw new LocalFileFault(2, "non-private-input");
      budget = jsonKindByteBudget(
        kind,
        documentBytes,
        inventoryBytes,
        resultBytes,
      );
    }
    const bytes = await readObservedFile(file, info, budget, signal);
    return { bytes, ownerOnly };
  });
}

// The callback must consume the payload before it returns. The reader reuses its buffers.
export async function forEachLocalLine(
  name: string,
  limits: { readonly maxRecordBytes: number; readonly maxStreamBytes: number },
  signal: AbortSignal,
  consume: (bytes: Uint8Array, line: number, rawLine: Uint8Array) => void,
  options: { readonly ownerOnly?: boolean } = {},
): Promise<void> {
  return withPinnedFile(name, signal, options, async (file, info) => {
    const { maxRecordBytes, maxStreamBytes } = limits;
    if (info.size > maxStreamBytes)
      throw new LocalFileFault(3, "input-byte-limit");
    const size = Number(info.size);
    // Allow one extra byte to detect growth past the observed size.
    const chunk = Buffer.allocUnsafe(Math.min(readChunkBytes, size + 1));
    let carry: Buffer<ArrayBuffer> | undefined;
    let pending = 0;
    let offset = 0;
    let line = 1;
    for (;;) {
      checkAbort(signal);
      const { bytesRead } = await file.read(
        chunk,
        0,
        Math.min(chunk.length, size - offset + 1),
      );
      checkAbort(signal);
      offset += bytesRead;
      checkReadProgress(bytesRead, offset, size, maxStreamBytes);
      if (bytesRead === 0) break;
      const data = chunk.subarray(0, bytesRead);
      let start = 0;
      while (start < bytesRead) {
        const lf = data.indexOf(0x0a, start);
        const end = lf < 0 ? bytesRead : lf + 1;
        const length = pending + end - start;
        if (length > maxRecordBytes)
          throw new LocalFileFault(3, "input-record-limit", `/lines/${line}`);
        let record = data.subarray(start, end);
        if (pending !== 0 || lf < 0) {
          carry ??= Buffer.allocUnsafe(Math.min(maxRecordBytes, size));
          carry.set(record, pending);
          record = carry.subarray(0, length);
        }
        if (lf < 0) {
          pending = length;
          break;
        }
        const delimiter = record[length - 2] === 0x0d ? 2 : 1;
        try {
          consume(record.subarray(0, length - delimiter), line, record);
        } catch (error) {
          throw new InputConsumerFault(error);
        }
        checkAbort(signal);
        line += 1;
        pending = 0;
        start = end;
      }
    }
    await checkUnchanged(file, info, signal);
    if (pending !== 0)
      throw new LocalFileFault(2, "unterminated-record", `/lines/${line}`);
  });
}

export async function publishFile(
  name: string,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  return writeNewFile(name, bytes.byteLength, signal, (file) =>
    file.writeFile(bytes, { signal }),
  );
}

export function writeNewFile(
  name: string,
  size: number,
  signal: AbortSignal,
  write: (file: FileHandle) => Promise<void>,
): Promise<void> {
  return stageNewFile(name, signal, async (file) => {
    await write(file);
    return size;
  });
}

export function publishLines(
  name: string,
  lines: Iterable<string>,
  limits: { readonly maxRecordBytes: number; readonly maxStreamBytes: number },
  signal: AbortSignal,
): Promise<void> {
  return publishLinesFrom(name, limits, signal, (write) => write(lines));
}

/** Publish only after the producer has closed and rechecked its inputs. */
export function publishLinesFrom(
  name: string,
  limits: { readonly maxRecordBytes: number; readonly maxStreamBytes: number },
  signal: AbortSignal,
  produce: (
    write: (lines: Iterable<string> | AsyncIterable<string>) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  return stageNewFile(name, signal, async (file) => {
    const buffer = Buffer.allocUnsafe(
      Math.min(64 * 1024, limits.maxStreamBytes),
    );
    let buffered = 0;
    let size = 0;
    async function flush() {
      if (buffered === 0) return;
      const { bytesWritten } = await file.write(buffer, 0, buffered);
      if (bytesWritten !== buffered) throw new LocalFileFault(3, "file-io");
      buffered = 0;
    }
    async function write(lines: Iterable<string> | AsyncIterable<string>) {
      for await (const line of lines) {
        checkAbort(signal);
        const bytes = Buffer.byteLength(line);
        if (bytes > limits.maxRecordBytes)
          throw new LocalFileFault(3, "output-record-limit");
        if (bytes > limits.maxStreamBytes - size)
          throw new LocalFileFault(3, "output-byte-limit");
        size += bytes;
        if (buffered + bytes > buffer.length) await flush();
        if (bytes > buffer.length) {
          await file.writeFile(line, { signal });
        } else {
          buffered += buffer.write(line, buffered, bytes, "utf8");
        }
      }
    }
    try {
      await produce(write);
    } catch (error) {
      throw new InputConsumerFault(error);
    }
    await flush();
    return size;
  });
}

/** A new private tree counts as complete only after the final index is linked. */
export function publishExampleDirectory(
  name: string,
  files: ReadonlyMap<string, Uint8Array>,
  index: { readonly name: string; readonly bytes: Uint8Array },
  signal: AbortSignal,
): Promise<void> {
  return withParent(name, true, signal, async (parent, path) => {
    await mkdir(path, { mode: 0o700 });
    const directories = new Map<string, { file: FileHandle; path: string }>();
    const created: string[] = [];
    let complete = false;
    async function pin(key: string, directory: string) {
      const file = await open(directory, directoryOnly);
      directories.set(key, { file, path: directory });
      if (!isOwnerOnly(await file.stat({ bigint: true })))
        throw new LocalFileFault(3, "unsafe-directory");
      return file;
    }
    try {
      const root = await pin("", path);
      for (const [name, bytes] of files) {
        checkAbort(signal);
        const { parts, leaf } = pathParts(name);
        let directory = root;
        let key = "";
        for (const part of parts) {
          if (part === "" || part === ".")
            throw new LocalFileFault(2, "invalid-path");
          key += `/${part}`;
          const existing = directories.get(key);
          if (existing) directory = existing.file;
          else {
            const child = `${fdPath(directory)}/${part}`;
            await mkdir(child, { mode: 0o700 });
            try {
              directory = await pin(key, child);
            } catch (error) {
              if (!directories.has(key))
                await Promise.allSettled([rmdir(child)]);
              throw error;
            }
          }
        }
        const destination = `${fdPath(directory)}/${leaf}`;
        const file = await open(destination, "wx", 0o600);
        created.push(destination);
        try {
          await file.writeFile(bytes, { signal });
          const info = await file.stat({ bigint: true });
          if (!isOwnerOnly(info) || info.size !== BigInt(bytes.byteLength))
            throw new LocalFileFault(3, "file-io");
          await file.sync();
        } finally {
          await file.close();
        }
      }
      const { parts, leaf } = pathParts(index.name);
      if (parts.length !== 0) throw new LocalFileFault(2, "invalid-path");
      await stageNewFileAt(
        parent,
        `${fdPath(root)}/${leaf}`,
        signal,
        async (file) => {
          await file.writeFile(index.bytes, { signal });
          return index.bytes.byteLength;
        },
      );
      complete = true;
    } finally {
      if (!complete)
        await Promise.allSettled(created.map((file) => unlink(file)));
      for (const entry of Array.from(directories.values()).reverse()) {
        await Promise.allSettled([entry.file.close()]);
        if (!complete && entry.path !== path)
          await Promise.allSettled([rmdir(entry.path)]);
      }
      if (!complete) await Promise.allSettled([rmdir(path)]);
    }
  });
}

async function stageNewFile(
  name: string,
  signal: AbortSignal,
  write: (file: FileHandle) => Promise<number>,
): Promise<void> {
  return withParent(name, true, signal, (parent, path) =>
    stageNewFileAt(parent, path, signal, write),
  );
}

async function stageNewFileAt(
  parent: FileHandle,
  path: string,
  signal: AbortSignal,
  write: (file: FileHandle) => Promise<number>,
): Promise<void> {
  // Reject known collisions before spending space. Only the link commits.
  try {
    await lstat(path);
    throw new LocalFileFault(2, "output-exists");
  } catch (error) {
    if (errno(error) !== "ENOENT") throw error;
  }
  const scratch = await mkdtemp(`${fdPath(parent)}/.latchmap-`);
  const staged = `${scratch}/body`;
  try {
    const file = await open(staged, "wx", 0o600);
    try {
      checkAbort(signal);
      const size = await write(file);
      const info = await file.stat();
      const ownerCanRead = (info.mode & constants.S_IRUSR) !== 0;
      if (
        !info.isFile() ||
        info.size !== size ||
        !ownerCanRead ||
        (info.mode & 0o077) !== 0
      ) {
        throw new LocalFileFault(3, "file-io");
      }
      await file.sync();
    } finally {
      await file.close();
    }
    // No interrupt callback can run between this check and the commit.
    checkAbort(signal);
    linkSync(staged, path);
  } finally {
    // Never remove the destination. Cleanup after commit or failure is best effort.
    await Promise.allSettled([unlink(staged)]);
    await Promise.allSettled([rmdir(scratch)]);
  }
}
