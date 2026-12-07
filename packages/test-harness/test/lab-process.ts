import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { observeTestCredentialFlags } from "../../../apps/reference-rp/src/test-interface.ts";

const entry = fileURLToPath(
  new URL("../../../apps/reference-rp/src/main.ts", import.meta.url),
);
const env = { PATH: process.env.PATH, PG17_BINDIR: process.env.PG17_BINDIR };

function lab(...args: string[]): string {
  const result = spawnSync(process.execPath, [entry, ...args], {
    env,
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(result.status, 0, `Lab ${args[0]} failed`);
  assert.equal(result.stderr, "");
  return result.stdout.trim();
}

export function openLab() {
  const directory = lab("init");
  assert(/^\/tmp\/latchmap-lab-[A-Za-z0-9]+$/u.test(directory));
  return {
    credentialFlags: () => observeTestCredentialFlags(directory),
    code() {
      const file = lab("bootstrap", directory);
      assert(dirname(file) === directory);
      return readFileSync(file, "utf8").trim();
    },
    restartDatabase() {
      lab("stop-db", directory);
      lab("start-db", directory);
    },
    async serve(port = "0") {
      const child = spawn(
        process.execPath,
        [entry, "serve", directory, "--port", port],
        { env, stdio: ["ignore", "pipe", "ignore"] },
      );
      const lines = createInterface({ input: child.stdout });
      const exited = once(child, "exit");
      async function finish(signal: "SIGTERM" | "SIGKILL") {
        if (child.exitCode === null && child.signalCode === null)
          child.kill(signal);
        lines.close();
        const outcome: readonly unknown[] = await exited;
        if (signal === "SIGTERM")
          assert.equal(outcome[0], 0, "Lab server did not stop cleanly");
        else
          assert.equal(
            outcome[1],
            signal,
            "The isolated lab server did not terminate",
          );
      }
      const stop = () => finish("SIGTERM");
      try {
        const ready: readonly unknown[] = await Promise.race([
          once(lines, "line", { signal: AbortSignal.timeout(10_000) }),
          exited.then(() => {
            throw new Error("Lab server did not start");
          }),
        ]);
        const [origin] = ready;
        assert(
          typeof origin === "string" &&
            /^http:\/\/localhost:[0-9]+$/u.test(origin),
        );
        return { origin, stop, crash: () => finish("SIGKILL") };
      } catch (error) {
        await stop();
        throw error;
      }
    },
    reset() {
      lab("reset", directory, "--confirm");
      assert(!existsSync(directory));
    },
  };
}
