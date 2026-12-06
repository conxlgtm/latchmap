import type { Reporter, TestModule, TestRunEndReason } from "vitest/node";

const file = "fixtures/test/synthetic-input.test.ts";
const name = "the input contains only its tag and two reserved account IDs";

export default class RequiredFixtureReporter implements Reporter {
  onTestRunEnd(
    modules: readonly TestModule[],
    _errors: readonly unknown[],
    reason: TestRunEndReason,
  ): void {
    if (reason !== "passed") return; // Keep Vitest's original failure.

    let matches = 0;
    for (const module of modules) {
      if (module.relativeModuleId !== file) continue;
      for (const test of module.children.tests()) {
        if (test.name !== name) continue;
        matches++;
        const state = test.result().state;
        if (
          state !== "passed" ||
          test.options.fails ||
          test.attempts().some((attempt) => attempt.state !== "passed")
        ) {
          throw new Error(
            `Required fixture test did not pass cleanly: ${file} > ${name} (${state})`,
          );
        }
      }
    }
    if (matches !== 1) {
      throw new Error(
        `Expected one required fixture test, found ${matches}: ${file} > ${name}`,
      );
    }
  }
}
