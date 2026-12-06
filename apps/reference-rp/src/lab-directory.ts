import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  rmdir,
} from "node:fs/promises";
import { join } from "node:path";
import { LabFault, requireLabEnvironment } from "./lab-boundary.ts";

const prefix = "/tmp/latchmap-lab-";

export interface LabMetadata {
  readonly version: 1 | 2;
  readonly directory: string;
  readonly runId: string;
  readonly runtimePassword: string;
  readonly dataDevice: string;
  readonly dataInode: string;
}

export function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function uid(): number {
  const user = process.getuid?.();
  if (process.platform !== "linux" || user === undefined || user === 0)
    throw new LabFault("LAB_PLATFORM");
  return user;
}

export function unsafe(): never {
  throw new LabFault("LAB_UNSAFE_DIRECTORY");
}

async function checkRoot(directory?: string): Promise<void> {
  requireLabEnvironment(process.env);
  uid();
  if (
    directory !== undefined &&
    (directory.length !== prefix.length + 6 ||
      !/^\/tmp\/latchmap-lab-[a-zA-Z0-9]{6}$/u.test(directory))
  )
    unsafe();
  const tmp = await lstat("/tmp");
  if (!tmp.isDirectory() || tmp.uid !== 0 || (tmp.mode & 0o1000) === 0)
    unsafe();
}

export async function privateDirectory(path: string): Promise<BigIntStats> {
  const stat = await lstat(path, { bigint: true });
  if (
    !stat.isDirectory() ||
    stat.uid !== BigInt(uid()) ||
    (stat.mode & 0o7777n) !== 0o700n
  )
    unsafe();
  return stat;
}

export async function privateText(path: string): Promise<string> {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== uid() ||
      stat.nlink !== 1 ||
      (stat.mode & 0o7777) !== 0o600 ||
      stat.size > 4096
    )
      unsafe();
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  }
}

export async function checkSocket(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isSocket() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o700)
    unsafe();
}

export async function newDirectory(): Promise<string> {
  await checkRoot();
  return mkdtemp(prefix);
}

export async function loadMetadata(directory: string): Promise<LabMetadata> {
  let value: unknown;
  try {
    value = JSON.parse(await privateText(join(directory, "lab.json")));
  } catch (error) {
    if (error instanceof LabFault) throw error;
    throw new LabFault("LAB_INVALID_METADATA");
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    (value.version !== 1 && value.version !== 2) ||
    !("directory" in value) ||
    value.directory !== directory ||
    !("runId" in value) ||
    !matches(value.runId, /^[a-f0-9]{32}$/u) ||
    !("runtimePassword" in value) ||
    !matches(value.runtimePassword, /^[a-f0-9]{64}$/u) ||
    !("dataDevice" in value) ||
    !matches(value.dataDevice, /^\d+$/u) ||
    !("dataInode" in value) ||
    !matches(value.dataInode, /^\d+$/u)
  ) {
    throw new LabFault("LAB_INVALID_METADATA");
  }
  const data = await privateDirectory(join(directory, "data"));
  if (
    value.dataDevice !== String(data.dev) ||
    value.dataInode !== String(data.ino)
  )
    unsafe();
  await privateDirectory(join(directory, "socket"));
  return {
    version: value.version,
    directory,
    runId: value.runId,
    runtimePassword: value.runtimePassword,
    dataDevice: value.dataDevice,
    dataInode: value.dataInode,
  };
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export async function safely<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof LabFault) throw error;
    throw new LabFault("LAB_STORAGE_FAILED");
  }
}

export async function withDirectory<T>(
  directory: string,
  operation: (lab: LabMetadata) => Promise<T>,
): Promise<T> {
  return safely(async () => {
    await checkRoot(directory);
    await privateDirectory(directory);
    const lock = join(directory, ".lifecycle");
    try {
      await mkdir(lock, { mode: 0o700 });
    } catch (error) {
      if (hasCode(error, "EEXIST")) throw new LabFault("LAB_DIRECTORY_BUSY");
      throw error;
    }
    try {
      return await operation(await loadMetadata(directory));
    } finally {
      // Reset removes the lock with the run directory.
      await rmdir(lock).catch((error: unknown) => {
        if (!hasCode(error, "ENOENT")) throw error;
      });
    }
  });
}

async function checkTree(root: string, device: bigint): Promise<void> {
  for (const name of await readdir(root)) {
    const path = join(root, name);
    const stat = await lstat(path, { bigint: true });
    if (
      stat.uid !== BigInt(uid()) ||
      stat.dev !== device ||
      (stat.mode & 0o077n) !== 0n
    )
      unsafe();
    if (stat.isDirectory()) await checkTree(path, device);
    else if (!stat.isFile() || stat.nlink !== 1n) unsafe();
  }
}

export async function checkOwnedTree(root: string): Promise<void> {
  const { dev } = await privateDirectory(root);
  const mounts = await readFile("/proc/self/mountinfo", "utf8");
  for (const line of mounts.split("\n")) {
    const mount = line.split(" ", 6)[4];
    if (mount === root || mount?.startsWith(`${root}/`)) unsafe();
  }
  await checkTree(root, dev);
}

export async function removeOwnedTree(root: string): Promise<void> {
  await checkOwnedTree(root);
  await rm(root, { recursive: true });
}
