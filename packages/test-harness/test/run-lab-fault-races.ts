import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { release } from "node:os";
import { startRoutineTestLab } from "../../../apps/reference-rp/src/test-interface.ts";
import {
  authenticator,
  challengeLifetimeMs,
  creationOptions,
  deny,
  es256,
  json,
  labHttp,
  object,
  requestOptions,
  rs256,
  sessionHeaders,
  string,
  type Session,
} from "./lab-software-fixture.ts";
import type { ReplayObservation } from "./lab-replay-contract.ts";

type IncidentCase = "distrust-independent" | "distrust-dependent";
const replay = process.argv.includes("--replay");
const replayResults: ReplayObservation[] = [];

type Lab = Awaited<ReturnType<typeof startRoutineTestLab>>;
type Http = ReturnType<typeof labHttp>;
type Device = ReturnType<typeof authenticator>;
type Target = Parameters<Lab["pauseMigration"]>[0];
type Pause = ReturnType<Lab["pauseMigration"]>;
type Action = NonNullable<Parameters<Pause["resume"]>[0]> | "terminate_backend";
type Snapshot = Awaited<ReturnType<Lab["migrationSnapshot"]>>;
type Credential = Snapshot["credentials"][number];

const opened = "OPERATION_OPENED";
const saved = "OPERATION_PENDING_PROOF";
const proved = "OPERATION_PROVED";
const cancelled = "OPERATION_CANCELLED";
const sourceKey: Credential = {
  algorithm: es256,
  lifecycle: "active",
  proved: true,
};
const independentKey: Credential = {
  algorithm: rs256,
  lifecycle: "active",
  proved: true,
};
const pendingKey: Credential = {
  algorithm: rs256,
  lifecycle: "pending",
  proved: false,
};
const trials = process.argv.includes("--smoke") ? 2 : 50;
const loginIssueWindowMs = 60_000;
let stage = "setup";

async function inLab<T>(
  exercise: (lab: Lab, http: Http) => Promise<T>,
): Promise<T> {
  const lab = await startRoutineTestLab();
  try {
    const result = await exercise(lab, labHttp(lab.origin));
    stage = "cleanup";
    return result;
  } finally {
    await lab.close();
  }
}

async function atBoundary(
  lab: Lab,
  target: Target,
  position: "before_commit" | "after_commit",
  request: () => Promise<Response>,
  observe: (pause: Pause) => Action | Promise<Action>,
) {
  const pause = lab.pauseMigration(target, position);
  const response = Promise.resolve().then(request);
  try {
    await Promise.race([
      pause.reached,
      response.then(() => {
        throw new Error("Request ended before boundary");
      }),
    ]);
    const action = await observe(pause);
    if (action === "terminate_backend") {
      assert.equal(
        await pause.terminateBackend(),
        true,
        "PostgreSQL did not confirm backend termination",
      );
    } else pause.resume(action);
    return await response;
  } finally {
    pause.resume(position === "before_commit" ? "rollback" : "commit");
    await Promise.allSettled([response]);
  }
}

async function expectConflict(response: Response) {
  assert.equal(response.headers.getSetCookie().length, 0);
  assert.deepEqual(await json(response, 409), { error: "already-issued" });
}

async function expectUnavailable(response: Response) {
  assert.equal(response.headers.getSetCookie().length, 0);
  const { error } = await json(response, 503);
  assert(error === "unavailable" || error === "unconfirmed");
  return error;
}

async function expectEffect(
  response: Response,
  state: "pending_proof" | "proved",
) {
  assert.equal(response.headers.getSetCookie().length, 0);
  assert.deepEqual(await json(response), { state });
  return state;
}

const registration = (state: string) => ({ purpose: "registration", state });
const proof = (state: string) => ({ purpose: "proof", state });
const quarantined = (credential: Credential): Credential => ({
  ...credential,
  lifecycle: "quarantined",
});

