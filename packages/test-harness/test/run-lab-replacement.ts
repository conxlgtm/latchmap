import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import {
  AuthenticatorEmulator,
  PasskeysCredentialsMemoryRepository,
  WebAuthnEmulator,
} from "nid-webauthn-emulator";
import { startRoutineTestLab } from "../../../apps/reference-rp/src/test-interface.ts";

const es256 = -7;
const rs256 = -257;
const challengeLifetimeMs = 120_000;
const replacementProofLifetimeMs = 300_000;
const sessionCookie = "__Host-latchmap_session";
const csrfCookie = "__Host-latchmap_csrf";
const loginCookie = "__Host-latchmap_login";

let stage = "setup";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  assert(isObject(value));
  return value;
}

function string(value: unknown): string {
  assert(typeof value === "string" && value.length > 0);
  return value;
}

async function json(response: Response, expected = 200) {
  assert.equal(response.status, expected);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return object(await response.json());
}

async function deny(response: Response, expected: 400 | 403 | 409 = 403) {
  assert.equal(response.headers.getSetCookie().length, 0);
  const body = await json(response, expected);
  if (expected === 400) assert.deepEqual(body, { error: "bad_request" });
  if (expected === 403) assert.deepEqual(body, { error: "denied" });
}

function cookieValue(response: Response, name: string) {
  const prefix = `${name}=`;
  const header = response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith(prefix));
  assert(header !== undefined && header.includes("; Secure;"));
  return string(header.slice(prefix.length).split(";", 1)[0]);
}

interface Session {
  cookie: string;
  "x-latchmap-csrf": string;
}

async function sessionHeaders(response: Response): Promise<Session> {
  const body = await json(response);
  const session = cookieValue(response, sessionCookie);
  const csrf = cookieValue(response, csrfCookie);
  assert.equal(csrf, body.csrf);
  return {
    cookie: `${sessionCookie}=${session}; ${csrfCookie}=${csrf}`,
    "x-latchmap-csrf": csrf,
  };
}

function credentialList(ids: readonly string[]) {
  return ids.map((id) => ({ id, type: "public-key" as const }));
}

function creationOptions(
  value: unknown,
  algorithms: readonly number[],
  excludedIds: readonly string[],
): PublicKeyCredentialCreationOptionsJSON {
  const options = object(value);
  const user = object(options.user);
  const rp = object(options.rp);
  const selection = object(options.authenticatorSelection);
  const params = algorithms.map((alg) => ({
    type: "public-key" as const,
    alg,
  }));
  const exclusions = credentialList(excludedIds);
  assert.equal(rp.id, "localhost");
  assert.equal(selection.residentKey, "required");
  assert.equal(selection.userVerification, "required");
  assert.equal(options.attestation, "none");
  assert.deepEqual(options.pubKeyCredParams, params);
  assert.deepEqual(options.excludeCredentials ?? [], exclusions);
  return {
    challenge: string(options.challenge),
    rp: { id: rp.id, name: string(rp.name) },
    user: {
      id: string(user.id),
      name: string(user.name),
      displayName: string(user.displayName),
    },
    pubKeyCredParams: params,
    excludeCredentials: exclusions,
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    attestation: "none",
  };
}

function requestOptions(
  value: unknown,
  allowedIds: readonly string[],
): PublicKeyCredentialRequestOptionsJSON {
  const options = object(value);
  const allowed = credentialList(allowedIds);
  assert.equal(options.rpId, "localhost");
  assert.equal(options.userVerification, "required");
  assert.deepEqual(options.allowCredentials ?? [], allowed);
  return {
    challenge: string(options.challenge),
    rpId: options.rpId,
    userVerification: "required",
    allowCredentials: allowed,
  };
}

function authenticator(origin: string, algorithm: "ES256" | "RS256") {
  const repository = new PasskeysCredentialsMemoryRepository();
  let cancelCreation = false;
  let creationDeclined = false;
  const device = new WebAuthnEmulator(
    new AuthenticatorEmulator({
      algorithmIdentifiers: [algorithm],
      credentialsRepository: repository,
      signCounterIncrement: 0,
      verifications: { userPresent: true, userVerified: true },
      userMakeCredentialInteraction: () => {
        if (cancelCreation) {
          creationDeclined = true;
          return undefined;
        }
        return { options: { uv: true, up: true } };
      },
    }),
  );
  // Use the verifier's exported JSON types at the emulator boundary.
  const create: (
    options: PublicKeyCredentialCreationOptionsJSON,
  ) => RegistrationResponseJSON = device.createJSON.bind(device, origin);
  const get: (
    options: PublicKeyCredentialRequestOptionsJSON,
  ) => AuthenticationResponseJSON = device.getJSON.bind(device, origin);
  return {
    create,
    get,
    cancel(options: PublicKeyCredentialCreationOptionsJSON) {
      const before = repository.loadCredentials().length;
      creationDeclined = false;
      cancelCreation = true;
      try {
        assert.throws(() => create(options), { name: "NotAllowedError" });
      } finally {
        cancelCreation = false;
      }
      assert(creationDeclined);
      assert.equal(repository.loadCredentials().length, before);
    },
  };
}

