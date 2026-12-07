import { closeSync, constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { getSystemErrorName } from "node:util";

const operations = [
  "directory",
  "inspect",
  "create",
  "make",
  "removeFile",
  "removeDirectory",
  "exists",
  "link",
  "isLocalApfs",
  "isRestrictedAcl",
] as const;

type NativeBridge = {
  directory(parent: number, name: string): number;
  inspect(parent: number, name: string): number;
  create(parent: number, name: string): number;
  make(parent: number, name: string): number;
  removeFile(parent: number, name: string): number;
  removeDirectory(parent: number, name: string): number;
  exists(parent: number, name: string): number;
  link(
    parent: number,
    name: string,
    target: number,
    targetName: string,
  ): number;
  isLocalApfs(fd: number): number;
  isRestrictedAcl(fd: number): number;
};

const require = createRequire(import.meta.url);
let bridge: NativeBridge | undefined;

function isNativeBridge(value: unknown): value is NativeBridge {
  return (
    typeof value === "object" &&
    value !== null &&
    operations.every((name) => typeof Reflect.get(value, name) === "function")
  );
}

function native(): NativeBridge {
  // Native code cannot enforce Node's filesystem allowlists. Do not cross
  // into the bridge even if the caller explicitly allows loading addons.
  if (process.permission !== undefined)
    throw Object.assign(new Error("Native filesystem access is unavailable"), {
      code: "EOPNOTSUPP",
    });
  if (bridge !== undefined) return bridge;
  // The bundle and source checkout use fixed build locations, not input paths.
  const location = new URL(import.meta.url);
  const module = new URL(
    location.pathname.endsWith("/darwin-files.ts")
      ? "../../cli/dist/darwin-files.node"
      : "./darwin-files.node",
    location,
  );
  const value: unknown = require(fileURLToPath(module));
  if (!isNativeBridge(value))
    throw new Error("Invalid Darwin filesystem bridge");
  bridge = value;
  return value;
}

function check(result: number): number {
  if (result >= 0) return result;
  throw Object.assign(new Error("Local filesystem operation failed"), {
    code: getSystemErrorName(result),
  });
}

async function adopt(result: number, access: number): Promise<FileHandle> {
  const fd = check(result);
  try {
    // Darwin's /dev/fd duplicates an open descriptor. It does not resolve
    // a path relative to it. All relative operations stay in the bridge.
    return await open(`/dev/fd/${fd}`, access | constants.O_NONBLOCK);
  } finally {
    closeSync(fd);
  }
}

export const darwinFiles = {
  directory(parent: FileHandle, name: string): Promise<FileHandle> {
    return adopt(native().directory(parent.fd, name), constants.O_RDONLY);
  },
  inspect(parent: FileHandle, name: string): Promise<FileHandle> {
    return adopt(native().inspect(parent.fd, name), constants.O_RDONLY);
  },
  create(parent: FileHandle, name: string): Promise<FileHandle> {
    return adopt(native().create(parent.fd, name), constants.O_WRONLY);
  },
  make(parent: FileHandle, name: string): void {
    check(native().make(parent.fd, name));
  },
  removeFile(parent: FileHandle, name: string): void {
    check(native().removeFile(parent.fd, name));
  },
  removeDirectory(parent: FileHandle, name: string): void {
    check(native().removeDirectory(parent.fd, name));
  },
  exists(parent: FileHandle, name: string): boolean {
    return check(native().exists(parent.fd, name)) === 1;
  },
  link(
    source: FileHandle,
    sourceName: string,
    target: FileHandle,
    targetName: string,
  ): void {
    check(native().link(source.fd, sourceName, target.fd, targetName));
  },
  isLocalApfs(file: FileHandle): boolean {
    return check(native().isLocalApfs(file.fd)) === 1;
  },
  isRestrictedAcl(file: FileHandle): boolean {
    return check(native().isRestrictedAcl(file.fd)) === 1;
  },
};
