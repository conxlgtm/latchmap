import { expect, test } from "vitest";
import { makeSyntheticInput } from "../src/synthetic-input.js";

test("the input contains only its tag and two reserved account IDs", () => {
  expect(makeSyntheticInput()).toStrictEqual({
    kind: "synthetic",
    accountIds: [
      "latchmap:synthetic:account:1",
      "latchmap:synthetic:account:2",
    ],
  });
});

test("removing an account in one input leaves the other input intact", () => {
  const first = makeSyntheticInput();
  const second = makeSyntheticInput();
  first.accountIds.pop();
  expect(second.accountIds).toContain("latchmap:synthetic:account:2");
});
