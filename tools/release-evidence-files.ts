import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseStrictJson } from "../packages/adapters/src/contracts/json.ts";
import { isReleaseLane, RELEASE_MATRIX } from "./release-matrix.ts";
import type { ReleaseLane } from "./release-matrix.ts";

export const receiptSuffix = ".receipt.json";
const maximumReceiptBytes = 16 * 1024;
type Group = ReleaseLane | "linux";
const groups = new Map<string, Group>([
  ["latchmap-linux-receipts", "linux"],
  ["latchmap-cli-darwin-arm64-receipts", "cli-darwin-arm64"],
  ["latchmap-cli-win32-x64-receipts", "cli-win32-x64"],
  ["latchmap-scale-receipts", "performance-smoke"],
]);

function readReleaseBytes(path: string): Buffer {
  const stats = lstatSync(path);
  assert(stats.isFile() && stats.size > 0 && stats.size <= maximumReceiptBytes);
  return readFileSync(path);
}

function parseReleaseBytes(bytes: Buffer): unknown {
  return parseStrictJson(bytes, {
    maxBytes: maximumReceiptBytes,
    maxDepth: 16,
  });
}

export function readReleaseJson(path: string): unknown {
  return parseReleaseBytes(readReleaseBytes(path));
}

type Collection =
  | {
      readonly ok: true;
      readonly receipts: readonly unknown[];
      readonly index: string;
    }
  | {
      readonly ok: false;
      readonly code: "invalid_receipt" | "unknown_lane" | "duplicate_receipt";
      readonly lane?: ReleaseLane;
    };

export function collectReleaseReceipts(
  directory: string,
  scope?: { readonly revision: string; readonly batch: string },
): Collection {
  if (!lstatSync(directory).isDirectory())
    return { ok: false, code: "invalid_receipt" };
  const selected = new Map<ReleaseLane, { path: string; group?: Group }>();
  function add(
    name: string,
    source: string,
    group?: Group,
  ): Collection | undefined {
    if (!name.endsWith(receiptSuffix))
      return { ok: false, code: "invalid_receipt" };
    const lane = name.slice(0, -receiptSuffix.length);
    if (!isReleaseLane(lane)) return { ok: false, code: "unknown_lane" };
    if (selected.has(lane))
      return { ok: false, code: "duplicate_receipt", lane };
    selected.set(lane, {
      path: join(source, name),
      ...(group === undefined ? {} : { group }),
    });
    return undefined;
  }
  for (const name of readdirSync(directory)) {
    if (name.endsWith(receiptSuffix)) {
      const error = add(name, directory);
      if (error !== undefined) return error;
    } else if (name === "receipts") {
      const incoming = join(directory, name);
      if (!lstatSync(incoming).isDirectory())
        return { ok: false, code: "invalid_receipt" };
      for (const artifact of readdirSync(incoming)) {
        const group = groups.get(artifact);
        const source = join(incoming, artifact);
        if (group === undefined || !lstatSync(source).isDirectory())
          return { ok: false, code: "invalid_receipt" };
        for (const receipt of readdirSync(source)) {
          const error = add(receipt, source, group);
          if (error !== undefined) return error;
        }
      }
    }
  }
  const receipts: unknown[] = [];
  const digests: [string, string][] = [];
  for (const [lane, item] of selected) {
    if (
      item.group === "linux"
        ? RELEASE_MATRIX.lanes[lane].platform !== "linux" ||
          lane === "performance-smoke"
        : item.group !== undefined && item.group !== lane
    )
      return { ok: false, code: "invalid_receipt", lane };
    let value: unknown;
    let bytes: Buffer;
    try {
      bytes = readReleaseBytes(item.path);
      value = parseReleaseBytes(bytes);
    } catch {
      return { ok: false, code: "invalid_receipt", lane };
    }
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.hasOwn(value, "lane") ||
      !("lane" in value) ||
      value.lane !== lane
    )
      return { ok: false, code: "invalid_receipt", lane };
    if (
      scope !== undefined &&
      (!("revision" in value) ||
        value.revision !== scope.revision ||
        !("batch" in value) ||
        value.batch !== scope.batch)
    )
      return { ok: false, code: "invalid_receipt", lane };
    receipts.push(value);
    digests.push([`${lane}${receiptSuffix}`, hash("sha256", bytes)]);
  }
  digests.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const index = Object.fromEntries(digests);
  return { ok: true, receipts, index: `${JSON.stringify(index)}\n` };
}
