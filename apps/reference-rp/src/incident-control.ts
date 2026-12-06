import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import {
  appendIncidentPolicy,
  baselinePolicyDigest,
  incidentEpoch,
  incidentPolicyPin,
  initialEpoch,
  matchesLabPolicyHead,
  matchesOrdinaryPrefix,
  routineEpoch,
} from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import {
  hasCode,
  privateDirectory,
  privateText,
  type LabMetadata,
} from "./lab-directory.ts";
import { inTransaction, postgresControl } from "./transaction.ts";

import { independentlyEnrolledSql } from "./incident-provenance.ts";

const anchorFile = "incident-anchor.json";

interface BaselineFloor {
  readonly epoch: typeof initialEpoch;
  readonly head: null;
  readonly digest: string;
}

interface IncidentFloor {
  readonly epoch: typeof incidentEpoch;
  readonly head: string;
  readonly digest: string;
  readonly effective: string;
}

function mismatch(): never {
  throw new LabFault("LAB_DISTRUST_HISTORY_MISMATCH", 3);
}

function floorText(
  lab: LabMetadata,
  floor: BaselineFloor | IncidentFloor,
): string {
  return `${JSON.stringify({ version: 1, runId: lab.runId, rp: rpId, ...floor })}\n`;
}

function baselineFloor(): BaselineFloor {
  return { epoch: initialEpoch, head: null, digest: baselinePolicyDigest() };
}

