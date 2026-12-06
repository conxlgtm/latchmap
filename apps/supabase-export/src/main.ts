import { createSecretKey } from "node:crypto";
import { decodeAccountInventory } from "@latchmap/adapters/account-model";
import { defaultLimits } from "@latchmap/adapters/contracts";
import { LocalFileFault, publishFile } from "@latchmap/adapters/local-files";
import {
  ExportFault,
  options,
  privateBytes,
  readProfile,
  rejectAmbientOverrides,
} from "./input.ts";
import { exportSnapshot, mappingRevision } from "./snapshot.ts";

const deadlineMs = 20_000;
const deadline = performance.now() + deadlineMs;
const timeout = AbortSignal.timeout(deadlineMs);
const interruption = new AbortController();
const signal = AbortSignal.any([interruption.signal, timeout]);
const interrupt = () => interruption.abort();
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

try {
  const args = options(process.argv.slice(2));
  rejectAmbientOverrides(process.env);
  const profile = await readProfile(args.profilePath, signal);
  const keyBytes = await privateBytes("alias-key", args.keyPath, 32, signal);
  const key = (() => {
    try {
      if (keyBytes.length !== 32)
        throw new ExportFault("alias-key", "invalid-alias-key");
      return createSecretKey(keyBytes);
    } finally {
      keyBytes.fill(0);
    }
  })();
  const candidate = await exportSnapshot(profile, args.rp, key, args, signal);
  signal.throwIfAborted();
  const bytes = Buffer.from(`${JSON.stringify(candidate)}\n`, "utf-8");
  if (bytes.length > defaultLimits.maxInventoryBytes)
    throw new ExportFault("validation", "inventory-limit", 3);
  try {
    decodeAccountInventory(bytes, {
      maxBytes: defaultLimits.maxInventoryBytes,
      maxDepth: defaultLimits.maxDepth,
    });
  } catch {
    throw new ExportFault("validation", "invalid-inventory");
  }
  if (performance.now() >= deadline)
    throw new ExportFault("command", "timeout", 3);
  signal.throwIfAborted();
  try {
    await publishFile(args.outputPath, bytes, signal);
  } catch (error) {
    if (error instanceof LocalFileFault) {
      const code =
        error.code === "output-exists" ? "output-exists" : "output-rejected";
      throw new ExportFault("publish", code, error.exitCode === 3 ? 3 : 2);
    }
    throw error;
  }
  process.stdout.write(
    `${JSON.stringify({
      stage: "publish",
      code: "export-complete",
      mappingRevision,
      observedAccounts: candidate.accounts.length,
      observedCredentials: candidate.credentials.length,
      coverage: candidate.snapshot.coverage.accounts,
      intentionalExclusions: 0,
    })}\n`,
  );
} catch (error) {
  let fault =
    error instanceof ExportFault
      ? error
      : new ExportFault("command", "export-failed", 3);
  if (interruption.signal.aborted) {
    process.exitCode = 130;
    process.stderr.write('{"stage":"command","code":"interrupted"}\n');
  } else {
    if (timeout.aborted || performance.now() >= deadline)
      fault = new ExportFault("command", "timeout", 3);
    process.exitCode = fault.exitCode;
    process.stderr.write(
      `${JSON.stringify({ stage: fault.stage, code: fault.code })}\n`,
    );
  }
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
