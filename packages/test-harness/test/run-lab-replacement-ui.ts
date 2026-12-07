import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { release } from "node:os";
import {
  chromium,
  type Browser,
  type Request,
  type Response,
  type Route,
} from "playwright";
import {
  startRoutineTestLab,
  type MigrationSnapshot,
} from "../../../apps/reference-rp/src/test-interface.ts";
import {
  ordinaryReplayCases,
  type ReplayObservation,
} from "./lab-replay-contract.ts";

type OrdinaryCase = (typeof ordinaryReplayCases)[number];

let stage = "setup";
const rotation = process.argv.includes("--rotation");
const replay = process.argv.includes("--replay");
const faults = process.argv.includes("--faults") || replay;
const replayResults: ReplayObservation[] = [];
const faultResults: object[] = [];
const coexistenceHold =
  "The lab cannot confirm that both passkeys can work separately. Keep your original passkey.";
const possibleOrphan =
  "Your browser or device may have saved a passkey even if the lab does not list it.";
const openAttemptGuidance =
  "A setup attempt is open. Stop it in the lab before starting another. Your device may already have saved a passkey.";
const faultPaths: Record<string, true> = {
  "/": true,
  "/setup": true,
  "/lab-client.mjs": true,
  "/favicon.ico": true,
  "/session": true,
  "/credentials": true,
  "/bootstrap/redeem": true,
  "/logout": true,
  "/registration/options": true,
  "/registration/finish": true,
  "/proof/options": true,
  "/proof/finish": true,
  "/authentication/options": true,
  "/authentication/finish": true,
  "/migrations/options": true,
  "/migrations/finish": true,
  "/migrations/cancel": true,
  "/migrations/proof/options": true,
  "/migrations/proof/finish": true,
};
const es256 = -7;
const challengeLifetimeMs = 120_000;
const targetAlgorithm = rotation ? es256 : -257;
const authenticatorOptions = {
  protocol: "ctap2",
  ctap2Version: "ctap2_0",
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
} as const;

function credentialId(value: unknown): string {
  assert(typeof value === "object" && value !== null && "id" in value);
  assert(typeof value.id === "string" && value.id.length > 0);
  return value.id;
}

function submittedId(value: unknown): string {
  assert(typeof value === "object" && value !== null && "credential" in value);
  return credentialId(value.credential);
}

function stringField(value: unknown, key: string): string {
  assert(
    typeof value === "object" && value !== null && Object.hasOwn(value, key),
  );
  const member: unknown = Reflect.get(value, key);
  assert(typeof member === "string" && member.length > 0);
  return member;
}

async function atBarrier<result>(promise: Promise<result>): Promise<result> {
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => deadline.reject(new Error("Lab barrier did not arrive")),
    5_000,
  );
  try {
    return await Promise.race([promise, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}

function listenerClosed(origin: string): Promise<void> {
  const closed = Promise.withResolvers<void>();
  const socket = connect(Number(new URL(origin).port), "127.0.0.1");
  socket.setTimeout(2_000, () =>
    socket.destroy(new Error("Listener check timed out")),
  );
  socket.once("connect", () =>
    socket.destroy(new Error("Lab listener still open")),
  );
  socket.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "ECONNREFUSED") closed.resolve();
    else closed.reject(error);
  });
  return closed.promise;
}

