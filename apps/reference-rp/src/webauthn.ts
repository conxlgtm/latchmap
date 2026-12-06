import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  cose,
  decodeAttestationObject,
  decodeCredentialPublicKey,
} from "@simplewebauthn/server/helpers";
import { webcrypto } from "node:crypto";
import { authorityLifetime, isToken } from "./authority-token.ts";
import { rpId } from "./lab-boundary.ts";

export interface RegistrationInput {
  nonce: string;
  response: RegistrationResponseJSON;
}

export interface AssertionInput {
  nonce: string;
  credentialId: Buffer;
  userHandle: Buffer | null;
  response: AuthenticationResponseJSON;
}

export interface VerifiedRegistration {
  credentialId: Buffer;
  publicKey: Buffer;
  algorithm: number;
  keyParameters: object;
  counter: number;
  transports: readonly string[] | null;
  backupEligible: boolean;
  backupState: boolean;
}

export interface AssertionKey {
  credentialId: Buffer;
  publicKey: Buffer;
  algorithm: number;
  counter: number;
  userHandle: Buffer;
  backupEligible: boolean;
}

export interface VerifiedAssertion {
  counter: number;
  backupState: boolean;
}

const { COSEALG, COSECRV, COSEKEYS, COSEKTY } = cose;
const knownTransports = {
  ble: true,
  cable: true,
  hybrid: true,
  internal: true,
  nfc: true,
  "smart-card": true,
  usb: true,
};
const utf8 = new TextDecoder("utf-8", { fatal: true });
const maxCredentialId = 1023;
const maxAttestationObject = 4096;
const maxClientData = 4096;
const assertionDataLength = 37;
const flagsOffset = 32;
const attestedDataFlag = 0x40;
const extensionsFlag = 0x80;

export function makeRegistrationOptions(
  userHandle: Buffer,
  nonce: string,
  algorithms: readonly number[],
  exclusions: readonly Buffer[] = [],
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpID: rpId,
    rpName: "LatchMap Lab",
    userID: webauthnBytes(userHandle),
    userName: "Lab account",
    userDisplayName: "Lab account",
    challenge: Buffer.from(nonce, "base64url"),
    timeout: authorityLifetime.challenge,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    supportedAlgorithmIDs: [...algorithms],
    excludeCredentials: exclusions.map(credentialDescriptor),
  });
}

export function makeAssertionOptions(
  nonce: string,
  allowed?: readonly Buffer[],
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  // An empty allow list would prompt for discoverable credentials.
  if (allowed?.length === 0) throw new Error("Empty assertion allow list");
  return generateAuthenticationOptions({
    rpID: rpId,
    challenge: Buffer.from(nonce, "base64url"),
    timeout: authorityLifetime.challenge,
    userVerification: "required",
    ...(allowed === undefined
      ? {}
      : { allowCredentials: allowed.map(credentialDescriptor) }),
  });
}

function credentialDescriptor(id: Buffer): { id: string } {
  return { id: id.toString("base64url") };
}

function webauthnBytes(bytes: Buffer): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
    : Buffer.from(bytes);
}

function decodeBase64Url(value: unknown, maxBytes: number): Buffer | undefined {
  if (
    typeof value !== "string" ||
    value.length > Math.ceil((maxBytes * 4) / 3) ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  )
    return undefined;
  const bytes = Buffer.from(value, "base64url");
  return bytes.toString("base64url") === value ? bytes : undefined;
}

function readEnvelope(value: unknown, expectedType: string) {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("type" in value) ||
    value.type !== "public-key" ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("rawId" in value) ||
    value.rawId !== value.id ||
    !("response" in value) ||
    typeof value.response !== "object" ||
    value.response === null ||
    Array.isArray(value.response)
  )
    return undefined;
  const { id, response } = value;
  if (
    !("clientDataJSON" in response) ||
    typeof response.clientDataJSON !== "string"
  )
    return undefined;
  const { clientDataJSON } = response;
  const credentialId = decodeBase64Url(id, maxCredentialId);
  const clientData = decodeBase64Url(clientDataJSON, maxClientData);
  if (!credentialId || !clientData) return undefined;
  try {
    const data: unknown = JSON.parse(utf8.decode(clientData));
    if (
      typeof data !== "object" ||
      data === null ||
      !("type" in data) ||
      data.type !== expectedType ||
      !("challenge" in data) ||
      !isToken(data.challenge) ||
      !("origin" in data) ||
      typeof data.origin !== "string" ||
      ("crossOrigin" in data && data.crossOrigin !== false) ||
      "topOrigin" in data
    )
      return undefined;
    return {
      id,
      response,
      credentialId,
      clientDataJSON,
      nonce: data.challenge,
    };
  } catch {
    return undefined;
  }
}

