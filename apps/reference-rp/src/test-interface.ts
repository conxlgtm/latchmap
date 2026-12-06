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
import { routineEpoch } from "./initial-policy.ts";
import { labAuthority } from "./lab-authority.ts";
import { LabFault, requireLabEnvironment, rpId } from "./lab-boundary.ts";
import {
  routineKey,
  scopedKey,
  type CoexistenceObservation,
} from "./routine-evidence.ts";
import { startLabHttp } from "./server.ts";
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
    async function listen(port: number) {
      const database = await openLabDatabase(directory);
      try {
        const server = await startLabHttp({
          port,
          verifyDatabase: () => database.verify(),
          authority: (origin) =>
            labAuthority(access, origin, now, () => witness),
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
      issueFirstCode: () => issueBootstrapGrant(access, now),
      activateRoutinePolicy: () => activateRoutineLab(directory, now),
      activateIncident: () => activateLabIncident(directory, now),
      reconcileIncident: () => reconcileLabIncident(directory, now),
      checkpoint: () => incidentCheckpoint(directory, "save"),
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
        const source = await access((client) =>
          readKey(client, sourceId, "active"),
        );
        if (source?.algorithm !== -7) notObserved();
        async function checkOriginal() {
          if (source === undefined) notObserved();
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
        const supported = [-257];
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
          candidate?.algorithm !== -257 ||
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
          if (state?.epoch !== routineEpoch) return undefined;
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
