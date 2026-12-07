import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  canonicalInventoryLines,
  defaultLimits,
} from "../../packages/adapters/src/contracts/index.ts";
import { withIndexedLocalInventory } from "../../packages/adapters/src/indexed-inventory.ts";
import { simulateIndexedSynthetic } from "../../packages/simulator/src/simulate.ts";
import { mixedScaleFixture, mixedScalePrefix } from "../scale-mixed-fixture.ts";

test("the mixed prefix retains overlapping facts and follows the fixed schedule", async () => {
  const control = mixedScalePrefix();
  expect(control).toEqual({
    accounts: 1_024,
    existing: {
      targets: 103,
      sources: 1_229,
      directMethods: 147,
      recoveryMethods: 94,
      unknownRecovery: 71,
      dormant: 256,
    },
    devices: { supported: 721, unsupported: 242, unknown: 61 },
    day10: { returns: 768, offers: 505, created: 475 },
    day40: { returns: 768, offers: 505, created: 474, committed: 473 },
    proved: 464,
    cutoff: { T: 567, O: 64, R: 37, N: 329, U: 27 },
    recoveryNeed: 393,
  });
  const fixture = mixedScaleFixture(control.accounts);
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-mixed-prefix-"));
  const path = join(dir.path, "prefix.ndjson");
  const lines = canonicalInventoryLines(
    { kind: "inventory", schemaVersion: "1.0", snapshot: fixture.snapshot },
    fixture.records,
  );
  writeFileSync(path, Array.from(lines).join(""), { mode: 0o600 });
  const signal = new AbortController().signal;
  const imported = await withIndexedLocalInventory(
    path,
    defaultLimits,
    signal,
    async (inventory) => {
      const zero = await inventory.account("demo", "0");
      expect(zero?.credentials.map(({ alg }) => alg)).toEqual([-7, -7, -257]);
      expect(zero?.methods.map(({ kind }) => kind)).toEqual([
        "direct",
        "recovery",
      ]);
      expect(zero?.coverage.recovery).toBe("complete");
      const unknown = await inventory.account("demo", "13");
      expect(unknown?.coverage.recovery).toBe("unknown");
      return simulateIndexedSynthetic(
        fixture.input,
        inventory,
        signal,
        fixture,
      );
    },
  );
  const run = imported?.value.result.replicates[0];
  assert(run);
  const at = (when: string, phase = "observation") => {
    const view = run.views.find(
      ({ at, phase: kind }) => at === when && kind === phase,
    );
    assert(view);
    return view;
  };

  const snapshot = at("2027-01-01T00:00:00.000Z", "after-boundary");
  expect(snapshot.metrics.activity.device).toEqual(control.devices);
  expect(snapshot.metrics.activity.dormant).toBe(control.existing.dormant);
  expect(snapshot.metrics.sources.registered).toBe(control.existing.sources);
  expect(snapshot.buckets.T).toBe(control.existing.targets);
  expect(snapshot.recovery).toEqual({ yes: 94, unknown: 71, no: 859 });

  expect(at("2027-01-10T12:00:00.000Z").progress).toMatchObject({
    ...control.day10,
    consented: control.day10.offers,
    persisted: 0,
    proved: 0,
  });
  const commit = at("2027-02-09T12:00:00.000Z");
  expect(commit.progress).toMatchObject({
    returns: control.day10.returns + control.day40.returns,
    offers: control.day10.offers + control.day40.offers,
    created: control.day10.created + control.day40.created,
    persisted: control.day40.committed,
    proved: 0,
  });
  expect(commit.pendingProof).toBe(control.day40.committed);
  const proof = at("2027-02-10T12:00:00.000Z");
  expect(proof.progress.proved).toBe(control.proved);
  expect(proof.pendingProof).toBe(control.day40.committed - control.proved);
  expect(run.faults).toMatchObject({
    registrationCommitFailures: 476,
    proofFailures: 9,
    stageOutages: { commit: control.day10.created },
  });
  expect(at("2027-03-02T00:00:00.000Z", "before-boundary").direct.no).toBe(0);
  expect(at("2027-03-02T00:00:00.000Z", "after-boundary").buckets).toEqual(
    control.cutoff,
  );
  expect(at("2027-03-31T23:59:59.999Z").buckets).toEqual(control.cutoff);
  expect(run.recoveryWorkload?.totals).toMatchObject({
    firstNeeds: control.recoveryNeed,
    completed: 0,
    unresolvedAtHorizon: control.recoveryNeed,
  });
});