async function readFloor(
  lab: LabMetadata,
): Promise<BaselineFloor | IncidentFloor> {
  try {
    if (lab.version !== 2) mismatch();
    await privateDirectory(lab.directory);
    const text = await privateText(join(lab.directory, anchorFile));
    const baseline = baselineFloor();
    if (text === floorText(lab, baseline)) return baseline;
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "effective" in parsed &&
      typeof parsed.effective === "string"
    ) {
      const pin = incidentPolicyPin(parsed.effective);
      if (pin !== undefined) {
        const incident = {
          epoch: incidentEpoch,
          ...pin,
          effective: parsed.effective,
        } as const;
        if (text === floorText(lab, incident)) return incident;
      }
    }
  } catch {
    mismatch();
  }
  return mismatch();
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function writeNewFloor(path: string, text: string): Promise<void> {
  const file = await open(path, "wx", 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(text, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function initializeIncidentAnchor(
  lab: LabMetadata,
): Promise<void> {
  if (lab.version !== 2) mismatch();
  await privateDirectory(lab.directory);
  await writeNewFloor(
    join(lab.directory, anchorFile),
    floorText(lab, baselineFloor()),
  );
  await syncDirectory(lab.directory);
}

async function persistIncident(
  lab: LabMetadata,
  floor: IncidentFloor,
): Promise<void> {
  const temporary = join(lab.directory, `.incident-${randomUUID()}`);
  try {
    await writeNewFloor(temporary, floorText(lab, floor));
    await rename(temporary, join(lab.directory, anchorFile));
    await syncDirectory(lab.directory);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function checkMarker(
  client: Client,
  lab: LabMetadata,
  owner: boolean,
): Promise<void> {
  try {
    const { rows } = await client.query<{ run_id: string; scoped: boolean }>(
      `SELECT run_id, current_database() = 'latchmap_lab' AND inet_client_addr() IS NULL
         AND inet_server_addr() IS NULL AND (NOT $1::boolean OR
           (session_user = 'latchmap_admin' AND current_user = 'latchmap_admin')) AS scoped
       FROM latchmap_lab_meta.run_marker LIMIT 2`,
      [owner],
    );
    if (
      rows.length === 1 &&
      rows[0]?.run_id === lab.runId &&
      rows[0]?.scoped === true
    )
      return;
  } catch (error) {
    if (
      !hasCode(error, "42P01") &&
      !hasCode(error, "3F000") &&
      !hasCode(error, "42703")
    )
      throw error;
  }
  mismatch();
}

async function matchesPinnedHead(
  client: Client,
  floor: IncidentFloor,
): Promise<boolean> {
  return matchesLabPolicyHead(
    client,
    incidentEpoch,
    new Date(floor.effective),
    floor.effective,
  );
}

// The caller must keep the transaction open through its decision.
export async function checkIncidentAnchor(
  client: Client,
  lab: LabMetadata,
): Promise<void> {
  const { rows } = await client.query<{ epoch: number; restore_state: string }>(
    "SELECT epoch, restore_state FROM latchmap_rp.lock_policy($1)",
    [rpId],
  );
  const state = rows[0];
  if (state?.restore_state !== "verified") mismatch();
  await checkMarker(client, lab, false);
  const floor = await readFloor(lab);
  if (floor.epoch === incidentEpoch) {
    if (
      state.epoch !== incidentEpoch ||
      !(await matchesPinnedHead(client, floor))
    )
      mismatch();
  } else {
    if (state.epoch !== initialEpoch && state.epoch !== routineEpoch)
      mismatch();
    const { rows } = await client.query(
      "SELECT 1 FROM latchmap_rp.policy_history WHERE rp_id = $1 AND (epoch >= $2 OR kind = 'incident') LIMIT 1",
      [rpId, incidentEpoch],
    );
    if (rows.length !== 0) mismatch();
  }
}

async function quarantine(owner: Client, at: Date): Promise<void> {
  // In this lab a migration originates from ES256. Only proven first enrollments
  // can establish independent RS256 lineage. Missing receipts do not prove it.
  await owner.query(
    `UPDATE latchmap_rp.credentials AS credential
     SET lifecycle = 'quarantined', version = version + 1
     WHERE credential.rp_id = $1 AND credential.lifecycle IN ('pending', 'active')
       AND NOT (${independentlyEnrolledSql("credential", "$2")})`,
    [rpId, at],
  );
  await owner.query(
    `UPDATE latchmap_rp.sessions SET invalidated_at = GREATEST($2, last_seen_at)
     WHERE rp_id = $1 AND policy_epoch < $3 AND invalidated_at IS NULL`,
    [rpId, at, incidentEpoch],
  );
  await owner.query(
    `UPDATE latchmap_rp.challenges AS challenge SET state = 'expired'
     FROM latchmap_rp.operations AS operation
     WHERE (challenge.rp_id, challenge.account_id, challenge.operation_id) =
           (operation.rp_id, operation.account_id, operation.operation_id)
       AND operation.rp_id = $1 AND operation.policy_epoch < $2
       AND challenge.state IN ('issued', 'claimed')`,
    [rpId, incidentEpoch],
  );
  await owner.query(
    `WITH pending AS MATERIALIZED (
       SELECT rp_id, account_id, operation_id, state FROM latchmap_rp.operations
       WHERE rp_id = $1 AND policy_epoch < $3 AND state IN ('open','pending_proof','proved')
     ), closed AS (
       UPDATE latchmap_rp.operations AS operation
       SET state = 'cancelled', updated_at = GREATEST($2, operation.updated_at),
           version = version + 1, result_code = 'OPERATION_CANCELLED'
       FROM pending
       WHERE (operation.rp_id, operation.account_id, operation.operation_id) =
             (pending.rp_id, pending.account_id, pending.operation_id)
       RETURNING operation.rp_id, operation.account_id, operation.operation_id, operation.updated_at, pending.state
     )
     INSERT INTO latchmap_rp.events
       (rp_id,account_id,operation_id,policy_epoch,at,previous_state,next_state,reason)
     SELECT rp_id,account_id,operation_id,$3,updated_at,state,'cancelled','OPERATION_CANCELLED' FROM closed`,
    [rpId, at, incidentEpoch],
  );
  await owner.query(
    "DELETE FROM latchmap_rp.login_tickets WHERE rp_id = $1 AND policy_epoch < $2",
    [rpId, incidentEpoch],
  );
}

async function applyIncident(
  owner: Client,
  lab: LabMetadata,
  now: () => Date,
  action: "activate" | "reconcile",
): Promise<void> {
  const outcome = await inTransaction(postgresControl(owner), async () => {
    const { rows } = await owner.query<{
      epoch: number;
      restore_state: string;
    }>(
      "SELECT epoch, restore_state FROM latchmap_rp.policy_state WHERE rp_id = $1 FOR UPDATE",
      [rpId],
    );
    const state = rows[0];
    if (state?.restore_state !== "verified") mismatch();
    await checkMarker(owner, lab, true);
    const floor = await readFloor(lab);
    const at = now();
    if (!Number.isFinite(at.getTime())) mismatch();
    if (floor.epoch === incidentEpoch && at < new Date(floor.effective))
      mismatch();
    if (state.epoch === incidentEpoch) {
      if (
        action !== "reconcile" ||
        floor.epoch !== incidentEpoch ||
        !(await matchesPinnedHead(owner, floor))
      )
        mismatch();
      await quarantine(owner, new Date(floor.effective));
      return;
    }
    if (
      (state.epoch !== initialEpoch && state.epoch !== routineEpoch) ||
      !(await matchesOrdinaryPrefix(owner, state.epoch)) ||
      !(await matchesLabPolicyHead(owner, state.epoch, at))
    )
      mismatch();
    let effective: string;
    if (action === "activate") {
      if (floor.epoch !== initialEpoch) mismatch();
      effective = at.toISOString();
      const pin = incidentPolicyPin(effective);
      if (pin === undefined) mismatch();
      // Once the anchor advances, an interrupted database commit blocks serving.
      await persistIncident(lab, { epoch: incidentEpoch, ...pin, effective });
    } else {
      if (floor.epoch !== incidentEpoch) mismatch();
      effective = floor.effective;
      const effectiveAt = new Date(effective);
      if (!(await matchesLabPolicyHead(owner, state.epoch, effectiveAt)))
        mismatch();
      // The file was synced before rename, but activation might not have synced the directory.
      await syncDirectory(lab.directory);
    }
    await appendIncidentPolicy(owner, state.epoch, effective);
    await quarantine(owner, new Date(effective));
  });
  if (outcome.kind !== "committed") mismatch();
}

export async function activateIncident(
  owner: Client,
  lab: LabMetadata,
  now: () => Date,
): Promise<void> {
  await applyIncident(owner, lab, now, "activate");
}

export async function reconcileIncident(
  owner: Client,
  lab: LabMetadata,
  now: () => Date,
): Promise<void> {
  await applyIncident(owner, lab, now, "reconcile");
}
