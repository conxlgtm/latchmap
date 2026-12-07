import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startRoutineTestLab } from "../../../apps/reference-rp/src/test-interface.ts";
import {
  assertPasskeys,
  authenticator,
  challengeLifetimeMs,
  creationOptions,
  credentialList,
  csrfCookie,
  deny,
  es256,
  json,
  labHttp,
  object,
  requestOptions,
  rs256,
  sessionCookie,
  sessionHeaders,
  string,
  type Session,
} from "./lab-software-fixture.ts";

const replacementProofLifetimeMs = 300_000;

let stage = "setup";

async function exercise(scenario: "expiry" | "retirement") {
  stage = `${scenario}:setup`;
  const lab = await startRoutineTestLab();
  try {
    const { origin } = lab;
    const original = authenticator(origin, "ES256");
    const destination = authenticator(origin, "RS256");
    const { post, read, login, assertCredentialSession } = labHttp(origin);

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
        string(result.proofReceipt);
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
      assert.notEqual(after.proofReceipt, before.proofReceipt);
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