async function checkReplacementUi(replayCase?: OrdinaryCase): Promise<void> {
  const lab = await startRoutineTestLab();
  let browser: Browser | undefined;
  let disposeAuthenticators: (() => Promise<void>) | undefined;
  try {
    browser = await chromium.launch({
      executablePath:
        process.env.LATCHMAP_CHROMIUM ?? chromium.executablePath(),
      headless: true,
      args: [
        "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
        "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=localhost;127.0.0.1",
      ],
    });
    const browserVersion = browser.version();
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
    });
    let nonLoopback = 0;
    let unexpectedLocal = 0;
    let creationRequests = 0;
    let creationFinishes = 0;
    let retirementRequests = 0;
    const heldRequests = faults
      ? new Map<string, (route: Route) => Promise<void>>()
      : undefined;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== lab.origin) {
        nonLoopback++;
        return route.abort();
      }
      if (faults && !Object.hasOwn(faultPaths, url.pathname)) {
        unexpectedLocal++;
        return route.abort();
      }
      if (url.pathname === "/migrations/options") creationRequests++;
      if (url.pathname === "/migrations/finish") creationFinishes++;
      if (url.pathname === "/migrations/retire") retirementRequests++;
      const hold = heldRequests?.get(url.pathname);
      if (hold !== undefined) return hold(route);
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    if (rotation || faults) {
      // Count native calls without reading their arguments or results.
      await page.addInitScript(`{
        const calls = (window.__latchmapCeremonyCalls = {create: 0, get: 0});
        for (const method of ["create", "get"]) {
          const native = CredentialsContainer.prototype[method];
          CredentialsContainer.prototype[method] = function (...args) {
            const result = Reflect.apply(native, this, args);
            calls[method]++;
            return result;
          };
        }
      }`);
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const authenticators: string[] = [];
    disposeAuthenticators = async () => {
      await Promise.all(
        authenticators.map((authenticatorId) =>
          cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }),
        ),
      );
    };
    async function addAuthenticator(
      transport: "internal" | "usb",
      present: boolean,
    ) {
      const { authenticatorId } = await cdp.send(
        "WebAuthn.addVirtualAuthenticator",
        {
          options: {
            ...authenticatorOptions,
            transport,
            automaticPresenceSimulation: present,
          },
        },
      );
      authenticators.push(authenticatorId);
      return authenticatorId;
    }
    const original = await addAuthenticator("internal", true);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const visible = (text: string) =>
      page.getByText(text, { exact: true }).waitFor();
    const keyState = (label: string, name: string) =>
      page
        .getByRole("row")
        .filter({
          has: page.getByRole("rowheader", { name: label, exact: true }),
        })
        .getByRole("cell", { name, exact: true })
        .waitFor();

    stage = "first passkey";
    await page.goto(`${lab.origin}/setup`);
    await page.getByLabel("Operator code").fill(await lab.issueFirstCode());
    await button("Open setup").click();
    await button("Set up your first passkey").click();
    const [registration] = await Promise.all([
      page.waitForRequest(`${lab.origin}/registration/finish`),
      button("Continue to browser").click(),
    ]);
    const sourceId = submittedId(registration.postDataJSON());
    await visible("Test your first passkey to finish setup.");
    lab.advance(1);
    await button("Test the new passkey").click();
    await keyState("First passkey", "Ready to sign in");
    await button("Sign out").click();
    if (rotation) await lab.activateRotationPolicy();
    else await lab.activateRoutinePolicy();
    await button("Sign in with a passkey").click();
    await visible(coexistenceHold);
    assert.equal(await button("Add a passkey").count(), 0);

    stage = "coexistence preflight";
    const destination = await addAuthenticator("usb", false);
    async function choose(active?: string) {
      for (const id of [original, destination]) {
        await cdp.send("WebAuthn.setAutomaticPresenceSimulation", {
          authenticatorId: id,
          enabled: id === active,
        });
      }
    }
    function assertPasskey(options: object): Promise<unknown> {
      const input = JSON.stringify(options);
      return page.evaluate(
        `navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(${input}), signal: AbortSignal.timeout(3000)}).then(value => value.toJSON())`,
      );
    }
    let probe: string | undefined;
    async function observeCoexistence() {
      await witnessCoexistence(original);
      assert(probe !== undefined);
      // The probe uses a separate account handle and is never registered.
      await removeDestinationKey(probe);
    }
    function removeDestinationKey(id: string) {
      return cdp.send("WebAuthn.removeCredential", {
        authenticatorId: destination,
        credentialId: Buffer.from(id, "base64url").toString("base64"),
      });
    }
    function witnessCoexistence(present?: string) {
      return lab.witnessCoexistence({
        sourceId,
        async original(options) {
          await choose(present);
          if (present === original) return assertPasskey(options);
          const input = JSON.stringify(options);
          return page.evaluate(
            `navigator.credentials.get({
              publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(${input}),
              signal: AbortSignal.timeout(500)
            }).then(value => value?.toJSON(), error => {
              if (error.name !== "TimeoutError" && error.name !== "NotAllowedError") throw error;
              return null;
            })`,
          );
        },
        destination: {
          async create(options) {
            await choose(destination);
            const input = JSON.stringify(options);
            const result: unknown = await page.evaluate(
              `navigator.credentials.create({publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(${input}), signal: AbortSignal.timeout(3000)}).then(value => value.toJSON())`,
            );
            probe = credentialId(result);
            return result;
          },
          get: assertPasskey,
        },
      });
    }
    await observeCoexistence();

    async function selectTarget() {
      await button("Add a passkey").click();
      const target = page.getByRole("radio");
      assert.equal(await target.getAttribute("value"), String(targetAlgorithm));
      await target.check();
    }

    const finishResponse = (path: string) =>
      page.waitForResponse(`${lab.origin}/${path}/finish`);

    async function signIn(id: string, status: 200 | 403) {
      const [result] = await Promise.all([
        finishResponse("authentication"),
        button("Sign in with a passkey").click(),
      ]);
      assert.equal(result.status(), status);
      assert.equal(submittedId(result.request().postDataJSON()), id);
      return result.status();
    }

    async function signInOriginalAgain() {
      await button("Sign out").click();
      await choose(original);
      const status = await signIn(sourceId, 200);
      await keyState("Original passkey", "Ready to sign in");
      return status;
    }

    async function optionsFrom(response: Response): Promise<object> {
      assert.equal(response.status(), 200);
      const body: unknown = await response.json();
      assert(typeof body === "object" && body !== null && "options" in body);
      assert(typeof body.options === "object" && body.options !== null);
      return body.options;
    }

    async function checkCreationOptions(response: Response) {
      const options = await optionsFrom(response);
      assert("pubKeyCredParams" in options);
      assert.deepEqual(options.pubKeyCredParams, [
        { type: "public-key", alg: targetAlgorithm },
      ]);
      assert(
        "excludeCredentials" in options &&
          Array.isArray(options.excludeCredentials),
      );
      assert.deepEqual(options.excludeCredentials.map(credentialId), [
        sourceId,
      ]);
    }

    async function createReplacement(): Promise<string> {
      await selectTarget();
      await choose(destination);
      const [options, created] = await Promise.all([
        page.waitForResponse(`${lab.origin}/migrations/options`),
        finishResponse("migrations"),
        button("Continue to browser").click(),
      ]);
      await checkCreationOptions(options);
      assert.equal(created.status(), 200);
      const id = submittedId(created.request().postDataJSON());
      assert.notEqual(id, sourceId);
      assert.notEqual(id, probe);
      await keyState("New passkey", "Needs a sign-in test");
      assert.equal(await button("Review the old passkey").count(), 0);
      return id;
    }

    async function proveReplacement(id: string) {
      await button("Test the new passkey").click();
      const [proof, options] = await Promise.all([
        finishResponse("migrations/proof"),
        page.waitForResponse(`${lab.origin}/migrations/proof/options`),
        button("Continue to browser").click(),
      ]);
      assert.equal(proof.status(), 200);
      assert.equal(submittedId(proof.request().postDataJSON()), id);
      const assertion = await optionsFrom(options);
      assert(
        "allowCredentials" in assertion &&
          Array.isArray(assertion.allowCredentials),
      );
      assert.deepEqual(assertion.allowCredentials.map(credentialId), [id]);
      await page
        .getByRole("heading", {
          name: "Your new passkey is ready",
          exact: true,
        })
        .waitFor();
      await button("Back to passkeys").click();
      await keyState("Original passkey", "Ready to sign in");
      assert.equal(await button("Review the old passkey").count(), 0);
    }

    async function retireOriginal() {
      await button("Review the old passkey").click();
      await button("Keep old passkey").click();
      await keyState("Original passkey", "Ready to sign in");
      assert.equal(retirementRequests, 0);
      await button("Review the old passkey").click();
      await button("Retire this passkey").click();
      await visible("Original passkey retired");
      await button("Back to sign-in").click();
    }

    async function signInAfterRestart(targetId: string) {
      await lab.restart();
      await context.clearCookies();
      await page.goto(lab.origin);
      await choose(original);
      await signIn(sourceId, 403);
      await page
        .getByRole("heading", { name: "Sign-in did not finish", exact: true })
        .waitFor();
      await button("Back to sign-in").click();
      await choose(destination);
      await signIn(targetId, 200);
      await keyState("Original passkey", "Retired");
      await keyState("New passkey", "Ready to sign in");
    }

    const { policy } = await lab.evidence();
    assert.partialDeepStrictEqual(
      policy,
      rotation
        ? { epoch: 4, revision: "lab-credential-rotation" }
        : { epoch: 2, revision: "lab-ordinary-replacement" },
    );
    assert.match(policy.digest, /^[a-f0-9]{64}$/u);

    async function checkEvidence(
      source: "active" | "retired",
      target?: "pending" | "active",
    ) {
      const observed = await lab.evidence();
      const sourceKey = { algorithm: es256, lifecycle: source, proved: true };
      assert.deepEqual(observed, {
        policy,
        credentials:
          target === undefined
            ? [sourceKey]
            : [
                sourceKey,
                {
                  algorithm: targetAlgorithm,
                  lifecycle: target,
                  proved: target === "active",
                },
              ],
      });
      return observed;
    }

    const environment = {
      platform: process.platform,
      release: release(),
      architecture: process.arch,
      node: process.versions.node,
      browser: browserVersion,
      viewport: 390,
      authenticators: [
        {
          ...authenticatorOptions,
          transport: "internal",
          automaticPresenceSimulation: true,
        },
        {
          ...authenticatorOptions,
          transport: "usb",
          automaticPresenceSimulation: false,
        },
      ],
    };

    async function recordReplay(
      caseId: OrdinaryCase,
      credentials: MigrationSnapshot["credentials"],
      created: number,
      direct: "yes" | "no",
      sourceLosses: number,
    ) {
      const replacements = credentials.filter(
        (key) => key.algorithm === targetAlgorithm,
      );
      replayResults.push({
        case: caseId,
        lane: "observed_virtual",
        at: lab.observedAt(),
        environment: [
          `chromium-${browserVersion}`,
          "playwright-1.64.1",
          "virtual-ctap2",
          `node-${process.versions.node}`,
          `postgres-${await lab.postgresVersion()}`,
          process.platform,
          process.arch,
          environment.release,
        ].join("_"),
        policyDigest: policy.digest,
        facts: {
          direct,
          created,
          persisted: replacements.length,
          proved: replacements.filter((key) => key.proved).length,
          pending: replacements.filter((key) => key.lifecycle === "pending")
            .length,
          retired: credentials.filter((key) => key.lifecycle === "retired")
            .length,
          sourceLosses,
        },
      });
    }

    stage = "defer and consent";
    await page.reload();
    await button("Add a passkey").click();
    assert.equal(await button("Continue to browser").isEnabled(), false);
    await button("Do this later").click();
    await button("Add a passkey").waitFor();
    assert.equal(creationRequests, 0);
    if (rotation || faults) {
      assert.deepEqual(await page.evaluate("window.__latchmapCeremonyCalls"), {
        create: 0,
        get: 0,
      });
    }
    if (rotation) {
      await checkRotation();
      return;
    }
    stage = "registration choice disabled by policy";
    await checkEvidence("active");
    assert.deepEqual(await migrationOptionsStatus(es256), [403, true]);
    assert.equal(creationRequests, 1);
    assert.equal(creationFinishes, 0);
    await checkEvidence("active");
    if (replayCase === "refused") {
      stage = "replay refused: no native creation or SQL row";
      const created: unknown = await page.evaluate(
        "window.__latchmapCeremonyCalls.create",
      );
      assert(typeof created === "number");
      assert.equal(created, 0);
      const sourceStatus = await signInOriginalAgain();
      const observed = await checkEvidence("active");
      await recordReplay(
        "refused",
        observed.credentials,
        created,
        sourceStatus === 200 ? "yes" : "no",
        0,
      );
      assert.equal(retirementRequests + nonLoopback + unexpectedLocal, 0);
      return;
    }
    if (faults) {
      await checkFaults();
      return;
    }

    stage = "persist the different algorithm";
    const targetId = await createReplacement();
    await checkEvidence("active", "pending");

    stage = "separate proof";
    lab.advance(1);
    await proveReplacement(targetId);
    await checkEvidence("active", "active");

    stage = "canceled retest";
    await choose();
    await button("Test the new passkey again").click();
    const [options] = await Promise.all([
      page.waitForResponse(`${lab.origin}/migrations/proof/options`),
      button("Continue to browser").click(),
    ]);
    assert.equal(options.status(), 200);
    await button("Cancel attempt").click();
    await visible("The test did not confirm the new passkey.");
    await keyState("Original passkey", "Ready to sign in");

    stage = "retest with lost reply";
    await choose(destination);
    // Creation, proof and cancellation used the first attempt window.
    lab.advance(60_000);
    let responseStatus: number | undefined;
    cdp.once("Fetch.requestPaused", ({ requestId, responseStatusCode }) => {
      responseStatus = responseStatusCode;
      void cdp
        .send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
        .catch(() => {
          responseStatus = undefined;
        });
    });
    await cdp.send("Fetch.enable", {
      patterns: [
        {
          urlPattern: `${lab.origin}/migrations/proof/finish`,
          requestStage: "Response",
        },
      ],
    });
    await button("Test the new passkey again").click();
    await button("Continue to browser").click();
    await page
      .getByRole("heading", { name: "Your new passkey is ready", exact: true })
      .waitFor();
    assert.equal(responseStatus, 200);
    await cdp.send("Fetch.disable");
    assert.equal(
      await page.getByText("The test did not confirm the new passkey.").count(),
      0,
    );
    await button("Back to passkeys").click();

    stage = "interrupted retest from a stale view";
    await button("Test the new passkey again").click();
    lab.advance(1);
    // Record a separate genuine proof without refreshing the view that is already open.
    const otherProof: unknown = await page.evaluate(`(async () => {
      const { replacement } = await (await fetch("/credentials")).json();
      const { operation } = replacement;
      const cookie = "__Host-latchmap_csrf=";
      const csrf = document.cookie.split("; ").find((value) => value.startsWith(cookie)).slice(cookie.length);
      const send = (path, body) => fetch("/migrations/proof/" + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-latchmap-csrf": csrf },
        body: JSON.stringify(body),
      });
      const issue = await send("options", { operation });
      if (!issue.ok) return false;
      const { options, proofReceipt } = await issue.json();
      const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
      const credential = await navigator.credentials.get({ publicKey });
      const saved = await send("finish", { operation, credential: credential.toJSON() });
      const status = await (await fetch("/credentials")).json();
      return saved.ok && status.replacement.proofReceipt === proofReceipt;
    })()`);
    assert.equal(otherProof, true);
    let aborted = false;
    await page.route(
      `${lab.origin}/migrations/proof/finish`,
      (route) => {
        aborted = true;
        return route.abort();
      },
      { times: 1 },
    );
    await button("Continue to browser").click();
    await visible("The test did not confirm the new passkey.");
    assert(aborted);
    assert.equal(
      await page
        .getByRole("heading", {
          name: "Your new passkey is ready",
          exact: true,
        })
        .count(),
      0,
    );
    await keyState("Original passkey", "Ready to sign in");
    await button("Sign out").click();

    stage = "fresh sign-in and explicit retirement";
    await signIn(targetId, 200);
    await retireOriginal();
    await checkEvidence("retired", "active");

    stage = "migration app and database restart";
    await signInAfterRestart(targetId);
    const evidence = await checkEvidence("retired", "active");
    assert.equal(creationRequests, 2);
    assert.equal(creationFinishes, 1);
    assert.equal(retirementRequests, 1);
    assert.equal(nonLoopback, 0);
    console.log(
      JSON.stringify({
        lane: "algorithm_migration",
        category: "observed_virtual",
        environment,
        evidence,
        outcomes: {
          algorithmMigrations: 1,
          disabledRegistrationChoice: { algorithm: es256, status: 403 },
          retired: retirementRequests,
          sourceLoginAfterRestart: 403,
          targetLoginAfterRestart: 200,
        },
        canceledRetest: "no new proof shown",
        lostReply: "reconciled from saved proof",
        staleView: "no credit from another test",
        keptUntilExplicitRetirement: true,
        nonLoopback,
      }),
    );

    function migrationOptionsStatus(target: number, request?: string) {
      return page.evaluate(`(async () => {
        const prefix = "__Host-latchmap_csrf=";
        const csrf = document.cookie.split("; ").find(part => part.startsWith(prefix));
        if (!csrf) throw new Error("Expected a synthetic account session");
        const response = await fetch("/migrations/options", {
          method: "POST",
          mode: "same-origin",
          redirect: "error",
          headers: {"content-type": "application/json", "x-latchmap-csrf": csrf.slice(prefix.length)},
          body: JSON.stringify({
            consent: true,
            target: ${target},
            request: ${request === undefined ? "crypto.randomUUID()" : JSON.stringify(request)}
          })
        });
        return [response.status, response.status === 403 && (await response.json()).error === "denied"];
      })()`);
    }

    async function checkFaults() {
      assert(heldRequests);
      const requests = heldRequests;
      function holdRequest(path: string) {
        assert(!requests.has(path));
        const arrival = Promise.withResolvers<Request>();
        const decision = Promise.withResolvers<
          "send" | "discard_reply" | "abort"
        >();
        const receipt = Promise.withResolvers<number>();
        void receipt.promise.catch(() => undefined);
        let completion: Promise<void> | undefined;
        async function deliver(route: Route) {
          switch (await decision.promise) {
            case "send":
              await route.continue();
              return;
            case "discard_reply": {
              const response = await route.fetch({
                maxRedirects: 0,
                timeout: 5_000,
              });
              const status = response.status();
              await response.dispose();
              await route.abort();
              receipt.resolve(status);
              return;
            }
            case "abort":
              await route.abort();
          }
        }
        requests.set(path, (route) => {
          requests.delete(path);
          arrival.resolve(route.request());
          completion = deliver(route);
          return completion.catch(receipt.reject);
        });
        return {
          arrived: () => atBarrier(arrival.promise),
          send: () => decision.resolve("send"),
          discardReply: () => {
            decision.resolve("discard_reply");
            return atBarrier(receipt.promise);
          },
          async close() {
            requests.delete(path);
            decision.resolve("abort");
            await completion;
          },
        };
      }

      async function withCreation(
        inspect: (attempt: {
          operation: string;
          id: string;
          request: string;
          send: () => void;
          discardReply: () => Promise<number>;
          before: MigrationSnapshot;
          startedAt: string;
          created: number;
        }) => Promise<void>,
      ) {
        const startedAt = new Date().toISOString();
        await selectTarget();
        const nativeCalls: unknown = await page.evaluate(
          "window.__latchmapCeremonyCalls.create",
        );
        assert(typeof nativeCalls === "number");
        await choose(destination);
        const held = holdRequest("/migrations/finish");
        try {
          const [options] = await Promise.all([
            page.waitForResponse(`${lab.origin}/migrations/options`),
            button("Continue to browser").click(),
          ]);
          await checkCreationOptions(options);
          const operation = stringField(await options.json(), "operation");
          const request = stringField(
            options.request().postDataJSON(),
            "request",
          );
          const submission: unknown = (await held.arrived()).postDataJSON();
          assert.equal(stringField(submission, "operation"), operation);
          const id = submittedId(submission);
          assert.notEqual(id, sourceId);
          assert.notEqual(id, probe);
          const callsAfter: unknown = await page.evaluate(
            "window.__latchmapCeremonyCalls.create",
          );
          assert(typeof callsAfter === "number");
          const created = callsAfter - nativeCalls;
          assert.equal(created, 1);
          const before = await lab.migrationSnapshot(operation);
          assert.equal(before.state, "open");
          assert.deepEqual(
            before.credentials,
            (await checkEvidence("active")).credentials,
          );
          assert.deepEqual(before.challenges, [
            { purpose: "registration", state: "issued" },
          ]);
          await inspect({
            operation,
            id,
            request,
            send: held.send,
            discardReply: held.discardReply,
            before,
            startedAt,
            created,
          });
        } finally {
          await held.close();
        }
      }

      function report(
        caseId: string,
        startedAt: string,
        result: {
          before: MigrationSnapshot;
          after: MigrationSnapshot;
          pendingAfterRestart?: MigrationSnapshot;
          expiry?: { barrier: string; elapsedMs: number };
          status: number | Record<string, number | boolean>;
          nextSafeAction: string;
          device: string;
        },
      ) {
        faultResults.push({
          case: caseId,
          lane: "replacement_ui_faults",
          category: "observed_virtual",
          startedAt,
          endedAt: new Date().toISOString(),
          environment,
          policy,
          result: "pass",
          ...result,
          limitations:
            "Synthetic virtual devices only. No physical sync or overwrite was tested.",
        });
      }

      async function confirmOrphanAndStop(id: string) {
        await visible(possibleOrphan);
        await visible(openAttemptGuidance);
        await keyState("Original passkey", "Ready to sign in");
        assert.equal(await button("Test the new passkey").count(), 0);
        assert.equal(await button("Add a passkey").count(), 0);
        await choose(destination);
        const options = JSON.stringify({
          rpId: new URL(lab.origin).hostname,
          challenge: randomBytes(32).toString("base64url"),
          allowCredentials: [{ id, type: "public-key" }],
          userVerification: "required",
          timeout: 3_000,
        });
        // Check the ID in the browser. Do not return or submit the assertion.
        assert.equal(
          await page.evaluate(
            `navigator.credentials.get({
            publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(${options})
          }).then(value => value?.id === ${JSON.stringify(id)})`,
          ),
          true,
        );
        const [canceled] = await Promise.all([
          page.waitForResponse(`${lab.origin}/migrations/cancel`),
          button("Cancel setup attempt").click(),
        ]);
        assert.equal(canceled.status(), 204);
        await button("Add a passkey").waitFor();
        await removeDestinationKey(id);
      }

      const checkRollback = () =>
        withCreation(
          async ({ operation, id, send, before, startedAt, created }) => {
            let removedSource = false;
            const pause = lab.pauseMigration({
              kind: "registration_save",
              operation,
            });
            try {
              const [finished] = await Promise.all([
                finishResponse("migrations"),
                (async () => {
                  send();
                  await atBarrier(pause.reached);
                  if (replayCase === "source-loss") {
                    stage =
                      "replay source-loss: remove the disposable original at the rollback barrier";
                    await cdp.send("WebAuthn.removeCredential", {
                      authenticatorId: original,
                      credentialId: Buffer.from(sourceId, "base64url").toString(
                        "base64",
                      ),
                    });
                    removedSource = true;
                  }
                  pause.resume("rollback");
                })(),
              ]);
              assert.equal(finished.status(), 503);
            } finally {
              pause.resume();
            }
            const after = await lab.migrationSnapshot(operation);
            assert.deepEqual(after, {
              ...before,
              challenges: [{ purpose: "registration", state: "claimed" }],
            });
            if (replayCase === "source-loss") {
              stage =
                "replay source-loss: check the original with virtual presence enabled";
              await visible(possibleOrphan);
              await choose(original);
              // CDP confirmed deletion. The native check alone would not prove loss.
              await assert.rejects(
                assertPasskey({
                  rpId: new URL(lab.origin).hostname,
                  challenge: randomBytes(32).toString("base64url"),
                  allowCredentials: [{ id: sourceId, type: "public-key" }],
                  userVerification: "required",
                }),
                /NotAllowedError|TimeoutError/u,
              );
              stage = "replay source-loss: real RP refuses the exact orphan";
              await button("Sign out").click();
              await choose(destination);
              const orphanStatus = await signIn(id, 403);
              stage = "replay source-loss: check committed SQL state";
              await page
                .getByRole("heading", {
                  name: "Sign-in did not finish",
                  exact: true,
                })
                .waitFor();
              assert.deepEqual(await lab.migrationSnapshot(operation), after);
              assert(removedSource && orphanStatus === 403);
              await recordReplay(
                "source-loss",
                after.credentials,
                created,
                "no",
                Number(removedSource),
              );
              return;
            }
            await confirmOrphanAndStop(id);
            assert.equal(
              (await lab.migrationSnapshot(operation)).state,
              "cancelled",
            );
            const sourceStatus = await signInOriginalAgain();
            if (replayCase === "rollback") {
              await recordReplay(
                "rollback",
                after.credentials,
                created,
                sourceStatus === 200 ? "yes" : "no",
                Number(removedSource),
              );
              return;
            }
            report("registration_save_rollback", startedAt, {
              before,
              after,
              status: 503,
              nextSafeAction:
                "Stop the open attempt and keep the original passkey. It signed in.",
              device:
                "Exact orphan answered a native assertion without lab credit. Only that disposable key was removed.",
            });
          },
        );
      if (
        replayCase === undefined ||
        replayCase === "rollback" ||
        replayCase === "source-loss"
      ) {
        stage = "registration rollback after native creation";
        await checkRollback();
      }
      if (replayCase === "source-loss" || replayCase === "rollback") {
        assert.equal(creationRequests, 2);
        assert.equal(creationFinishes, 1);
        assert.equal(retirementRequests + nonLoopback + unexpectedLocal, 0);
        return;
      }

      async function checkExpiry() {
        stage = "hold native finish through challenge expiry";
        await withCreation(
          async ({ operation, id, request, send, before, startedAt }) => {
            const finished = finishResponse("migrations");
            lab.advance(challengeLifetimeMs);
            send();
            assert.equal((await finished).status(), 403);
            const after = await lab.migrationSnapshot(operation);
            assert.deepEqual(after, before);
            await confirmOrphanAndStop(id);
            await signInOriginalAgain();
            report("registration_finish_expired", startedAt, {
              before,
              after,
              status: 403,
              expiry: {
                barrier:
                  "native creation finished before the HTTP request was sent",
                elapsedMs: challengeLifetimeMs,
              },
              nextSafeAction:
                "Stop the open attempt and sign in with the original passkey.",
              device:
                "Exact orphan answered a native assertion. Only that disposable key was removed. No browser timeout was inferred.",
            });

            stage = "withhold original device presence";
            const lossStartedAt = new Date().toISOString();
            const beforeLoss = await lab.migrationSnapshot(operation);
            await assert.rejects(witnessCoexistence(), {
              message: "LAB_COEXISTENCE_NOT_OBSERVED",
            });
            await page.reload();
            await visible(coexistenceHold);
            assert.equal(await button("Add a passkey").count(), 0);
            assert.deepEqual(
              await migrationOptionsStatus(targetAlgorithm, request),
              [403, true],
            );
            const afterLoss = await lab.migrationSnapshot(operation);
            assert.deepEqual(afterLoss, beforeLoss);
            await checkEvidence("active");
            report("original_device_withheld", lossStartedAt, {
              before: beforeLoss,
              after: afterLoss,
              status: 403,
              nextSafeAction:
                "Do not create a replacement until the original and separate option can be checked.",
              device:
                "Virtual original presence withheld. The source row stayed active. No key was deleted.",
            });
            await observeCoexistence();
            await page.reload();
          },
        );
      }
      if (replayCase === undefined) await checkExpiry();

      stage = "commit then lose native registration response";
      await withCreation(
        async ({
          operation,
          id,
          request,
          discardReply,
          before,
          startedAt,
          created,
        }) => {
          const reconciliation = holdRequest("/session");
          const pause = lab.pauseMigration({
            kind: "registration_save",
            operation,
          });
          try {
            const [status] = await Promise.all([
              discardReply(),
              (async () => {
                await atBarrier(pause.reached);
                pause.resume("commit");
              })(),
            ]);
            assert.equal(status, 200);
            await reconciliation.arrived();

            stage = "restart before checking saved status";
            await lab.restart();
            const statusReceived = page.waitForResponse(
              `${lab.origin}/credentials`,
            );
            reconciliation.send();
            const statusResponse = await statusReceived;
            assert.equal(statusResponse.status(), 200);
            const statusView: unknown = await statusResponse.json();
            assert(
              typeof statusView === "object" &&
                statusView !== null &&
                "replacement" in statusView,
            );
            assert.equal(
              stringField(statusView.replacement, "operation"),
              operation,
            );
            assert.equal(
              stringField(statusView.replacement, "kind"),
              "pending_proof",
            );
            await keyState("New passkey", "Needs a sign-in test");
            await keyState("Original passkey", "Ready to sign in");
            assert.equal(await button("Test the new passkey").count(), 0);
            assert.equal(await button("Add a passkey").count(), 0);
          } finally {
            pause.resume();
            await reconciliation.close();
          }
          const pending = await lab.migrationSnapshot(operation);
          assert.equal(pending.state, "pending_proof");
          assert.deepEqual(pending.events, [
            ...before.events,
            "OPERATION_PENDING_PROOF",
          ]);
          assert.deepEqual(
            pending.credentials,
            (await checkEvidence("active", "pending")).credentials,
          );
          assert.deepEqual(pending.challenges, [
            { purpose: "registration", state: "consumed" },
          ]);

          stage = "retry in the original session after restart";
          lab.advance(1);
          await observeCoexistence();
          await page.reload();
          await button("Test the new passkey").waitFor();
          assert.deepEqual(
            await migrationOptionsStatus(targetAlgorithm, request),
            [409, false],
          );
          assert.deepEqual(await lab.migrationSnapshot(operation), pending);

          stage = "pending target cannot sign in";
          await button("Sign out").click();
          await choose(destination);
          await signIn(id, 403);
          await button("Back to sign-in").click();
          await choose(original);
          const originalStatus = await signIn(sourceId, 200);
          await keyState("New passkey", "Needs a sign-in test");
          await button("Test the new passkey").waitFor();
          assert.deepEqual(await lab.migrationSnapshot(operation), pending);
          if (replayCase === "pending") {
            await recordReplay(
              "pending",
              pending.credentials,
              created,
              originalStatus === 200 ? "yes" : "no",
              0,
            );
            return;
          }

          stage = "fresh witness and exact native proof";
          await choose(destination);
          await proveReplacement(id);
          const after = await lab.migrationSnapshot(operation);
          assert.equal(after.state, "proved");
          assert.deepEqual(after.events, [
            ...pending.events,
            "OPERATION_PROVED",
          ]);
          assert.deepEqual(
            after.credentials,
            (await checkEvidence("active", "active")).credentials,
          );
          assert.deepEqual(after.challenges, [
            { purpose: "registration", state: "consumed" },
            { purpose: "proof", state: "consumed" },
          ]);
          await button("Sign out").click();
          await signIn(id, 200);
          await keyState("New passkey", "Ready to sign in");
          if (replayCase === "proved") {
            lab.advance(60_000);
            const sourceStatus = await signInOriginalAgain();
            await recordReplay(
              "proved",
              after.credentials,
              created,
              sourceStatus === 200 ? "yes" : "no",
              0,
            );
            return;
          }
          report("registration_reply_lost", startedAt, {
            before,
            pendingAfterRestart: pending,
            after,
            status: {
              response: 200,
              delivered: false,
              optionsRetry: 409,
              pendingLogin: 403,
              originalLogin: 200,
              provedLogin: 200,
            },
            nextSafeAction:
              "Sign in with the original. Refresh the witness and test the saved key before using it.",
            device:
              "Separate virtual destination. Its exact new key was refused before proof and accepted after proof.",
          });
        },
      );
      stage = "fault lane network and teardown";
      assert.equal(creationRequests, replayCase === undefined ? 6 : 3);
      assert.equal(creationFinishes, replayCase === undefined ? 3 : 1);
      assert.equal(retirementRequests, 0);
      assert.equal(nonLoopback, 0);
      assert.equal(unexpectedLocal, 0);
    }

    async function checkRotation() {
      async function cancelPrompt(path: string, method: "create" | "get") {
        await page.waitForFunction(
          `window.__latchmapCeremonyCalls.${method} === 1`,
          undefined,
          { timeout: 5_000 },
        );
        const [canceled] = await Promise.all([
          page.waitForResponse(`${lab.origin}/${path}/cancel`),
          button("Cancel attempt").click(),
        ]);
        assert.equal(canceled.status(), 204);
      }

      stage = "rotation evidence at offer";
      await checkEvidence("active");

      stage = "rotation with destination withheld";
      await choose();
      await selectTarget();
      const [options] = await Promise.all([
        page.waitForResponse(`${lab.origin}/migrations/options`),
        button("Continue to browser").click(),
      ]);
      await checkCreationOptions(options);
      await cancelPrompt("migrations", "create");
      await visible(possibleOrphan);
      await keyState("Original passkey", "Ready to sign in");
      assert.equal(creationRequests, 1);
      assert.equal(creationFinishes, 0);
      assert.equal(retirementRequests, 0);
      await checkEvidence("active");

      stage = "rotation to a separate pending key";
      const targetId = await createReplacement();
      await checkEvidence("active", "pending");

      stage = "rotation proof options";
      await choose();
      await button("Test the new passkey").click();
      const [proofOptions] = await Promise.all([
        page.waitForResponse(`${lab.origin}/migrations/proof/options`),
        button("Continue to browser").click(),
      ]);
      stage = `rotation proof scope (${proofOptions.status()})`;
      const assertion = await optionsFrom(proofOptions);
      assert(
        "allowCredentials" in assertion &&
          Array.isArray(assertion.allowCredentials),
      );
      assert.deepEqual(assertion.allowCredentials.map(credentialId), [
        targetId,
      ]);
      stage = "rotation cancel before proof";
      await cancelPrompt("migrations/proof", "get");
      await visible("The test did not confirm the new passkey.");
      await keyState("New passkey", "Needs a sign-in test");
      await keyState("Original passkey", "Ready to sign in");
      assert.equal(await button("Review the old passkey").count(), 0);
      await checkEvidence("active", "pending");

      stage = "rotation exact-key proof";
      lab.advance(60_000);
      await choose(destination);
      await proveReplacement(targetId);
      await checkEvidence("active", "active");

      stage = "rotation fresh sign-in and retirement";
      await button("Sign out").click();
      lab.advance(1);
      await signIn(targetId, 200);
      await retireOriginal();
      await checkEvidence("retired", "active");

      stage = "rotation app and database restart";
      await signInAfterRestart(targetId);
      const evidence = await checkEvidence("retired", "active");
      assert.equal(creationRequests, 2);
      assert.equal(creationFinishes, 1);
      assert.equal(retirementRequests, 1);
      assert.equal(nonLoopback, 0);
      console.log(
        JSON.stringify({
          lane: "credential_rotation",
          category: "observed_virtual",
          environment,
          evidence,
          outcomes: {
            algorithmMigrations: 0,
            deferredWithoutPrompt: 1,
            canceledWithDestinationWithheld: 1,
            canceledProofWithTargetWithheld: 1,
            registeredAndProved: creationFinishes,
            retired: retirementRequests,
            refusedAfterRestart: 1,
            acceptedAfterRestart: 1,
          },
          nonLoopback,
        }),
      );
    }
  } finally {
    try {
      try {
        if (faults) await disposeAuthenticators?.();
      } finally {
        await browser?.close();
      }
    } finally {
      await lab.close();
    }
    if (faults) {
      assert.equal(browser?.isConnected(), false);
      await listenerClosed(lab.origin);
    }
  }
}

try {
  assert(!(rotation && faults));
  if (replay) {
    for (const caseId of ordinaryReplayCases) await checkReplacementUi(caseId);
    for (const observation of replayResults)
      console.log(JSON.stringify({ replay: observation }));
  } else {
    await checkReplacementUi();
  }
  for (const result of faultResults) {
    console.log(
      JSON.stringify({
        ...result,
        network: { unexpectedPageRequests: 0 },
        cleanup: {
          authenticators: "removed",
          browser: "closed",
          lab: "reset",
          listener: "closed",
        },
      }),
    );
  }
} catch {
  process.stderr.write(`Local replacement UI check failed at ${stage}\n`);
  process.exitCode = 1;
}
