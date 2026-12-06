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
const sessionCookie = "__Host-latchmap_session";
const csrfCookie = "__Host-latchmap_csrf";
const loginCookie = "__Host-latchmap_login";
type Lab = Awaited<ReturnType<typeof startRoutineTestLab>>;
type Headers = { cookie: string; "x-latchmap-csrf": string };
let stage = "setup";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  assert(isObject(value));
  return value;
}

function text(value: unknown): string {
  assert(typeof value === "string" && value.length > 0);
  return value;
}

async function json(response: Response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return object(await response.json());
}

async function denied(response: Response) {
  assert.equal(response.headers.getSetCookie().length, 0);
  assert.deepEqual(await json(response, 403), { error: "denied" });
}

function cookie(response: Response, name: string) {
  const prefix = `${name}=`;
  const header = response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith(prefix));
  assert(header !== undefined && header.includes("; Secure;"));
  return text(header.slice(prefix.length).split(";", 1)[0]);
}

async function session(response: Response): Promise<Headers> {
  const body = await json(response);
  const auth = cookie(response, sessionCookie);
  const csrf = cookie(response, csrfCookie);
  assert.equal(body.csrf, csrf);
  return {
    cookie: `${sessionCookie}=${auth}; ${csrfCookie}=${csrf}`,
    "x-latchmap-csrf": csrf,
  };
}

function descriptors(ids: readonly string[]) {
  return ids.map((id) => ({ id, type: "public-key" as const }));
}

function createOptions(
  value: unknown,
  algorithms: readonly number[],
  excludeIds: readonly string[],
): PublicKeyCredentialCreationOptionsJSON {
  const options = object(value);
  const rp = object(options.rp);
  const user = object(options.user);
  const selection = object(options.authenticatorSelection);
  const pubKeyCredParams = algorithms.map((alg) => ({
    alg,
    type: "public-key" as const,
  }));
  const excludeCredentials = descriptors(excludeIds);
  assert.equal(rp.id, "localhost");
  assert.equal(options.attestation, "none");
  assert.equal(selection.residentKey, "required");
  assert.equal(selection.userVerification, "required");
  assert.deepEqual(options.pubKeyCredParams, pubKeyCredParams);
  assert.deepEqual(options.excludeCredentials ?? [], excludeCredentials);
  return {
    rp: { id: rp.id, name: text(rp.name) },
    user: {
      id: text(user.id),
      name: text(user.name),
      displayName: text(user.displayName),
    },
    challenge: text(options.challenge),
    attestation: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    pubKeyCredParams,
    excludeCredentials,
  };
}

function getOptions(
  value: unknown,
  ids: readonly string[],
): PublicKeyCredentialRequestOptionsJSON {
  const options = object(value);
  const allowCredentials = descriptors(ids);
  assert.equal(options.rpId, "localhost");
  assert.equal(options.userVerification, "required");
  assert.deepEqual(options.allowCredentials ?? [], allowCredentials);
  return {
    rpId: options.rpId,
    userVerification: "required",
    challenge: text(options.challenge),
    allowCredentials,
  };
}

interface Authenticator {
  readonly create: (
    options: PublicKeyCredentialCreationOptionsJSON,
  ) => RegistrationResponseJSON;
  readonly get: (
    options: PublicKeyCredentialRequestOptionsJSON,
  ) => AuthenticationResponseJSON;
}

function authenticator(
  origin: string,
  algorithm: "ES256" | "RS256",
): Authenticator {
  const device = new WebAuthnEmulator(
    new AuthenticatorEmulator({
      algorithmIdentifiers: [algorithm],
      credentialsRepository: new PasskeysCredentialsMemoryRepository(),
      signCounterIncrement: 0,
      verifications: { userPresent: true, userVerified: true },
      userMakeCredentialInteraction: () => ({
        options: { uv: true, up: true },
      }),
    }),
  );
  const create: Authenticator["create"] = device.createJSON.bind(
    device,
    origin,
  );
  const get: Authenticator["get"] = device.getJSON.bind(device, origin);
  return { create, get };
}

function client(origin: string) {
  const url = new URL(origin);
  assert.equal(url.hostname, "localhost");
  assert.equal(url.origin, origin);
  const post = (path: string, body: object, headers?: Headers) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      redirect: "error",
    });
  const read = (path: string, headers: Headers) =>
    fetch(`${origin}${path}`, {
      headers: { cookie: headers.cookie },
      redirect: "error",
    });
  async function initiateLogin(driver: Authenticator, id: string) {
    const response = await post("/authentication/options", {});
    const options = getOptions((await json(response)).options, []);
    const intent = cookie(response, loginCookie);
    const credential = driver.get({
      ...options,
      allowCredentials: descriptors([id]),
    });
    assert.equal(credential.id, id);
    return () =>
      post(
        "/authentication/finish",
        { credential },
        {
          cookie: `${loginCookie}=${intent}`,
          "x-latchmap-csrf": options.challenge,
        },
      );
  }
  const login = async (driver: Authenticator, id: string) =>
    (await initiateLogin(driver, id))();
  const list = async (headers: Headers) =>
    json(await read("/credentials", headers));
  return { post, read, initiateLogin, login, list };
}