function assertPasskeys(
  view: Record<string, unknown>,
  states: readonly ("active" | "pending" | "retired")[],
) {
  const passkeys: unknown = view.passkeys;
  assert(Array.isArray(passkeys));
  const rows = passkeys.map(object);
  assert.deepEqual(rows.map((row) => row.state).sort(), [...states].sort());
  for (const row of rows) {
    if (row.state === "pending") assert.equal(row.lastProof, null);
    else assert(Number.isFinite(Date.parse(string(row.lastProof))));
  }
}

async function exercise(scenario: "expiry" | "retirement") {
  stage = `${scenario}:setup`;
  const lab = await startRoutineTestLab();
  try {
    const { origin } = lab;
    const url = new URL(origin);
    assert.equal(url.hostname, "localhost");
    assert.equal(url.origin, origin);
    const original = authenticator(origin, "ES256");
    const destination = authenticator(origin, "RS256");
    const post = (path: string, body: object, headers?: Session) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, ...headers },
        body: JSON.stringify(body),
        redirect: "error",
      });
    const read = (path: string, headers: { cookie: string }) =>
      fetch(`${origin}${path}`, {
        headers: { cookie: headers.cookie },
        redirect: "error",
      });

    async function login(driver: typeof original, id: string) {
      const response = await post("/authentication/options", {});
      const options = requestOptions((await json(response)).options, []);
      const cookie = cookieValue(response, loginCookie);
      // Select the fixture key even when the device also has a preflight key.
      const credential = driver.get({
        ...options,
        allowCredentials: credentialList([id]),
      });
      assert.equal(credential.id, id);
      return post(
        "/authentication/finish",
        { credential },
        {
          cookie: `${loginCookie}=${cookie}`,
          "x-latchmap-csrf": options.challenge,
        },
      );
    }

    async function assertCredentialSession(session: Session) {
      assert.deepEqual(await json(await read("/session", session)), {
        authority: "credential",
      });
    }

    function list(session: Session) {
      return read("/credentials", session).then((response) => json(response));
    }

    stage = `${scenario}:first-enrollment`;
    const bootstrap = await sessionHeaders(
      await post("/bootstrap/redeem", { code: await lab.issueFirstCode() }),
    );
    const firstOptions = creationOptions(
      (
        await json(
          await post("/registration/options", { consent: true }, bootstrap),
        )
      ).options,
      [es256, rs256],
      [],
    );
    const firstCredential = original.create(firstOptions);
    const sourceId = firstCredential.id;
    const firstRegistration = await post(
      "/registration/finish",
      { credential: firstCredential },
      bootstrap,
    );
    assert.equal((await json(firstRegistration)).state, "pending_proof");
    assertPasskeys(await list(bootstrap), ["pending"]);
    lab.advance(1);
    const firstProof = requestOptions(
      (await json(await post("/proof/options", {}, bootstrap))).options,
      [sourceId],
    );
    const baseline = await sessionHeaders(
      await post(
        "/proof/finish",
        { credential: original.get(firstProof) },
        bootstrap,
      ),
    );
    const firstView = await list(baseline);
    assertPasskeys(firstView, ["active"]);
    assert.equal(firstView.replacement, null);

    stage = `${scenario}:old-only-hold`;
    await lab.activateRoutinePolicy();
    await deny(await read("/session", baseline));
    let source = await sessionHeaders(await login(original, sourceId));
    const held = await list(source);
    assertPasskeys(held, ["active"]);
    assert.deepEqual(held.replacement, {
      kind: "held",
      reason: "coexistence_unconfirmed",
    });
    assert.equal(held.canEnroll, false);
    const selection = () => ({
      consent: true,
      target: rs256,
      request: randomUUID(),
    });
    await deny(await post("/migrations/options", selection(), source));
    const stillHeld = await list(source);
    assertPasskeys(stillHeld, ["active"]);
    assert.deepEqual(stillHeld.replacement, held.replacement);

    stage = `${scenario}:separate-authenticators`;
    const witness = {
      sourceId,
      original: original.get,
      destination,
    };
    await lab.witnessCoexistence(witness);
    if (scenario === "retirement") {
      stage = `${scenario}:stale-coexistence-observation`;
      await assert.rejects(
        lab.witnessCoexistence({
          ...witness,
          destination: {
            create: destination.create,
            get(options) {
              lab.advance(challengeLifetimeMs);
              return destination.get(options);
            },
          },
        }),
        { code: "LAB_COEXISTENCE_NOT_OBSERVED" },
      );
      assert.deepEqual((await list(source)).replacement, held.replacement);
      await deny(await post("/migrations/options", selection(), source));
      await lab.witnessCoexistence(witness);
    }
    const offer = object((await list(source)).replacement);
    assert.equal(offer.kind, "offer");
    const targets: unknown = offer.targets;
    assert(Array.isArray(targets));
    assert.equal(targets.length, 1);
    const target = object(targets[0]);
    assert.equal(target.id, rs256);
    string(target.label);

    async function openReplacement() {
      const result = await json(
        await post("/migrations/options", selection(), source),
      );
      const options = creationOptions(result.options, [rs256], [sourceId]);
      assert.equal(options.user.id, firstOptions.user.id);
      return { options, operation: string(result.operation) };
    }

    async function checkOperation(
      operation: string,
      kind: "open" | "pending_proof" | "proved",
      states: readonly ("active" | "pending")[],
    ): Promise<Record<string, unknown>> {
      const view = await list(source);
      assertPasskeys(view, states);
      const result = object(view.replacement);
      if (kind === "proved") {
        assert.partialDeepStrictEqual(result, {
          kind,
          operation,
          canAct: false,
          canRetest: true,
        });
        assert(Number.isFinite(Date.parse(string(result.proofAt))));
      } else {
        assert.deepEqual(result, { kind, operation, canAct: true });
      }
      return result;
    }

    if (scenario === "expiry") {
      stage = `${scenario}:consent`;
      await deny(
        await post(
          "/migrations/options",
          { ...selection(), consent: false },
          source,
        ),
        400,
      );
      const afterRefusal = await list(source);
      assertPasskeys(afterRefusal, ["active"]);
      assert.equal(object(afterRefusal.replacement).kind, "offer");

      stage = `${scenario}:device-cancel`;
      const cancelled = await openReplacement();
      await checkOperation(cancelled.operation, "open", ["active"]);
      destination.cancel(cancelled.options);
      const cancellation = await post(
        "/migrations/cancel",
        { operation: cancelled.operation },
        source,
      );
      assert.equal(cancellation.status, 204);
      const afterCancel = await list(source);
      assertPasskeys(afterCancel, ["active"]);
      assert.equal(object(afterCancel.replacement).kind, "offer");
      await assertCredentialSession(source);
      source = await sessionHeaders(await login(original, sourceId));
    }

    stage = `${scenario}:pending-replacement`;
    const { options, operation } = await openReplacement();
    const candidate = destination.create(options);
    assert.notEqual(candidate.id, sourceId);
    const registration = await post(
      "/migrations/finish",
      { operation, credential: candidate },
      source,
    );
    if (scenario === "expiry") {
      // Discard the reply. Resume from private status without another create.
      await registration.body?.cancel();
    } else {
      assert.deepEqual(await json(registration), { state: "pending_proof" });
    }
    const saved = await list(source);
    assertPasskeys(saved, ["active", "pending"]);
    const pending = object(saved.replacement);
    assert.equal(pending.kind, "pending_proof");
    assert.equal(pending.canAct, true);
    const savedOperation = string(pending.operation);
    assert.equal(savedOperation, operation);
    // The proof timestamp must follow the registration timestamp.
    lab.advance(1);

    async function issueProof() {
      const proof = await post(
        "/migrations/proof/options",
        { operation: savedOperation },
        source,
      );
      return requestOptions((await json(proof)).options, [candidate.id]);
    }

    if (scenario === "expiry") {
      stage = `${scenario}:pending-key-cannot-sign-in`;
      await deny(await login(destination, candidate.id));
      await deny(await post("/migrations/options", selection(), source), 409);
      await checkOperation(savedOperation, "pending_proof", [
        "active",
        "pending",
      ]);

      stage = `${scenario}:proof-cancel`;
      const cancelled = await issueProof();
      const cancellation = await post(
        "/migrations/proof/cancel",
        { operation: savedOperation, challenge: cancelled.challenge },
        source,
      );
      assert.equal(cancellation.status, 204);
      await checkOperation(savedOperation, "pending_proof", [
        "active",
        "pending",
      ]);

      stage = `${scenario}:wrong-key-proof`;
      const scoped = await issueProof();
      assert.notEqual(scoped.challenge, cancelled.challenge);
      const wrongKey = original.get({
        ...scoped,
        allowCredentials: credentialList([sourceId]),
      });
      assert.equal(wrongKey.id, sourceId);
      await deny(
        await post(
          "/migrations/proof/finish",
          { operation: savedOperation, credential: wrongKey },
          source,
        ),
      );
      await checkOperation(savedOperation, "pending_proof", [
        "active",
        "pending",
      ]);
      lab.advance(challengeLifetimeMs + 1);
    }

    stage = `${scenario}:separate-proof`;
    const proof = await issueProof();
    const credential = destination.get(proof);
    assert.equal(credential.id, candidate.id);
    assert.equal(credential.response.userHandle, firstOptions.user.id);
    const proved = await post(
      "/migrations/proof/finish",
      { operation: savedOperation, credential },
      source,
    );
    assert.equal(proved.headers.getSetCookie().length, 0);
    assert.deepEqual(await json(proved), { state: "proved" });
    await assertCredentialSession(source);
    const before = await checkOperation(savedOperation, "proved", [
      "active",
      "active",
    ]);
    const retireRequest = { operation: savedOperation, confirm: true };
    await deny(await post("/migrations/retire", retireRequest, source));
    await checkOperation(savedOperation, "proved", ["active", "active"]);

    if (scenario === "expiry") {
      stage = `${scenario}:expired-proof-retirement-denied`;
      lab.advance(replacementProofLifetimeMs + 1);
      source = await sessionHeaders(await login(original, sourceId));
      const current = await sessionHeaders(
        await login(destination, candidate.id),
      );
      await deny(await post("/migrations/retire", retireRequest, current));
      await assertCredentialSession(source);
      assertPasskeys(await list(source), ["active", "active"]);
      stage = `${scenario}:fresh-separate-retest`;
      const freshProof = await issueProof();
      assert.deepEqual(
        await json(
          await post(
            "/migrations/proof/finish",
            {
              operation: savedOperation,
              credential: destination.get(freshProof),
            },
            source,
          ),
        ),
        { state: "proved" },
      );
      const after = await checkOperation(savedOperation, "proved", [
        "active",
        "active",
      ]);
      assert(
        Date.parse(string(after.proofAt)) > Date.parse(string(before.proofAt)),
      );
      const afterRetest = await sessionHeaders(
        await login(destination, candidate.id),
      );
      assert.equal(object((await list(afterRetest)).replacement).canAct, true);
    } else {
      stage = `${scenario}:explicit-retirement`;
      const current = await sessionHeaders(
        await login(destination, candidate.id),
      );
      assert.equal(object((await list(current)).replacement).canAct, true);
      await deny(
        await post(
          "/migrations/retire",
          { ...retireRequest, confirm: false },
          current,
        ),
        400,
      );
      assertPasskeys(await list(current), ["active", "active"]);
      const retired = await post("/migrations/retire", retireRequest, current);
      assert.deepEqual(await json(retired), { state: "completed" });
      for (const name of [sessionCookie, csrfCookie]) {
        assert(
          retired.headers
            .getSetCookie()
            .some(
              (header) =>
                header.startsWith(`${name}=;`) &&
                header.includes("; Max-Age=0"),
            ),
        );
      }
      await deny(await read("/session", source));
      await deny(await read("/session", current));
      await deny(await login(original, sourceId));
      const replacement = await sessionHeaders(
        await login(destination, candidate.id),
      );
      await assertCredentialSession(replacement);
      assertPasskeys(await list(replacement), ["active", "retired"]);
    }
    stage = `${scenario}:cleanup`;
  } finally {
    await lab.close();
  }
}

try {
  await exercise("expiry");
  await exercise("retirement");
  console.log("Local signed software replacement checks passed.");
} catch {
  process.stderr.write(`Local replacement check failed at ${stage}\n`);
  process.exitCode = 1;
}