export function readRegistration(
  value: unknown,
): RegistrationInput | undefined {
  const input = readEnvelope(value, "webauthn.create");
  if (!input) return undefined;
  const { response } = input;
  if (!("attestationObject" in response)) return undefined;
  const { attestationObject } = response;
  const transports = "transports" in response ? response.transports : undefined;
  if (
    typeof attestationObject !== "string" ||
    !decodeBase64Url(attestationObject, maxAttestationObject)
  )
    return undefined;

  const hints: string[] = [];
  if (transports !== undefined) {
    if (!Array.isArray(transports) || transports.length > 32) return undefined;
    for (const transport of transports) {
      if (typeof transport !== "string" || transport.length > 32)
        return undefined;
      if (
        Object.hasOwn(knownTransports, transport) &&
        !hints.includes(transport)
      )
        hints.push(transport);
    }
  }
  return {
    nonce: input.nonce,
    response: {
      id: input.id,
      rawId: input.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: input.clientDataJSON,
        attestationObject,
        ...(transports === undefined ? {} : { transports: hints }),
      },
    },
  };
}

export function readAssertion(value: unknown): AssertionInput | undefined {
  const input = readEnvelope(value, "webauthn.get");
  if (!input) return undefined;
  const { response } = input;
  if (!("authenticatorData" in response) || !("signature" in response))
    return undefined;
  const { authenticatorData, signature } = response;
  const userHandle = "userHandle" in response ? response.userHandle : undefined;
  if (typeof authenticatorData !== "string" || typeof signature !== "string")
    return undefined;
  const authData = decodeBase64Url(authenticatorData, assertionDataLength);
  const flags = authData?.[flagsOffset];
  if (
    authData?.length !== assertionDataLength ||
    flags === undefined ||
    (flags & (attestedDataFlag | extensionsFlag)) !== 0 ||
    !decodeBase64Url(signature, 512)
  )
    return undefined;

  let handle: Buffer | null = null;
  if (userHandle !== undefined && userHandle !== null) {
    const decoded = decodeBase64Url(userHandle, 64);
    if (!decoded) return undefined;
    handle = decoded;
  }
  return {
    nonce: input.nonce,
    credentialId: input.credentialId,
    userHandle: handle,
    response: {
      id: input.id,
      rawId: input.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: input.clientDataJSON,
        authenticatorData,
        signature,
        ...(typeof userHandle === "string" ? { userHandle } : {}),
      },
    },
  };
}

type KeyDetails =
  | { algorithm: cose.COSEALG.ES256; x: Uint8Array; y: Uint8Array }
  | {
      algorithm: cose.COSEALG.RS256;
      n: Uint8Array;
      e: Uint8Array;
      modulusBits: number;
      exponent: number;
    };

function inspectKey(
  publicKey: Uint8Array<ArrayBuffer>,
): KeyDetails | undefined {
  const key = decodeCredentialPublicKey(publicKey);
  if (!(key instanceof Map)) return undefined;
  const algorithm: unknown = key.get(COSEKEYS.alg);
  const keyType: unknown = key.get(COSEKEYS.kty);
  if (
    algorithm === COSEALG.ES256 &&
    keyType === COSEKTY.EC2 &&
    key.size === 5
  ) {
    const curve: unknown = key.get(COSEKEYS.crv);
    const x: unknown = key.get(COSEKEYS.x);
    const y: unknown = key.get(COSEKEYS.y);
    if (
      curve === COSECRV.P256 &&
      x instanceof Uint8Array &&
      x.length === 32 &&
      y instanceof Uint8Array &&
      y.length === 32
    )
      return { algorithm, x, y };
  }
  if (
    algorithm === COSEALG.RS256 &&
    keyType === COSEKTY.RSA &&
    key.size === 4
  ) {
    const n: unknown = key.get(COSEKEYS.n);
    const e: unknown = key.get(COSEKEYS.e);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array))
      return undefined;
    const first = n[0];
    if (
      n.length < 256 ||
      n.length > 512 ||
      !first ||
      ((n.at(-1) ?? 0) & 1) === 0 ||
      !e[0] ||
      e.length > 4
    )
      return undefined;
    const modulusBits = n.length * 8 - Math.clz32(first) + 24;
    if (modulusBits < 2048) return undefined;
    const exponent = e.reduce((sum, byte) => sum * 256 + byte, 0);
    if (exponent < 3 || exponent % 2 === 0) return undefined;
    return { algorithm, n, e, modulusBits, exponent };
  }
  return undefined;
}

