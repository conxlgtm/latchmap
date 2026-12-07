import { randomBytes } from "node:crypto";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { decideAuthority, lockAccount } from "./authority-scope.ts";
import { authorityLifetime, newToken } from "./authority-token.ts";
import { issueBootstrapGrant } from "./bootstrap-grant.ts";
import { readKey } from "./credential-store.ts";
import {
  activateLabIncident,
  activateRotationLab,
  activateRoutineLab,
  createLab,
  incidentCheckpoint,
  labStorage,
  openLabDatabase,
  reconcileLabIncident,
  resetLab,
  startLab,
  stopLab,
} from "./database.ts";
import { replacementAlgorithm } from "./initial-policy.ts";
import { labAuthority } from "./lab-authority.ts";
import { LabFault, requireLabEnvironment, rpId } from "./lab-boundary.ts";
import {
  routineKey,
  scopedKey,
  type CoexistenceObservation,
  type RoutineKey,
} from "./routine-evidence.ts";
import { startLabHttp } from "./server.ts";
import {
  migrationSnapshot,
  testDurableBoundary,
} from "./test-durable-boundary.ts";
import {
  prepareIndependentFixture,
  type IndependentFixture,
} from "./test-independent-fixture.ts";
import {
  makeAssertionOptions,
  makeRegistrationOptions,
  readAssertion,
  readRegistration,
  verifyAssertion,
  verifyRegistration,
} from "./webauthn.ts";

export type { MigrationSnapshot } from "./test-durable-boundary.ts";

type AssertionFixture = (
  options: PublicKeyCredentialRequestOptionsJSON,
) => unknown;
interface SeparateFixture {
  readonly sourceId: string;
  readonly original: AssertionFixture;
  readonly destination: {
    readonly create: (
      options: PublicKeyCredentialCreationOptionsJSON,
    ) => unknown;
    readonly get: AssertionFixture;
  };
}

function notObserved(): never {
  throw new LabFault("LAB_COEXISTENCE_NOT_OBSERVED", 3);
}

export async function observeTestCredentialFlags(directory: string) {
  const access = await labStorage(directory);
  const observed = await decideAuthority(access, async (client) => {
    const { rows } = await client.query<{
      counter: string;
      eligible: boolean;
      backedUp: boolean;
    }>(
      `SELECT signature_counter AS counter, backup_eligible AS eligible, backup_state AS "backedUp"
       FROM latchmap_rp.credentials WHERE rp_id = $1`,
      [rpId],
    );
    return rows;
  });
  if ("kind" in observed)
    throw new LabFault("LAB_TEST_CREDENTIAL_FLAGS_UNAVAILABLE", 3);
  return observed;
}

