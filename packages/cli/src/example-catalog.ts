import { hash } from "node:crypto";
import manifest from "../package.json" with { type: "json" };

export const exampleIndex = "SHA256SUMS";
const prefix = "dist/examples/";

export const examplePaths = manifest.files
  .filter(
    (path) => path.startsWith(prefix) && path !== `${prefix}${exampleIndex}`,
  )
  .map((path) => path.slice(prefix.length))
  .sort();

export function exampleChecksums(
  files: ReadonlyMap<string, Uint8Array>,
): Buffer {
  return Buffer.from(
    Array.from(
      files,
      ([path, bytes]) => `${hash("sha256", bytes)}  ${path}\n`,
    ).join(""),
  );
}