async function snapshot(lab: Lab, operation: string, expected: Snapshot) {
  const actual = await lab.migrationSnapshot(operation);
  assert.equal(actual.state, expected.state);
  assert.deepEqual(actual.events, expected.events);
  assert.deepEqual(actual.challenges, expected.challenges);
  // Initial credentials can share a timestamp in the independent fixture.
  const keyOrder = (key: Credential) =>
    `${key.algorithm}:${key.lifecycle}:${key.proved}`;
  assert.deepEqual(
    actual.credentials.map(keyOrder).sort(),
    expected.credentials.map(keyOrder).sort(),
  );
  return actual;
}

async function expectPrivateStatus(
  http: Http,
  source: Session,
  operation: string,
  kind: "open" | "pending_proof",
) {
  const view = await json(await http.read("/credentials", source));
  assert.deepEqual(view.replacement, { kind, operation, canAct: true });
}

async function enrollSource(
  lab: Lab,
  http: Http,
  original = authenticator(lab.origin, "ES256"),
) {
  const bootstrap = await sessionHeaders(
    await http.post("/bootstrap/redeem", { code: await lab.issueFirstCode() }),
  );
  const options = creationOptions(
    (
      await json(
        await http.post("/registration/options", { consent: true }, bootstrap),
      )
    ).options,
    [es256, rs256],
    [],
  );
  const credential = original.create(options);
  assert.deepEqual(
    await json(
      await http.post("/registration/finish", { credential }, bootstrap),
    ),
    { state: "pending_proof" },
  );
  lab.advance(1);
  const assertion = requestOptions(
    (await json(await http.post("/proof/options", {}, bootstrap))).options,
    [credential.id],
  );
  await http.assertCredentialSession(
    await sessionHeaders(
      await http.post(
        "/proof/finish",
        { credential: original.get(assertion) },
        bootstrap,
      ),
    ),
  );
  return { original, sourceId: credential.id, accountHandle: options.user.id };
}

async function sourceContext(
  lab: Lab,
  http: Http,
  original: Device,
  sourceId: string,
  destination: Device,
  independentId?: string,
) {
  const source = await sessionHeaders(await http.login(original, sourceId));
  await lab.witnessCoexistence({
    sourceId,
    original: original.get,
    destination,
  });
  const excluded =
    independentId === undefined ? [sourceId] : [sourceId, independentId];
  const start = (request: string, session = source) =>
    http.post(
      "/migrations/options",
      { consent: true, target: rs256, request },
      session,
    );
  async function parseStart(response: Response) {
    const result = await json(response);
    const rawOptions = object(result.options);
    const rows: unknown = rawOptions.excludeCredentials;
    assert(Array.isArray(rows));
    const ids = rows.map((row: unknown) => string(object(row).id));
    assert.deepEqual([...ids].sort(), [...excluded].sort());
    return {
      operation: string(result.operation),
      options: creationOptions(rawOptions, [rs256], ids),
    };
  }
  return { source, start, parseStart };
}

async function proofInput(
  http: Http,
  source: Session,
  operation: string,
  device: Device,
  id: string,
) {
  const response = await http.post(
    "/migrations/proof/options",
    { operation },
    source,
  );
  const credential = device.get(
    requestOptions((await json(response)).options, [id]),
  );
  assert.equal(credential.id, id);
  return { operation, credential };
}

