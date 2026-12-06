import type { InventoryData } from "@latchmap/adapters/contracts";
import {
  credentialPolicyKey,
  credentialPolicyLineage,
  type Evidence,
} from "@latchmap/auditor/account-view";
import {
  takeAccountBundles,
  type AccountGraph,
} from "@latchmap/core/inventory-model";
import {
  maxPopulationChildren,
  maxPopulationRows,
} from "@latchmap/core/population";
import { childBudget, lineageCost } from "./simulation-plan.ts";
import type { TimelineCredential, TimelineModel } from "./timeline-metrics.ts";

export type SnapshotAccount = AccountGraph<InventoryData>["accounts"][number];

export function loadSnapshot(inventory: InventoryData, checkpoint: () => void) {
  const graph = takeAccountBundles(inventory);
  const evidence = new Map<string, Evidence>();
  const evidenceCounts = new Map<string, number>();
  let visitedEvidence = 0;
  for (const row of graph.evidence) {
    if (row.account !== undefined)
      evidenceCounts.set(
        row.account,
        (evidenceCounts.get(row.account) ?? 0) + 1,
      );
    evidence.set(row.id, row);
    if (++visitedEvidence % 64 === 0) checkpoint();
  }
  let remaining = maxPopulationRows;
  for (const { account, credentials, methods, sessions } of graph.accounts) {
    checkpoint();
    let children =
      credentials.length +
      methods.length +
      sessions.length +
      (evidenceCounts.get(account.account) ?? 0);
    childBudget(children);
    let inherited: Set<string> | undefined;
    function countInherited(
      rows: readonly { readonly evidence: readonly string[] }[],
    ) {
      for (const row of rows) {
        checkpoint();
        for (const id of row.evidence) {
          if (evidence.get(id)?.account === undefined && !inherited?.has(id)) {
            (inherited ??= new Set()).add(id);
            childBudget(++children);
          }
        }
      }
    }
    countInherited(credentials);
    countInherited(methods);
    countInherited(sessions);
    remaining -= lineageCost(
      credentials,
      Math.min(maxPopulationChildren, remaining),
    );
  }
  checkpoint();
  return { graph, evidence };
}

export function snapshotAccount(
  bundle: SnapshotAccount,
  evidence: ReadonlyMap<string, Evidence>,
  now: number,
): TimelineModel {
  const ancestors = bundle.credentials.some(
    ({ authority }) => authority?.kind === "credential",
  )
    ? new Map(bundle.credentials.map((row) => [row.credential, row]))
    : undefined;
  const find = (subject: string) => ancestors?.get(subject);
  const credentials = bundle.credentials.map((row): TimelineCredential => {
    const identity = {
      rp: row.rp,
      account: row.account,
      subject: row.credential,
    };
    const key = credentialPolicyKey(row);
    return {
      ...identity,
      key,
      usable: row.usable,
      lifecycle: row.state === "quarantined" ? "unknown" : row.state,
      persistedAt: null,
      recordedPersistence: row.persisted,
      recordedAssertion: row.lastAssertion,
      assurance: {
        ...identity,
        at: null,
        uv: null,
        phishingResistant: null,
        approved: null,
        independent: null,
      },
      authority: credentialPolicyLineage(row, find, evidence, { now }, key),
    };
  });
  return { bundle, evidence, state: { credentials } };
}
