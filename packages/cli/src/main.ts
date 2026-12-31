#!/usr/bin/env node
import type { Writable } from "node:stream";
import { failure, runCommand } from "./command.ts";
import { CliFault } from "./fault.ts";

function write(stream: Writable, text: string) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  // A failed stream write calls its callback and emits an error event.
  stream.once("error", reject);
  stream.write(text, (error) => {
    if (error) reject(error);
    else {
      stream.off("error", reject);
      resolve();
    }
  });
  return promise;
}

const controller = new AbortController();
let writingStream = false;
const interrupt = () => {
  controller.abort();
  // File cleanup is complete here. A full pipe need not accept another byte.
  if (writingStream) process.exit(130);
};
process.on("SIGINT", interrupt);
try {
  let result = await runCommand(
    process.argv.slice(2),
    controller.signal,
    process.stdout.isTTY === true,
    process.stdout.columns,
  );
  if (result.stdout) {
    writingStream = true;
    try {
      if (controller.signal.aborted) throw new CliFault(130, "interrupted");
      await write(process.stdout, result.stdout);
    } catch {
      result = failure(
        controller.signal.aborted
          ? new CliFault(130, "interrupted")
          : new CliFault(3, "stream-write"),
        "output",
      );
    }
  }
  process.exitCode = result.exitCode;
  if (result.stderr) {
    writingStream = true;
    try {
      await write(process.stderr, result.stderr);
    } catch {
      process.exitCode = controller.signal.aborted ? 130 : 3;
    }
  }
} finally {
  process.off("SIGINT", interrupt);
}