type Counts = {
  active: number;
  pending: number;
  quarantined: number;
  retired: number;
};
async function observe(lab: Lab, label: string, expected: Counts) {
  const { active, pending, quarantined, retired } =
    await lab.credentialCounts();
  const observed = { active, pending, quarantined, retired };
  stage = `${label}: check credential counts`;
  console.log(
    `${label}: ${active} active, ${pending} pending, ${quarantined} quarantined, ${retired} retired.`,
  );
  assert.deepEqual(observed, expected);
}

async function withLab(name: string, run: (lab: Lab) => Promise<void>) {
  stage = `${name}: start disposable lab`;
  const lab = await startRoutineTestLab();
  let cleanupFailed = false;
  try {
    await run(lab);
  } finally {
    await lab.close().catch(() => {
      cleanupFailed = true;
      process.stderr.write("Incident drill cleanup failed.\n");
    });
  }
  if (cleanupFailed) {
    stage = `${name}: close disposable lab`;
    throw new Error("Lab cleanup failed");
  }
}

async function openEnrollment(lab: Lab) {
  const { post, read, list, login, initiateLogin } = client(lab.origin);
  const original = authenticator(lab.origin, "ES256");
  const destination = authenticator(lab.origin, "RS256");
  stage = "Open enrollment: enroll and prove the sole ES256 source";
  const bootstrap = await session(
    await post("/bootstrap/redeem", { code: await lab.issueFirstCode() }),
  );
  const options = createOptions(
    (
      await json(
        await post("/registration/options", { consent: true }, bootstrap),
      )
    ).options,
    [es256, rs256],
    [],
  );
  const source = original.create(options);
  assert.deepEqual(
    await json(
      await post("/registration/finish", { credential: source }, bootstrap),
    ),
    { state: "pending_proof" },
  );
  lab.advance(1);
  const proof = getOptions(
    (await json(await post("/proof/options", {}, bootstrap))).options,
    [source.id],
  );
  await session(
    await post("/proof/finish", { credential: original.get(proof) }, bootstrap),
  );
  await lab.activateRoutinePolicy();
  const oldSession = await session(await login(original, source.id));
  await lab.witnessCoexistence({
    sourceId: source.id,
    original: original.get,
    destination,
  });

  stage = "Open enrollment: get consented options before distrust";
  const selection = { target: rs256, consent: true, request: randomUUID() };
  const open = await json(
    await post("/migrations/options", selection, oldSession),
  );
  const operation = text(open.operation);
  const lateOptions = createOptions(open.options, [rs256], [source.id]);
  assert.equal(lateOptions.user.id, options.user.id);
  assert.deepEqual(object((await list(oldSession)).replacement), {
    kind: "open",
    operation,
    canAct: true,
  });
  const finishLogin = await initiateLogin(original, source.id);
  await observe(lab, "Open enrollment before distrust", {
    active: 1,
    pending: 0,
    quarantined: 0,
    retired: 0,
  });

  stage = "Open enrollment: refuse create and login at distrust";
  lab.advance(1);
  await lab.activateIncident();
  const finish = { operation, credential: destination.create(lateOptions) };
  await denied(await post("/migrations/finish", finish, oldSession));
  await denied(await finishLogin());
  await denied(await read("/credentials", oldSession));

  stage = "Open enrollment: refuse resume and recovery override after distrust";
  lab.advance(1);
  await denied(await post("/migrations/options", selection, oldSession));
  await denied(
    await post("/migrations/proof/options", { operation }, oldSession),
  );
  await denied(await login(original, source.id));
  await assert.rejects(lab.issueFirstCode(), { code: "LAB_BOOTSTRAP_DENIED" });
  await observe(
    lab,
    "Open enrollment after distrust (recovery required, no independent credential)",
    { active: 0, pending: 0, quarantined: 1, retired: 0 },
  );
}

