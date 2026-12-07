import { writeFileSync } from "node:fs";
import type { Reporter, TestModule, TestRunEndReason } from "vitest/node";
import type { WorkspaceEvidence } from "./release-workspace.ts";

const file = "fixtures/test/synthetic-input.test.ts";
const name = "the input contains only its tag and two reserved account IDs";

export default class RequiredFixtureReporter implements Reporter {
  onTestRunEnd(
    modules: readonly TestModule[],
    _errors: readonly unknown[],
    reason: TestRunEndReason,
  ): void {
    const countsPath = process.env.LATCHMAP_TEST_COUNTS;
    if (countsPath !== undefined) {
      const counts = {
        passed: 0,
        failed: 0,
        skipped: 0,
        inconclusive: 0,
        retried: 0,
      };
      const histories: WorkspaceEvidence["histories"][number][] = [];
      const faults: WorkspaceEvidence["faults"][number][] = [];
      for (const module of modules) {
        for (const test of module.children.allTests()) {
          const { state } = test.result();
          if (test.attempts().length > 1) counts.retried++;
          if (test.options.fails) counts.inconclusive++;
          else if (
            state === "passed" ||
            state === "failed" ||
            state === "skipped"
          )
            counts[state]++;
          else counts.inconclusive++;
          if (
            state !== "passed" ||
            test.options.fails ||
            test.attempts().length !== 1
          )
            continue;
          const observed = test.meta().latchmapRelease;
          if (
            observed?.kind === "histories" &&
            module.relativeModuleId ===
              "packages/policy/test/replacement-histories.test.ts"
          )
            histories.push(observed.span);
          else if (
            observed?.kind === "fault" &&
            module.relativeModuleId ===
              (observed.fault === "ownership"
                ? "packages/policy/test/replacement-histories.test.ts"
                : "packages/simulator/test/finite-oracle.test.ts")
          )
            faults.push(observed.fault);
        }
      }
      writeFileSync(
        countsPath,
        `${JSON.stringify({ files: modules.length, ...counts, histories: histories.sort((a, b) => a.first - b.first), faults: faults.sort() } satisfies WorkspaceEvidence)}\n`,
        {
          flag: "wx",
          mode: 0o600,
        },
      );
    }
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