async function validateRegistrationKey(key: KeyDetails): Promise<object> {
  if (key.algorithm === COSEALG.ES256) {
    await webcrypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(key.x).toString("base64url"),
        y: Buffer.from(key.y).toString("base64url"),
      },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return { kty: "EC2", curve: "P-256" };
  }
  await webcrypto.subtle.importKey(
    "jwk",
    {
      kty: "RSA",
      n: Buffer.from(key.n).toString("base64url"),
      e: Buffer.from(key.e).toString("base64url"),
    },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return { kty: "RSA", modulusBits: key.modulusBits, exponent: key.exponent };
}

export async function verifyRegistration(
  input: RegistrationInput,
  origin: string,
  algorithms: readonly number[],
): Promise<VerifiedRegistration | undefined> {
  try {
    const decoded = decodeAttestationObject(
      Buffer.from(input.response.response.attestationObject, "base64url"),
    );
    if (
      !(decoded instanceof Map) ||
      decoded.size !== 3 ||
      decoded.get("fmt") !== "none"
    )
      return undefined;
    const statement: unknown = decoded.get("attStmt");
    const authData: unknown = decoded.get("authData");
    const flags =
      authData instanceof Uint8Array ? authData[flagsOffset] : undefined;
    if (
      !(statement instanceof Map) ||
      statement.size !== 0 ||
      flags === undefined ||
      (flags & (attestedDataFlag | extensionsFlag)) !== attestedDataFlag
    )
      return undefined;

    const result = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: input.nonce,
      expectedOrigin: origin,
      expectedRPID: rpId,
      expectedType: "webauthn.create",
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: [...algorithms],
    });
    if (!result.verified) return undefined;
    const info = result.registrationInfo;
    const { credential } = info;
    if (credential.id !== input.response.id) return undefined;
    const key = inspectKey(credential.publicKey);
    if (!key) return undefined;
    return {
      credentialId: Buffer.from(credential.id, "base64url"),
      publicKey: Buffer.from(credential.publicKey),
      algorithm: key.algorithm,
      keyParameters: await validateRegistrationKey(key),
      counter: credential.counter,
      transports: input.response.response.transports ?? null,
      backupEligible: info.credentialDeviceType === "multiDevice",
      backupState: info.credentialBackedUp,
    };
  } catch {
    return undefined;
  }
}

export async function verifyAssertion(
  input: AssertionInput,
  origin: string,
  key: AssertionKey,
): Promise<VerifiedAssertion | undefined> {
  if (
    !key.credentialId.equals(input.credentialId) ||
    (input.userHandle !== null && !key.userHandle.equals(input.userHandle))
  )
    return undefined;
  try {
    const publicKey = webauthnBytes(key.publicKey);
    const details = inspectKey(publicKey);
    if (details === undefined || Number(details.algorithm) !== key.algorithm)
      return undefined;
    const result = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: input.nonce,
      expectedOrigin: origin,
      expectedRPID: rpId,
      expectedType: "webauthn.get",
      requireUserVerification: true,
      credential: {
        id: input.response.id,
        publicKey,
        counter: key.counter,
      },
    });
    const info = result.authenticationInfo;
    if (
      !result.verified ||
      (info.credentialDeviceType === "multiDevice") !== key.backupEligible
    )
      return undefined;
    return { counter: info.newCounter, backupState: info.credentialBackedUp };
  } catch {
    return undefined;
  }
}