async function verifyPendingAfterRestart(
  lab: Lab,
  http: Http,
  fixture: Awaited<ReturnType<typeof enrollSource>>,
  destination: Device,
  candidate: string,
  operation: string,
  before: Snapshot,
) {
  const label = stage;
  stage = `${label}:pending snapshot`;
  await snapshot(lab, operation, before);
  stage = `${label}:fresh source and coexistence`;
  const { source } = await sourceContext(
    lab,
    http,
    fixture.original,
    fixture.sourceId,
    destination,
  );
  await http.assertCredentialSession(source);
  stage = `${label}:unproved target login`;
  await deny(await http.login(destination, candidate));
  lab.advance(1);
  stage = `${label}:exact proof options`;
  const input = await proofInput(
    http,
    source,
    operation,
    destination,
    candidate,
  );
  stage = `${label}:persist exact proof`;
  await expectEffect(
    await http.post("/migrations/proof/finish", input, source),
    "proved",
  );
  stage = `${label}:proved target login`;
  await http.assertCredentialSession(
    await sessionHeaders(await http.login(destination, candidate)),
  );
  stage = `${label}:proved snapshot`;
  await snapshot(lab, operation, {
    state: "proved",
    events: [...before.events, proved],
    challenges: [...before.challenges, proof("consumed")],
    credentials: [sourceKey, independentKey],
  });
}

