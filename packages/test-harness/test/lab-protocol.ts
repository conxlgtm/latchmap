import assert from "node:assert/strict";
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
import { openLab } from "./lab-process.ts";

function object(value: unknown): Record<string, unknown> {
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

async function json(response: Response, expected = 200) {
  assert.equal(response.status, expected);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return object(await response.json());
}

function field(value: unknown): string {
  assert(typeof value === "string" && value.length > 0);
  return value;
}

async function creationOptions(
  response: Response,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const options = object((await json(response)).options);
  const user = object(options.user);
  const rp = object(options.rp);
  assert.deepEqual(options.pubKeyCredParams, [
    { type: "public-key", alg: -7 },
    { type: "public-key", alg: -257 },
  ]);
  const selection = object(options.authenticatorSelection);
  assert.equal(selection.residentKey, "required");
  assert.equal(selection.userVerification, "required");
  assert.equal(options.attestation, "none");
  return {
    challenge: field(options.challenge),
    user: {
      id: field(user.id),
      name: field(user.name),
      displayName: field(user.displayName),
    },
    rp: { id: field(rp.id), name: field(rp.name) },
    pubKeyCredParams: [
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ],
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    attestation: "none",
  };
}

async function requestOptions(
  response: Response,
  expectedId?: string,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const options = object((await json(response)).options);
  assert.equal(options.rpId, "localhost");
  assert.equal(options.userVerification, "required");
  const allowed: PublicKeyCredentialRequestOptionsJSON["allowCredentials"] =
    expectedId === undefined ? [] : [{ type: "public-key", id: expectedId }];
  assert.deepEqual(options.allowCredentials ?? [], allowed);
  return {
    challenge: field(options.challenge),
    rpId: options.rpId,
    userVerification: "required",
    allowCredentials: allowed,
  };
}

function authenticator(algorithm: "RS256" | "EdDSA" = "RS256") {
  const fixture = new WebAuthnEmulator(
    new AuthenticatorEmulator({
      algorithmIdentifiers: [algorithm],
      signCounterIncrement: 0,
      credentialsRepository: new PasskeysCredentialsMemoryRepository(),
      verifications: { userPresent: true, userVerified: true },
    }),
  );
  // The emulator names DOM types without exporting them. Use the pinned verifier's JSON types at this test boundary.
  const createJSON: (
    origin: string,
    options: PublicKeyCredentialCreationOptionsJSON,
    relatedOrigins?: string[],
  ) => RegistrationResponseJSON = fixture.createJSON.bind(fixture);
  const getJSON: (
    origin: string,
    options: PublicKeyCredentialRequestOptionsJSON,
  ) => AuthenticationResponseJSON = fixture.getJSON.bind(fixture);
  return { authenticator: fixture.authenticator, createJSON, getJSON };
}

function cookie(response: Response, prefix: string): string {
  const found = response.headers
    .getSetCookie()
    .find((header) => header.startsWith(`${prefix}=`));
  assert(
    found !== undefined &&
      found.includes("; Secure;") &&
      found.endsWith("; HttpOnly"),
  );
  return field(found.split(";", 1)[0]);
}

async function session(response: Response) {
  const activeCookie = cookie(response, "__Host-latchmap_session");
  return {
    cookie: activeCookie,
    "x-latchmap-csrf": field((await json(response)).csrf),
  };
}

function bodyAtBytes(body: object, limit: number): string {
  const json = JSON.stringify(body);
  return json + " ".repeat(limit - Buffer.byteLength(json));
}

export async function checkSoftwareCeremonies(step: (stage: string) => void) {
  const lab = openLab();
  try {
    const { origin, stop } = await lab.serve();
    try {
      const post = (
        path: string,
        body: object | string,
        headers: Record<string, string> = {},
      ) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, ...headers },
          body: typeof body === "string" ? body : JSON.stringify(body),
          redirect: "error",
        });
      const bootstrap = async () =>
        session(await post("/bootstrap/redeem", { code: lab.code() }));
      const close = async (headers: Record<string, string>) =>
        assert.equal((await post("/logout", {}, headers)).status, 204);
      const status = async (
        headers: Record<string, string>,
        authorized: boolean,
      ) =>
        json(
          await fetch(`${origin}/session`, { headers }),
          authorized ? 200 : 403,
        );
      const list = (headers: Record<string, string>) =>
        fetch(`${origin}/credentials`, { headers }).then((response) =>
          json(response),
        );
      const grant = async () => {
        const response = await post("/authentication/options", {});
        const token = cookie(response, "__Host-latchmap_login");
        const options = await requestOptions(response);
        return {
          options,
          headers: { cookie: token, "x-latchmap-csrf": options.challenge },
        };
      };
      const deny = async (response: Response, status = 403) => {
        assert.equal(response.headers.getSetCookie().length, 0);
        assert.deepEqual(await json(response, status), {
          error: status === 400 ? "bad_request" : "denied",
        });
      };

      for (const name of [
        "origin",
        "rp-id",
        "challenge",
        "algorithm",
        "user-presence",
        "user-verification",
      ] as const) {
        step(`software:registration:${name}`);
        const browser = await bootstrap();
        const options = await creationOptions(
          await post("/registration/options", { consent: true }, browser),
        );
        const driver = authenticator(name === "algorithm" ? "EdDSA" : "RS256");
        if (name === "user-presence" || name === "user-verification") {
          driver.authenticator.params = {
            ...driver.authenticator.params,
            userMakeCredentialInteraction: () => ({
              options: {
                up: name !== "user-presence",
                uv: name !== "user-verification",
              },
            }),
          };
        }
        const input = driver.createJSON(
          name === "origin" ? "http://localhost:1" : origin,
          {
            ...options,
            ...(name === "rp-id"
              ? { rp: { ...options.rp, id: "fixture.invalid" } }
              : {}),
            ...(name === "challenge" ? { challenge: "A".repeat(43) } : {}),
            ...(name === "algorithm"
              ? { pubKeyCredParams: [{ type: "public-key", alg: -8 }] }
              : {}),
          },
          name === "rp-id" ? [origin] : [],
        );
        await deny(
          await post("/registration/finish", { credential: input }, browser),
        );
        assert.deepEqual((await list(browser)).passkeys, []);
        await close(browser);
      }

      step("software:pending-registration");
      const browser = await bootstrap();
      await deny(await post("/registration/options", {}, browser), 400);
      const notice = { consent: true };
      const optionsLimit = 4096;
      const refusedOptions = await post(
        "/registration/options",
        bodyAtBytes(notice, optionsLimit + 1),
        browser,
      );
      assert.deepEqual(await json(refusedOptions, 413), {
        error: "body_too_large",
      });
      const options = await creationOptions(
        await post(
          "/registration/options",
          bodyAtBytes(notice, optionsLimit),
          browser,
        ),
      );
      const client = authenticator();
      const registration = client.createJSON(origin, options);
      const { attestationObject, clientDataJSON } = registration.response;
      const registrationBody = {
        credential: {
          ...registration,
          response: { attestationObject, clientDataJSON },
        },
      };
      const finishLimit = 24_576;
      const refusedFinish = await post(
        "/registration/finish",
        bodyAtBytes(registrationBody, finishLimit + 1),
        browser,
      );
      assert.deepEqual(await json(refusedFinish, 413), {
        error: "body_too_large",
      });
      assert.deepEqual((await list(browser)).passkeys, []);
      const registered = await post(
        "/registration/finish",
        bodyAtBytes(registrationBody, finishLimit),
        browser,
      );
      assert.deepEqual(await json(registered), { state: "pending_proof" });
      assert.deepEqual((await list(browser)).passkeys, [
        { label: "First passkey", state: "pending", lastProof: null },
      ]);
      const pending = await grant();
      await deny(
        await post(
          "/authentication/finish",
          { credential: client.getJSON(origin, pending.options) },
          pending.headers,
        ),
      );

      step("software:proof-and-session-rotation");
      const allowed = await requestOptions(
        await post("/proof/options", {}, browser),
        registration.id,
      );
      const proof = client.getJSON(origin, allowed);
      const {
        authenticatorData,
        clientDataJSON: assertionClientData,
        signature,
      } = proof.response;
      const active = await session(
        await post(
          "/proof/finish",
          {
            credential: {
              ...proof,
              response: {
                authenticatorData,
                clientDataJSON: assertionClientData,
                signature,
              },
            },
          },
          browser,
        ),
      );
      assert.notEqual(active.cookie, browser.cookie);
      assert.notEqual(active["x-latchmap-csrf"], browser["x-latchmap-csrf"]);
      await status(browser, false);
      assert.deepEqual(await status(active, true), { authority: "credential" });
      const afterProof = (await list(active)).passkeys;
      assert(Array.isArray(afterProof) && afterProof.length === 1);
      const tested = object(afterProof[0]);
      assert.equal(tested.state, "active");
      assert(Number.isFinite(Date.parse(field(tested.lastProof))));
      await close(active);

      async function attempt(
        map: (input: AuthenticationResponseJSON) => AuthenticationResponseJSON,
        expected = 403,
      ) {
        const challenge = await grant();
        const response = await post(
          "/authentication/finish",
          { credential: map(client.getJSON(origin, challenge.options)) },
          challenge.headers,
        );
        if (expected === 403) await deny(response);
        else await close(await session(response));
      }
      step("software:wrong-user-handle");
      await attempt((input) => ({
        ...input,
        response: { ...input.response, userHandle: "YQ" },
      }));
      step("software:missing-discoverable-user-handle");
      await attempt((input) => ({
        ...input,
        response: {
          clientDataJSON: input.response.clientDataJSON,
          authenticatorData: input.response.authenticatorData,
          signature: input.response.signature,
        },
      }));
      step("software:zero-counter-and-single-claim");
      const issued = await grant();
      const exact = client.getJSON(origin, issued.options);
      const parallel = await Promise.all(
        [1, 2].map(() =>
          post("/authentication/finish", { credential: exact }, issued.headers),
        ),
      );
      assert.deepEqual(
        parallel.map((result) => result.status).sort(),
        [200, 403],
      );
      for (const response of parallel) {
        if (response.ok) await close(await session(response));
        else await deny(response);
      }
      step("software:counter-increases");
      client.authenticator.params = {
        ...client.authenticator.params,
        signCounterIncrement: 1,
      };
      await attempt((input) => input, 200);
      assert.deepEqual(
        (await lab.credentialFlags()).map((row) => row.counter),
        ["1"],
      );
      step("software:equal-counter-refused");
      client.authenticator.params = {
        ...client.authenticator.params,
        signCounterIncrement: 0,
      };
      await attempt((input) => input);
      assert.deepEqual(
        (await lab.credentialFlags()).map((row) => row.counter),
        ["1"],
      );
      step("software:teardown");
      return {
        lane: "software authenticator",
        algorithms: ["RS256 positive", "EdDSA refused"],
        refused: [
          "wrong client origin",
          "wrong RP ID",
          "wrong challenge",
          "missing UP",
          "missing UV",
          "pending key",
          "wrong handle",
          "missing discoverable handle",
          "second claim",
          "equal nonzero counter",
        ],
        zeroCounterAccepted: true,
        bodyBytes: {
          options: { accepted: optionsLimit, refused: optionsLimit + 1 },
          signedRegistration: {
            accepted: finishLimit,
            refused: finishLimit + 1,
          },
        },
      };
    } finally {
      await stop();
    }
  } finally {
    lab.reset();
  }
}