async function confirmedDescendant(lab: Lab) {
  const { post, read, list, login } = client(lab.origin);
  const original = authenticator(lab.origin, "ES256");
  const independent = authenticator(lab.origin, "RS256");
  const destination = authenticator(lab.origin, "RS256");
  stage = "Confirmed descendant: pre-enroll independent RS256 and ES256";
  const { sourceId, independentId } = await lab.prepareIndependentAccount({
    original,
    independent,
  });
  await lab.activateRoutinePolicy();
  const sourceSession = await session(await login(original, sourceId));
  await lab.witnessCoexistence({
    sourceId,
    original: original.get,
    destination,
  });
  const selection = { target: rs256, consent: true, request: randomUUID() };
  const open = await json(
    await post("/migrations/options", selection, sourceSession),
  );
  const operation = text(open.operation);
  const options = object(open.options);
  const exclusions = options.excludeCredentials;
  assert(Array.isArray(exclusions));
  const ids = exclusions.map((entry: unknown) => text(object(entry).id));
  assert.deepEqual([...ids].sort(), [sourceId, independentId].sort());
  const candidate = destination.create(createOptions(options, [rs256], ids));
  assert.notEqual(candidate.id, sourceId);
  assert.notEqual(candidate.id, independentId);
  const finish = { operation, credential: candidate };
  assert.deepEqual(
    await json(await post("/migrations/finish", finish, sourceSession)),
    { state: "pending_proof" },
  );
  await observe(lab, "Descendant pending before distrust", {
    active: 2,
    pending: 1,
    quarantined: 0,
    retired: 0,
  });

  stage = "Confirmed descendant: prove candidate and prepare retirement";
  lab.advance(1);
  async function prepareProof() {
    const proof = getOptions(
      (
        await json(
          await post("/migrations/proof/options", { operation }, sourceSession),
        )
      ).options,
      [candidate.id],
    );
    return { operation, credential: destination.get(proof) };
  }
  assert.deepEqual(
    await json(
      await post(
        "/migrations/proof/finish",
        await prepareProof(),
        sourceSession,
      ),
    ),
    { state: "proved" },
  );
  const descendantSession = await session(
    await login(destination, candidate.id),
  );
  const retirement = object((await list(descendantSession)).replacement);
  assert.equal(retirement.kind, "proved");
  assert.equal(retirement.canAct, true);
  const retryProof = await prepareProof();
  const retire = { operation, confirm: true };
  await observe(lab, "Descendant confirmed before distrust", {
    active: 3,
    pending: 0,
    quarantined: 0,
    retired: 0,
  });
  stage = "Confirmed descendant: save private pre-incident checkpoint";
  await lab.checkpoint();
  lab.advance(1);
  await lab.activateIncident();

  async function assertAffectedPathsDenied() {
    await denied(await read("/session", sourceSession));
    await denied(await read("/credentials", descendantSession));
    await denied(await post("/migrations/retire", retire, descendantSession));
    await denied(
      await post("/migrations/proof/finish", retryProof, sourceSession),
    );
    await denied(await login(destination, candidate.id));
    await denied(await login(original, sourceId));
  }
  async function assertIndependentAccess() {
    const current = await session(await login(independent, independentId));
    assert.deepEqual(await json(await read("/session", current)), {
      authority: "credential",
    });
    const view = await list(current);
    assert.equal(view.canEnroll, false);
    assert.equal(view.enrollment, "frozen");
    assert(Array.isArray(view.passkeys));
    const rows = view.passkeys.map((entry: unknown) => object(entry));
    assert.equal(rows.filter((row) => row.state === "active").length, 1);
    await denied(
      await post("/registration/options", { consent: true }, current),
    );
    await denied(
      await post(
        "/migrations/options",
        { ...selection, request: randomUUID() },
        current,
      ),
    );
  }
  const affected = { active: 1, pending: 0, quarantined: 2, retired: 0 };
  stage = "Confirmed descendant: reject stale authority at distrust";
  await assertAffectedPathsDenied();
  lab.advance(1);
  stage =
    "Confirmed descendant: sign in independently without lifting the freeze";
  await assertIndependentAccess();
  await observe(
    lab,
    "After distrust (only independent enrollment active)",
    affected,
  );

  stage = "Confirmed descendant: reject ordinary config rollback";
  await assert.rejects(lab.activateRoutinePolicy(), {
    code: "LAB_ROUTINE_POLICY_UNAVAILABLE",
  });
  stage = "Confirmed descendant: restart with current history";
  await lab.restart();
  await assertAffectedPathsDenied();

  stage = "Confirmed descendant: reject stale backup and rollback";
  await lab.restoreCheckpoint();
  await assert.rejects(lab.restart(), {
    code: "LAB_DISTRUST_HISTORY_MISMATCH",
  });
  await assert.rejects(lab.activateRoutinePolicy(), (error: unknown) => {
    if (!(error instanceof Error) || !("code" in error)) return false;
    return (
      error.code === "LAB_DISTRUST_HISTORY_MISMATCH" ||
      error.code === "LAB_ROUTINE_POLICY_UNAVAILABLE"
    );
  });
  stage = "Confirmed descendant: reconcile history and restart";
  await lab.reconcileIncident();
  await lab.restart();
  await assertAffectedPathsDenied();
  await assertIndependentAccess();
  await observe(lab, "After reconciliation (distrust retained)", affected);
}

try {
  await withLab("Open enrollment", openEnrollment);
  await withLab("Confirmed descendant", confirmedDescendant);
  console.log(
    "Signed software credentials recovered access only through the independent enrollment. Enrollment remains frozen.",
  );
  console.log(
    "The sole-source case remains unresolved. This drill does not establish physical capability or complete support recovery.",
  );
} catch {
  process.stderr.write(
    `Incident drill failed at ${stage}. Check that stage's HTTP decision or credential state.\n`,
  );
  process.exitCode = 1;
}
