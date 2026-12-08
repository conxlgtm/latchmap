import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "{fixtures,packages/*,apps/*}/{src,test}/**/*.{test,spec}.{ts,mts,cts,js,mjs,cjs}",
      "tools/test/**/*.test.ts",
    ],
    // macOS can return a temp path through /var. CLI fixtures need a physical path.
    env: { TMPDIR: realpathSync(tmpdir()) },
    expect: { requireAssertions: true },
    fileParallelism: false,
    maxWorkers: 1,
  },
});
