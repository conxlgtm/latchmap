import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const cli = fileURLToPath(
  new URL("vitest.mjs", import.meta.resolve("vitest/package.json")),
);
const config = resolve(import.meta.dirname, "../../vitest.config.ts");
const reporter = resolve(
  import.meta.dirname,
  "../required-fixture-reporter.ts",
);
const required =
  '"the input contains only its tag and two reserved account IDs"';
const source = new URL(
  "../../fixtures/src/synthetic-input.ts",
  import.meta.url,
);
const importInput =
  'import { makeSyntheticInput } from "../src/synthetic-input.ts";';
const checkIds =
  'expect(makeSyntheticInput().accountIds).toEqual(["latchmap:synthetic:account:1", "latchmap:synthetic:account:2"])';
const passing = `test(${required}, () => ${checkIds})`;
const control = `test("isolation control", () => {
  makeSyntheticInput().accountIds.pop();
  expect(makeSyntheticInput().accountIds).toContain("latchmap:synthetic:account:2");
})`;

test.each([
  ["skipped", `test.skip(${required}, () => {})`, "did not pass cleanly"],
  ["todo", `test.todo(${required})`, "did not pass cleanly"],
  ["removed", "", "Expected one required fixture test, found 0"],
  [
    "assertion removed",
    `test(${required}, () => { makeSyntheticInput() })`,
    "expected any number of assertion, but got none",
  ],
  [
    "duplicated",
    `${passing}\n${passing}`,
    "Expected one required fixture test, found 2",
  ],
  [
    "failed",
    `test(${required}, () => { throw new Error("reserved ID mismatch") })`,
    "reserved ID mismatch",
  ],
  [
    "expected failure",
    `test.fails(${required}, () => { throw new Error("expected failure") })`,
    "did not pass cleanly",
  ],
  [
    "passed only on retry",
    `let first = true; test(${required}, { retry: 1 }, () => {
      if (first) { first = false; throw new Error("first attempt failed") }
      ${checkIds}
    })`,
    "did not pass cleanly",
  ],
  [
    "passed with an optional skip",
    `${passing}\ntest.skip("optional", () => {})`,
    null,
  ],
])("%s required fixture result", (_case, declaration, diagnostic) => {
  const root = mkdtempSync(join(tmpdir(), "latchmap-required-fixture-"));
  try {
    const dir = join(root, "fixtures/test");
    mkdirSync(dir, { recursive: true });
    const src = join(root, "fixtures/src");
    mkdirSync(src, { recursive: true });
    copyFileSync(source, join(src, "synthetic-input.ts"));
    writeFileSync(
      join(dir, "synthetic-input.test.ts"),
      `${importInput}\n${declaration}\n${control}`,
    );
    writeFileSync(join(dir, "other.test.ts"), `${importInput}\n${passing}`);
    const run = spawnSync(
      process.execPath,
      [
        cli,
        "run",
        "--root",
        root,
        "--config",
        config,
        "--globals",
        "--reporter=default",
        `--reporter=${reporter}`,
      ],
      {
        cwd: root,
        env: { ...process.env, LATCHMAP_TEST_COUNTS: undefined },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    if (run.error) throw run.error;
    const output = run.stdout + run.stderr;
    expect(run.status, output).toBe(diagnostic === null ? 0 : 1);
    if (diagnostic !== null) expect(output).toContain(diagnostic);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
