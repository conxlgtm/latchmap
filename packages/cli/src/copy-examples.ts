import { join } from "node:path";
import {
  LocalFileFault,
  publishExampleDirectory,
  readLocalFile,
} from "@latchmap/adapters/local-files";
import {
  exampleChecksums,
  exampleIndex,
  examplePaths,
} from "./example-catalog.ts";
import { CliFault } from "./fault.ts";

export async function copyExamples(
  out: string,
  signal: AbortSignal,
): Promise<void> {
  const root = join(import.meta.dirname, "examples");
  const limit = 2 * 1024 ** 2;
  const files = new Map<string, Uint8Array>();
  let remaining = limit;
  let expected: Uint8Array;
  try {
    for (const path of examplePaths) {
      const file = await readLocalFile(join(root, path), remaining, signal);
      files.set(path, file);
      remaining -= file.byteLength;
    }
    expected = await readLocalFile(join(root, exampleIndex), remaining, signal);
  } catch (error) {
    if (
      error instanceof LocalFileFault &&
      error.code !== "interrupted" &&
      error.code !== "unsupported-filesystem"
    )
      throw new CliFault(3, "EXAMPLES_DATA_INVALID");
    throw error;
  }
  const index = exampleChecksums(files);
  if (!index.equals(expected)) throw new CliFault(3, "EXAMPLES_DATA_INVALID");
  await publishExampleDirectory(
    out,
    files,
    { name: exampleIndex, bytes: index },
    signal,
  );
}