// Test-only boundary. The caller owns both isolated synthetic authenticators and acts as their account holder.
export async function startRoutineTestLab() {
  requireLabEnvironment(process.env);
  const directory = await createLab();
  let time = Date.parse("2027-01-30T12:00:00.000Z");
  const now = () => new Date(time);
  let witness: CoexistenceObservation | undefined;
  let observation: object | undefined;
  try {
    const access = await labStorage(directory);
    const boundary = testDurableBoundary(access);
    async function listen(port: number) {
      const database = await openLabDatabase(directory);
      try {
        const server = await startLabHttp({
          port,
          verifyDatabase: () => database.verify(),
          authority: (origin) =>
            labAuthority(boundary.access, origin, now, () => witness),
        });
        return { server, database };
      } catch (error) {
        await database.close();
        throw error;
      }
    }
    let running: Awaited<ReturnType<typeof listen>> | undefined =
      await listen(0);
    const { origin } = running.server;
    const port = Number(new URL(origin).port);
    async function stopHttp() {
      boundary.cancel();
      const current = running;
      running = undefined;
      observation = undefined;
      witness = undefined;
      if (current === undefined) return;
      try {
        await current.server.close();
      } finally {
        await current.database.close();
      }
    }
    function advance(milliseconds: number): void {
      if (
        !Number.isSafeInteger(milliseconds) ||
        milliseconds < 0 ||
        !Number.isSafeInteger(time + milliseconds)
      )
        throw new LabFault("LAB_INVALID_TEST_TIME");
      time += milliseconds;
    }
    return {
      origin,
      observedAt: () => now().toISOString(),
      async postgresVersion(): Promise<number> {
        const version = await access(async (client) => {
          const { rows } = await client.query<{ version: number }>(
            "SELECT current_setting('server_version_num')::integer AS version",
          );
          return rows[0]?.version;
        });
        if (version === undefined)
          throw new LabFault("LAB_TEST_DATABASE_VERSION_UNAVAILABLE", 3);
        return version;
      },
      issueFirstCode: () => issueBootstrapGrant(access, now),
      activateRoutinePolicy: () => activateRoutineLab(directory, now),
      activateRotationPolicy: () => activateRotationLab(directory, now),
      activateIncident: () => activateLabIncident(directory, now),
      reconcileIncident: () => reconcileLabIncident(directory, now),
      checkpoint: () => incidentCheckpoint(directory, "save"),
      pauseMigration: boundary.pauseMigration,
      migrationSnapshot: (operation: string) =>
        migrationSnapshot(access, operation),
      async restoreCheckpoint() {
        await stopHttp();
        await incidentCheckpoint(directory, "restore");
      },
      async restart() {
        await stopHttp();
        await stopLab(directory);
        await startLab(directory);
        running = await listen(port);
      },
      prepareIndependentAccount: (input: IndependentFixture) =>
        prepareIndependentFixture(access, origin, now, () => advance(1), input),
      async credentialCounts() {
        const counts = await decideAuthority(access, async (client) => {
          const { rows } = await client.query<{
            active: number;
            pending: number;
            quarantined: number;
            retired: number;
          }>(
            `SELECT
                  (count(*) FILTER (WHERE lifecycle = 'active'))::integer AS active,
                  (count(*) FILTER (WHERE lifecycle = 'pending'))::integer AS pending,
                  (count(*) FILTER (WHERE lifecycle = 'quarantined'))::integer AS quarantined,
                  (count(*) FILTER (WHERE lifecycle = 'retired'))::integer AS retired
                FROM latchmap_rp.credentials WHERE rp_id = $1`,
            [rpId],
          );
          return rows[0];
        });
        if (counts === undefined || "kind" in counts)
          throw new LabFault("LAB_FIXTURE_COUNTS_UNAVAILABLE", 3);
        return counts;
      },
      async evidence() {
        const result = await decideAuthority(access, async (client) => {
          const {
            rows: [policy],
          } = await client.query<{
            epoch: number;
            revision: string;
            digest: string;
          }>(
            `SELECT epoch, head_revision AS revision, encode(head_digest, 'hex') AS digest
             FROM latchmap_rp.policy_state WHERE rp_id = $1`,
            [rpId],
          );
          if (policy === undefined) return undefined;
          const { rows: credentials } = await client.query<{
            algorithm: number;
            lifecycle: RoutineKey["lifecycle"];
            proved: boolean;
          }>(
            `SELECT cose_algorithm AS algorithm, lifecycle, proved_at IS NOT NULL AS proved
             FROM latchmap_rp.credentials WHERE rp_id = $1 ORDER BY created_at, credential_ref`,
            [rpId],
          );
          return { policy, credentials };
        });
        if (result === undefined || "kind" in result)
          throw new LabFault("LAB_FIXTURE_EVIDENCE_UNAVAILABLE", 3);
        return result;
      },
      async witnessCoexistence(input: SeparateFixture): Promise<void> {
        const attempt = {};
        observation = attempt;
        witness = undefined;
        const startedAt = now().getTime();
        const sourceId = Buffer.from(input.sourceId, "base64url");
        if (
          sourceId.length === 0 ||
          sourceId.length > 1023 ||
          input.sourceId !== sourceId.toString("base64url")
        )
          notObserved();
        const binding = await decideAuthority(access, async (client) => {
          const source = await readKey(client, sourceId, "active");
          if (source?.algorithm !== -7) return undefined;
          const scope = await lockAccount(client, source.account, now);
          if (scope === undefined) return undefined;
          const algorithm = replacementAlgorithm(scope.epoch);
          if (algorithm === undefined) return undefined;
          return { source, epoch: scope.epoch, algorithm };
        });
        if (binding === undefined || "kind" in binding) notObserved();
        const { source, epoch, algorithm } = binding;
        async function checkOriginal() {
          const nonce = newToken();
          const assertion = readAssertion(
            await input.original(await makeAssertionOptions(nonce, [sourceId])),
          );
          if (
            assertion?.nonce !== nonce ||
            (await verifyAssertion(assertion, origin, source)) === undefined
          )
            notObserved();
        }
        await checkOriginal();
        // Keep the probe separate from the account so it cannot compete for its resident slot.
        const probeHandle = randomBytes(32);
        const registrationNonce = newToken();
        const supported = [algorithm];
        const result = readRegistration(
          await input.destination.create(
            await makeRegistrationOptions(
              probeHandle,
              registrationNonce,
              supported,
              [sourceId],
            ),
          ),
        );
        if (result?.nonce !== registrationNonce) notObserved();
        const candidate = await verifyRegistration(result, origin, supported);
        if (
          candidate?.algorithm !== algorithm ||
          scopedKey(candidate.algorithm, candidate.keyParameters) ===
            undefined ||
          candidate.credentialId.equals(sourceId)
        )
          notObserved();
        const proofNonce = newToken();
        const target = readAssertion(
          await input.destination.get(
            await makeAssertionOptions(proofNonce, [candidate.credentialId]),
          ),
        );
        if (
          target?.nonce !== proofNonce ||
          (await verifyAssertion(target, origin, {
            ...candidate,
            userHandle: probeHandle,
          })) === undefined
        )
          notObserved();
        await checkOriginal();
        const observed = await decideAuthority(access, async (client) => {
          const state = await lockAccount(client, source.account, now);
          if (state?.epoch !== epoch) return undefined;
          if (state.at.getTime() - startedAt >= authorityLifetime.challenge)
            return undefined;
          const current = await routineKey(
            client,
            state.account,
            source.reference,
          );
          if (
            current?.lifecycle !== "active" ||
            !current.root ||
            current.key.alg !== source.algorithm ||
            !current.credentialId.equals(sourceId)
          )
            return undefined;
          return {
            account: state.account,
            epoch: state.epoch,
            origin,
            source: source.reference,
            target: candidate.algorithm,
            observedAt: startedAt,
          };
        });
        if (
          observation !== attempt ||
          observed === undefined ||
          "kind" in observed
        )
          notObserved();
        witness = observed;
      },
      advance,
      async close(): Promise<void> {
        try {
          await stopHttp();
        } finally {
          await resetLab(directory);
        }
      },
    };
  } catch (error) {
    await resetLab(directory);
    throw error;
  }
}
