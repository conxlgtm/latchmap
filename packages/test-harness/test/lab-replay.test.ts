import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeDocument } from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import {
  alteredReplay,
  ordinaryReplayCases,
  readReplayObservation,
  reconcileReplay,
  replayCases,
  type ReplayCase,
  type ReplayFacts,
  type ReplayObservation,
} from "./lab-replay-contract.ts";
import { predictReplay } from "./lab-replay-model.ts";
import { publishReplayReports } from "./lab-replay-report.ts";

const original = {
  direct: "yes",
  created: 0,
  persisted: 0,
  proved: 0,
  pending: 0,
  retired: 0,
  sourceLosses: 0,
} as const;
// Independent expectations for one owned synthetic account at each checkpoint.
const facts = {
  proved: { ...original, created: 1, persisted: 1, proved: 1 },
  refused: original,
  pending: { ...original, created: 1, persisted: 1, pending: 1 },
  rollback: { ...original, created: 1 },
  "source-loss": { ...original, direct: "no", created: 1, sourceLosses: 1 },
  "distrust-independent": { direct: "yes", pending: 0 },
  "distrust-dependent": { direct: "no", pending: 0 },
} satisfies Record<ReplayCase, ReplayFacts>;

const at = "2027-01-30T12:00:00.000Z";
const sources = replayCases.map((id): ReplayObservation => {
  const virtual = ordinaryReplayCases.some((candidate) => candidate === id);
  return {
    case: id,
    lane: virtual ? "observed_virtual" : "observed_software",
    environment: virtual ? "synthetic-chromium" : "synthetic-nid",
    policyDigest: (virtual ? "a" : "b").repeat(64),
    at,
    facts: facts[id],
  };
});

test("fixed replay histories agree and a changed pending count stays visible in a saved report", () => {
  const observed = reconcileReplay(sources, predictReplay);
  expect(observed.map(({ differences }) => differences)).toEqual([
    [],
    [],
    [],
    [],
    [],
    [],
    [],
  ]);
  expect(
    observed
      .filter(({ comparison }) => comparison === "outcome-only")
      .map(({ observed }) => observed.case),
  ).toEqual(["refused", "source-loss"]);
  const altered = alteredReplay(observed);
  expect(
    altered
      .filter(({ differences }) => differences.length > 0)
      .map(({ observed, differences }) => [observed.case, differences]),
  ).toEqual([["pending", ["pending"]]]);
  expect(
    observed.find(({ observed }) => observed.case === "pending")?.observed.facts
      .pending,
  ).toBe(1);
  using output = mkdtempDisposableSync(join(tmpdir(), "latchmap-replay-ci-"));
  publishReplayReports(output.path, observed, altered);
  const assessment = decodeDocument(
    readFileSync(join(output.path, "assessment.json")),
  );
  if (assessment.kind !== "result")
    throw new Error("Expected an assessment bundle");
  expect(assessment.payload.report).toMatchObject({
    integration: {
      tests: {
        observed: "untested",
        targets: [{ id: "server-assertion-es256", state: "untested" }],
        samples: [{ status: "unmatched", reasons: ["scope"] }],
      },
    },
  });
  const alteredFile = readFileSync(
    join(output.path, "reconciliation-altered.json"),
    "utf8",
  );
  expect(JSON.parse(alteredFile)).toMatchObject({
    control: "altered",
    assessment: {
      role: "separate-synthetic-example",
      digest: assessment.payloadDigest,
    },
    results: expect.arrayContaining([
      {
        ...altered.find(({ observed }) => observed.case === "pending"),
        differences: ["pending"],
      },
    ]),
  });
  const html = readFileSync(
    join(output.path, "assessment-altered.html"),
    "utf8",
  );
  expect(html).toMatch(/data-match="no"[^>]*><th scope="row">pending<\/th>/u);
  expect(html).toContain("pending (0 observed, 1 modeled)");
  const decision = decodeDocument(
    readFileSync(join(output.path, "assessment-check.json")),
  );
  expect(decision).toMatchObject({
    kind: "check-result",
    disposition: { execution: "complete", gate: "fail" },
    payload: { conditions: [{ reason: "TEST_OBSERVATION_MISSING" }] },
  });
}, 15_000);

test("unknown access is distinct from refusal, and missing or foreign-lane data never passes", () => {
  const loss = sources.find((row) => row.case === "source-loss");
  if (loss === undefined)
    throw new Error("Missing independent source-loss fixture");
  const changed: ReplayObservation = {
    ...loss,
    facts: { ...loss.facts, direct: "unknown" },
  };
  const rows = reconcileReplay(
    sources.map((row) => (row === loss ? changed : row)),
    predictReplay,
  );
  expect(
    rows.find(({ observed }) => observed.case === loss.case)?.differences,
  ).toEqual(["direct"]);
  expect(() => reconcileReplay(sources.slice(1), predictReplay)).toThrow(
    "Missing lab case: proved",
  );
  expect(() => reconcileReplay([...sources, loss], predictReplay)).toThrow(
    "Duplicate lab case: source-loss",
  );
  expect(() =>
    readReplayObservation({ ...loss, lane: "observed_physical" }),
  ).toThrow("Invalid synthetic lab observation");
  expect(() =>
    readReplayObservation({
      ...loss,
      facts: { ...loss.facts, sourceLosses: undefined },
    }),
  ).toThrow("Invalid synthetic lab observation");
});
