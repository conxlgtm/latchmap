import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "{fixtures,packages/*,apps/*}/{src,test}/**/*.{test,spec}.{ts,mts,cts,js,mjs,cjs}",
      "tools/test/**/*.test.ts",
    ],
    expect: { requireAssertions: true },
    fileParallelism: false,
    maxWorkers: 1,
  },
});
