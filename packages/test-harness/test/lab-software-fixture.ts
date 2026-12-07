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

export const es256 = -7;
export const rs256 = -257;
export const challengeLifetimeMs = 120_000;
export const sessionCookie = "__Host-latchmap_session";
export const csrfCookie = "__Host-latchmap_csrf";
const loginCookie = "__Host-latchmap_login";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function object(value: unknown): Record<string, unknown> {
  assert(isObject(value));
  return value;
}

export function string(value: unknown): string {
  assert(typeof value === "string" && value.length > 0);
  return value;
}

export async function json(response: Response, expected = 200) {
  assert.equal(response.status, expected);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return object(await response.json());
}

export async function deny(
  response: Response,
  expected: 400 | 403 | 409 = 403,
) {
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

export interface Session {
  cookie: string;
  "x-latchmap-csrf": string;
}

export async function sessionHeaders(response: Response): Promise<Session> {
  const body = await json(response);
  const session = cookieValue(response, sessionCookie);
  const csrf = cookieValue(response, csrfCookie);
  assert.equal(csrf, body.csrf);
  return {
    cookie: `${sessionCookie}=${session}; ${csrfCookie}=${csrf}`,
    "x-latchmap-csrf": csrf,
  };
}

export function credentialList(ids: readonly string[]) {
  return ids.map((id) => ({ id, type: "public-key" as const }));
}

export function creationOptions(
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

export function requestOptions(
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

export function authenticator(origin: string, algorithm: "ES256" | "RS256") {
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
      creationDeclined = false;
      cancelCreation = true;
      try {
        assert.throws(() => create(options), { name: "NotAllowedError" });
      } finally {
        cancelCreation = false;
      }
      assert(creationDeclined);
    },
  };
}

export function assertPasskeys(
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

export function labHttp(origin: string) {
  const url = new URL(origin);
  assert.equal(url.hostname, "localhost");
  assert.equal(url.origin, origin);
  const post = (path: string, body: object, headers?: Session) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...headers },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  const read = (path: string, headers: { cookie: string }) =>
    fetch(`${origin}${path}`, {
      headers: { cookie: headers.cookie },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });

  async function login(driver: ReturnType<typeof authenticator>, id: string) {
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
  return { post, read, login, assertCredentialSession };
}