async function ordinaryRaces() {
  stage = "ordinary:setup";
  const completedAccounts = new Set<string>();
  let overlappingPairs = 0;
  let registrationDenials = 0;
  let losingCredentialLoginDenials = 0;
  let exactProofLogins = 0;
  let startConflicts = 0;
  let duplicateEffects = 0;
  await inLab(async (lab, http) => {
    stage = "ordinary:enroll-fresh-accounts";
    const fixtures = [];
    const enrolledAccounts = new Set<string>();
    for (let i = 0; i < trials + 4; i++) {
      const fixture = await enrollSource(lab, http);
      assert(
        !enrolledAccounts.has(fixture.accountHandle),
        "Repeated lab account",
      );
      enrolledAccounts.add(fixture.accountHandle);
      fixtures.push(fixture);
    }
    stage = "ordinary:activate-routine";
    await lab.activateRoutinePolicy();
    const pending = [];
    for (const [index, fixture] of fixtures.entries()) {
      // Each account gets its own run-wide login budget.
      lab.advance(loginIssueWindowMs);
      let destination = authenticator(lab.origin, "RS256");
      stage = `ordinary:${index + 1}:source-context`;
      const context = await sourceContext(
        lab,
        http,
        fixture.original,
        fixture.sourceId,
        destination,
      );
      const { source, start, parseStart } = context;
      const request = randomUUID();
      if (index < 2) {
        const tabs = [randomUUID(), randomUUID()];
        const winner = index === 0 ? tabs[0] : tabs[1];
        const loser = index === 0 ? tabs[1] : tabs[0];
        assert(winner !== undefined && loser !== undefined);
        stage = `start:tab-${index + 1}-first`;
        // Tabs in the same browser share the credential session, but not the request key.
        let other: Promise<Response> | undefined;
        let response: Response;
        try {
          response = await atBoundary(
            lab,
            { kind: "options", request: winner },
            "before_commit",
            () => start(winner),
            async (pause): Promise<Action> => {
              other = start(loser);
              void other.catch(() => {});
              await pause.waitForBlocked();
              return "commit";
            },
          );
          assert(other !== undefined);
          await expectConflict(await other);
          startConflicts++;
        } finally {
          if (other !== undefined) await Promise.allSettled([other]);
        }
        const { operation } = await parseStart(response);
        await expectPrivateStatus(http, source, operation, "open");
        await snapshot(lab, operation, {
          state: "open",
          events: [opened],
          challenges: [registration("issued")],
          credentials: [sourceKey],
        });
        continue;
      }
      const emptyOperation = {
        state: "open",
        events: [opened],
        challenges: [registration("issued")],
        credentials: [sourceKey],
      };

      stage = `ordinary:${index + 1}:open`;
      const { operation, options } = await parseStart(await start(request));
      await snapshot(lab, operation, emptyOperation);
      let candidate = destination.create(options);
      const submit = (credential = candidate) =>
        http.post("/migrations/finish", { operation, credential }, source);
      const expired = [];
      if (index < 4) {
        const killBackend = index === 3;
        const name = killBackend
          ? "save-backend-termination"
          : "claim-ack-loss";
        stage = `${name}:inject`;
        const reply = await atBoundary(
          lab,
          {
            kind: killBackend ? "registration_save" : "registration_claim",
            operation,
          },
          killBackend ? "before_commit" : "after_commit",
          () => submit(),
          () => (killBackend ? "terminate_backend" : "lose_ack"),
        );
        const reason = await expectUnavailable(reply);
        stage = `${name}:deny-reuse-before-expiry`;
        await snapshot(lab, operation, {
          state: "open",
          events: [opened],
          challenges: [registration("claimed")],
          credentials: [sourceKey],
        });
        await expectPrivateStatus(http, source, operation, "open");
        await deny(await submit());
        await expectConflict(await start(request));
        stage = `${name}:expire-and-resume`;
        lab.advance(challengeLifetimeMs + 1);
        const orphanDevice = destination;
        destination = authenticator(lab.origin, "RS256");
        await lab.witnessCoexistence({
          sourceId: fixture.sourceId,
          original: fixture.original.get,
          destination,
        });
        const fresh = await parseStart(await start(request));
        assert.equal(fresh.operation, operation);
        assert.notEqual(fresh.options.challenge, options.challenge);
        await deny(await submit());
        const orphan = candidate.id;
        candidate = destination.create(fresh.options);
        assert.notEqual(candidate.id, orphan);
        await expectEffect(await submit(), "pending_proof");
        await deny(await http.login(orphanDevice, orphan));
        expired.push(registration("expired"));
        console.log(
          JSON.stringify({
            case: name,
            faultReason: reason,
            ...(killBackend ? { backendStopConfirmed: true } : {}),
            expiredClaims: 1,
            replayDenials: 2,
            orphanLoginDenials: 1,
          }),
        );
      } else {
        stage = `registration-race:${index - 3}:overlap`;
        assert(options.user.id === fixture.accountHandle, "Wrong lab account");
        const contenderDevice = authenticator(lab.origin, "RS256");
        const contender = contenderDevice.create(options);
        assert.notEqual(contender.id, candidate.id);
        let other: Promise<Response> | undefined;
        try {
          const response = await atBoundary(
            lab,
            { kind: "registration_claim", operation },
            "before_commit",
            () => submit(),
            async (pause): Promise<Action> => {
              other = submit(contender);
              void other.catch(() => {});
              await pause.waitForBlocked();
              overlappingPairs++;
              return "commit";
            },
          );
          await expectEffect(response, "pending_proof");
          assert(other !== undefined);
          await deny(await other);
          registrationDenials++;
        } finally {
          if (other !== undefined) await Promise.allSettled([other]);
        }
        await deny(await http.login(contenderDevice, contender.id));
        losingCredentialLoginDenials++;
      }
      stage = `ordinary:${index + 1}:pending-state`;
      const expected = {
        state: "pending_proof",
        events: [opened, saved],
        challenges: [...expired, registration("consumed")],
        credentials: [sourceKey, pendingKey],
      };
      const committed = await snapshot(lab, operation, expected);
      await expectPrivateStatus(http, source, operation, "pending_proof");
      if (index >= 4) {
        duplicateEffects +=
          committed.events.length -
          expected.events.length +
          committed.challenges.length -
          expected.challenges.length +
          committed.credentials.length -
          expected.credentials.length;
        completedAccounts.add(fixture.accountHandle);
      }
      pending.push({
        fixture,
        destination,
        candidate: candidate.id,
        operation,
        expected,
      });
    }
    stage = "ordinary:restart-http-and-postgres";
    await lab.restart();
    for (const [index, row] of pending.entries()) {
      lab.advance(loginIssueWindowMs);
      stage = `ordinary:${index + 1}:restart-and-exact-proof`;
      await verifyPendingAfterRestart(
        lab,
        http,
        row.fixture,
        row.destination,
        row.candidate,
        row.operation,
        row.expected,
      );
      exactProofLogins++;
    }
  });
  console.log(
    JSON.stringify({
      case: "registration-races",
      cases: [
        "tab-one-start-first",
        "tab-two-start-first",
        "simultaneous-registration",
        "restart-exact-proof",
      ],
      startConflicts,
      postgresLockWaits: overlappingPairs + startConflicts,
      registrationTrials: completedAccounts.size,
      distinctFreshAccounts: completedAccounts.size,
      overlappingPairs,
      registrationDenials,
      duplicateEffects,
      losingCredentialLoginDenials,
      pendingLoginDenials: exactProofLogins,
      exactProofLogins,
    }),
  );
}

