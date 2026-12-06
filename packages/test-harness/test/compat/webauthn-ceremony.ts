import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { writeSync } from "node:fs";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import {
  cose,
  COSEALG,
  decodeClientDataJSON,
  decodeCredentialPublicKey,
} from "@simplewebauthn/server/helpers";

export type Client = {
  create(
    options: PublicKeyCredentialCreationOptionsJSON,
  ): RegistrationResponseJSON | Promise<RegistrationResponseJSON>;
  get(
    options: PublicKeyCredentialRequestOptionsJSON,
  ): AuthenticationResponseJSON | Promise<AuthenticationResponseJSON>;
};

let stage = "setup";

// Only the parent reads this pipe. Browser and library diagnostics stay private.
export async function runLane(run: (origin: string) => Promise<unknown>) {
  try {
    const result = await run(`http://localhost:${randomInt(49152, 65536)}`);
    writeSync(3, JSON.stringify(result));
  } catch {
    writeSync(3, stage);
    process.exitCode = 1;
  }
}

function requireTopLevel(clientDataJSON: string) {
  const data = decodeClientDataJSON(clientDataJSON);
  assert(data.crossOrigin === undefined || data.crossOrigin === false);
  assert(data.topOrigin === undefined);
}

export async function exercise(
  client: Client,
  origin: string,
  expectedAlgorithm: COSEALG.ES256 | COSEALG.RS256,
) {
  const rpID = "localhost";
  const expected = {
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  };
  const supportedAlgorithmIDs = [expectedAlgorithm];
  stage = "create";
  const options = await generateRegistrationOptions({
    rpName: "LatchMap compatibility fixture",
    rpID,
    userName: "synthetic-user",
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    supportedAlgorithmIDs,
    timeout: 15000,
  });
  const registration = await client.create(options);
  stage = "verify-registration";
  requireTopLevel(registration.response.clientDataJSON);
  const registered = await verifyRegistrationResponse({
    ...expected,
    expectedType: "webauthn.create",
    expectedChallenge: options.challenge,
    response: registration,
    requireUserPresence: true,
    supportedAlgorithmIDs,
  });
  assert(registered.verified);
  const { credential, fmt, userVerified } = registered.registrationInfo;
  assert(fmt === "none" && userVerified);
  assert(
    credential.id === registration.id && credential.id === registration.rawId,
  );
  const key = decodeCredentialPublicKey(credential.publicKey);
  const algorithm = key.get(cose.COSEKEYS.alg);
  assert(algorithm === expectedAlgorithm);
  let keyParameters:
    | { type: "EC2"; curve: "P-256" }
    | { type: "RSA"; modulusBits: number; exponent: number };
  if (algorithm === COSEALG.ES256) {
    assert(cose.isCOSEPublicKeyEC2(key));
    const curve = key.get(cose.COSEKEYS.crv);
    assert(cose.isCOSECrv(curve) && curve === cose.COSECRV.P256);
    assert(
      key.get(cose.COSEKEYS.x)?.length === 32 &&
        key.get(cose.COSEKEYS.y)?.length === 32,
    );
    keyParameters = { type: "EC2", curve: "P-256" };
  } else {
    assert(cose.isCOSEPublicKeyRSA(key));
    const modulus = key.get(cose.COSEKEYS.n);
    const publicExponent = key.get(cose.COSEKEYS.e);
    assert(modulus && publicExponent && publicExponent.length <= 4);
    const first = modulus.findIndex((octet) => octet !== 0);
    const octet = modulus[first];
    assert(octet);
    // Count significant bits, not a possible leading zero octet.
    const modulusBits =
      (modulus.length - 1 - first) * 8 + 32 - Math.clz32(octet);
    const exponent = publicExponent.reduce((n, next) => n * 256 + next, 0);
    assert(modulusBits >= 2048 && exponent >= 3 && exponent % 2 === 1);
    keyParameters = { type: "RSA", modulusBits, exponent };
  }

  stage = "get";
  const request = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [{ id: credential.id }],
    userVerification: "required",
    timeout: 15000,
  });
  assert(request.challenge !== options.challenge);
  const assertion = await client.get(request);
  stage = "verify-assertion";
  requireTopLevel(assertion.response.clientDataJSON);
  assert(assertion.id === credential.id && assertion.rawId === credential.id);
  const handle = assertion.response.userHandle;
  assert(handle === undefined || handle === options.user.id);
  const authenticated = await verifyAuthenticationResponse({
    ...expected,
    expectedType: "webauthn.get",
    expectedChallenge: request.challenge,
    response: assertion,
    credential,
  });
  const info = authenticated.authenticationInfo;
  assert(authenticated.verified && info.userVerified);
  assert(
    info.credentialDeviceType ===
      registered.registrationInfo.credentialDeviceType,
  );
  assert(
    request.allowCredentials?.length === 1 &&
      request.allowCredentials[0]?.id === credential.id,
  );
  return {
    verifiedKeyAlgorithm: algorithm,
    keyParameters,
    assertionMode: "allowlisted",
    registrationUV: userVerified,
    assertionUV: info.userVerified,
    signatureVerified: authenticated.verified,
  };
}