async function incidentRace(
  ceremony: "registration" | "proof",
  first: "incident" | "finish",
  replayCase?: IncidentCase,
) {
  const name = replayCase ?? `incident:${ceremony}:${first}-first`;
  stage = `${name}:setup`;
  const observation = await inLab(async (lab, http) => {
    const original = authenticator(lab.origin, "ES256");
    const independent =
      replayCase === "distrust-dependent"
        ? undefined
        : authenticator(lab.origin, "RS256");
    const destination = authenticator(lab.origin, "RS256");
    const { sourceId, independentId } =
      independent === undefined
        ? {
            sourceId: (await enrollSource(lab, http, original)).sourceId,
            independentId: undefined,
          }
        : await lab.prepareIndependentAccount({ original, independent });
    const initialCredentials =
      independentId === undefined ? [sourceKey] : [sourceKey, independentKey];
    await lab.activateRoutinePolicy();
    const { source, start, parseStart } = await sourceContext(
      lab,
      http,
      original,
      sourceId,
      destination,
      independentId,
    );
    const independentSession =
      independent === undefined || independentId === undefined
        ? undefined
        : await sessionHeaders(await http.login(independent, independentId));
    const { operation, options } = await parseStart(await start(randomUUID()));
    const candidate = destination.create(options);
    const registrationInput = { operation, credential: candidate };
    if (ceremony === "proof") {
      await expectEffect(
        await http.post("/migrations/finish", registrationInput, source),
        "pending_proof",
      );
      lab.advance(1);
    }
    const input =
      ceremony === "proof"
        ? await proofInput(http, source, operation, destination, candidate.id)
        : registrationInput;
    const before = (challengeState: "issued" | "claimed"): Snapshot =>
      ceremony === "proof"
        ? {
            state: "pending_proof",
            events: [opened, saved],
            challenges: [registration("consumed"), proof(challengeState)],
            credentials: [...initialCredentials, pendingKey],
          }
        : {
            state: "open",
            events: [opened],
            challenges: [registration(challengeState)],
            credentials: initialCredentials,
          };
    await snapshot(lab, operation, before("issued"));
    const path =
      ceremony === "proof" ? "/migrations/proof/finish" : "/migrations/finish";
    stage = `${name}:order-boundaries`;
    const incidentFirst = first === "incident";
    const target =
      ceremony === "proof"
        ? incidentFirst
          ? "proof_claim"
          : "proof_save"
        : incidentFirst
          ? "registration_claim"
          : "registration_save";
    let incident: Promise<void> | undefined;
    let finishReason: "denied" | "pending_proof" | "proved";
    let postgresLockWaits = 0;
    try {
      const response = await atBoundary(
        lab,
        { kind: target, operation },
        incidentFirst ? "after_commit" : "before_commit",
        () => http.post(path, input, source),
        async (pause): Promise<Action> => {
          if (incidentFirst) await snapshot(lab, operation, before("claimed"));
          lab.advance(1);
          incident = lab.activateIncident();
          void incident.catch(() => {});
          if (incidentFirst) await incident;
          else {
            await pause.waitForBlocked();
            postgresLockWaits++;
          }
          return "commit";
        },
      );
      assert(incident !== undefined);
      await incident;
      if (incidentFirst) {
        await deny(response);
        finishReason = "denied";
      } else {
        finishReason = await expectEffect(
          response,
          ceremony === "proof" ? "proved" : "pending_proof",
        );
      }
    } finally {
      if (incident !== undefined) await Promise.allSettled([incident]);
    }
    const events = [opened];
    const credentials = initialCredentials.map((key) =>
      key === sourceKey ? quarantined(key) : key,
    );
    if (ceremony === "proof" || !incidentFirst) {
      events.push(saved);
      credentials.push(
        quarantined(
          ceremony === "proof" && !incidentFirst ? independentKey : pendingKey,
        ),
      );
    }
    if (ceremony === "proof" && !incidentFirst) events.push(proved);
    events.push(cancelled);
    const challenges =
      ceremony === "proof"
        ? [
            registration("consumed"),
            proof(incidentFirst ? "expired" : "consumed"),
          ]
        : [registration(incidentFirst ? "expired" : "consumed")];
    const expected = { state: "cancelled", events, credentials, challenges };
    stage = `${name}:committed-state`;
    await snapshot(lab, operation, expected);
    stage = `${name}:restart-and-check-authority`;
    await lab.restart();
    const persisted = await snapshot(lab, operation, expected);
    stage = `${name}:stale sessions and finish`;
    await deny(await http.read("/session", source));
    let staleSessionDenials = 1;
    if (independentSession !== undefined) {
      await deny(await http.read("/session", independentSession));
      staleSessionDenials++;
    }
    await deny(await http.post(path, input, source));
    stage = `${name}:fresh policy denials`;
    const sourceLogin = await http.login(original, sourceId);
    await deny(sourceLogin);
    const targetLogin = await http.login(destination, candidate.id);
    await deny(targetLogin);
    let independentLogins = 0;
    if (independent !== undefined && independentId !== undefined) {
      stage = `${name}:fresh independent authority`;
      const fresh = await http.login(independent, independentId);
      await http.assertCredentialSession(await sessionHeaders(fresh));
      independentLogins++;
    }
    if (replayCase !== undefined) {
      stage = `${name}:replay policy and pending count`;
      const { policy } = await lab.evidence();
      assert.equal(policy.revision, "lab-emergency-es256-distrust");
      assert.match(policy.digest, /^[a-f0-9]{64}$/u);
      replayResults.push({
        case: replayCase,
        lane: "observed_software",
        at: lab.observedAt(),
        environment: [
          "nid-webauthn-emulator-0.2.18",
          "es256-rs256",
          `node-${process.versions.node}`,
          `postgres-${await lab.postgresVersion()}`,
          process.platform,
          process.arch,
          release(),
        ].join("_"),
        policyDigest: policy.digest,
        facts: {
          direct: independentLogins === 1 ? "yes" : "no",
          pending: persisted.credentials.filter(
            (key) => key.lifecycle === "pending",
          ).length,
        },
      });
      return undefined;
    }
    assert.equal(independentLogins, 1);
    return {
      case: name,
      postgresLockWaits,
      operation: persisted.state,
      finishReason,
      staleSessionDenials,
      freshLoginDenials: 2,
      staleFinishDenials: 1,
      independentLogins,
    };
  });
  if (observation !== undefined) console.log(JSON.stringify(observation));
}

try {
  if (replay) {
    await incidentRace("proof", "finish", "distrust-independent");
    await incidentRace("proof", "finish", "distrust-dependent");
    for (const observation of replayResults)
      console.log(JSON.stringify({ replay: observation }));
  } else {
    await ordinaryRaces();
    for (const ceremony of ["registration", "proof"] as const) {
      for (const first of ["incident", "finish"] as const)
        await incidentRace(ceremony, first);
    }
  }
} catch {
  process.stderr.write(`Local durable race check failed at ${stage}\n`);
  process.exitCode = 1;
}
