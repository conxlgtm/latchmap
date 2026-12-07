import assert from "node:assert/strict";
import { release } from "node:os";
import { chromium, type Browser, type Response } from "playwright";
import { startRoutineTestLab } from "../../../apps/reference-rp/src/test-interface.ts";

let stage = "setup";
const rotation = process.argv.includes("--rotation");
const es256 = -7;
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

async function checkReplacementUi(): Promise<void> {
  const lab = await startRoutineTestLab();
  let browser: Browser | undefined;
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
    let creationRequests = 0;
    let creationFinishes = 0;
    let retirementRequests = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== lab.origin) {
        nonLoopback++;
        return route.abort();
      }
      if (url.pathname === "/migrations/options") creationRequests++;
      if (url.pathname === "/migrations/finish") creationFinishes++;
      if (url.pathname === "/migrations/retire") retirementRequests++;
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    if (rotation) {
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
    await visible(
      "The lab cannot confirm that both passkeys can work separately. Keep your original passkey.",
    );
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
        `navigator.credentials.get({publicKey: {...PublicKeyCredential.parseRequestOptionsFromJSON(${input}), timeout: 3000}}).then(value => value.toJSON())`,
      );
    }
    let probe: string | undefined;
    await lab.witnessCoexistence({
      sourceId,
      async original(options) {
        await choose(original);
        return assertPasskey(options);
      },
      destination: {
        async create(options) {
          await choose(destination);
          const input = JSON.stringify(options);
          const result: unknown = await page.evaluate(
            `navigator.credentials.create({publicKey: {...PublicKeyCredential.parseCreationOptionsFromJSON(${input}), timeout: 3000}}).then(value => value.toJSON())`,
          );
          probe = credentialId(result);
          return result;
        },
        get: assertPasskey,
      },
    });
    assert(probe !== undefined);
    // The preflight key is not registered. Remove it from this disposable authenticator before discovery.
    await cdp.send("WebAuthn.removeCredential", {
      authenticatorId: destination,
      credentialId: Buffer.from(probe, "base64url").toString("base64"),
    });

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
      const [proof] = await Promise.all([
        finishResponse("migrations/proof"),
        button("Continue to browser").click(),
      ]);
      assert.equal(proof.status(), 200);
      assert.equal(submittedId(proof.request().postDataJSON()), id);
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

    stage = "defer and consent";
    await page.reload();
    await button("Add a passkey").click();
    assert.equal(await button("Continue to browser").isEnabled(), false);
    await button("Do this later").click();
    await button("Add a passkey").waitFor();
    assert.equal(creationRequests, 0);
    if (rotation) {
      assert.deepEqual(await page.evaluate("window.__latchmapCeremonyCalls"), {
        create: 0,
        get: 0,
      });
      await checkRotation();
      return;
    }
    stage = "registration choice disabled by policy";
    await checkEvidence("active");
    const rejected: unknown = await page.evaluate(`(async () => {
      const prefix = "__Host-latchmap_csrf=";
      const csrf = document.cookie.split("; ").find((part) => part.startsWith(prefix));
      if (!csrf) throw new Error("Expected the synthetic session to be active");
      const response = await fetch("/migrations/options", {
        method: "POST",
        mode: "same-origin",
        redirect: "error",
        headers: { "content-type": "application/json", "x-latchmap-csrf": csrf.slice(prefix.length) },
        body: JSON.stringify({ consent: true, target: ${es256}, request: crypto.randomUUID() }),
      });
      return response.status === 403 && (await response.json()).error === "denied";
    })()`);
    assert.equal(rejected, true);
    assert.equal(creationRequests, 1);
    assert.equal(creationFinishes, 0);
    await checkEvidence("active");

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
      await visible(
        "Your browser or device may have saved a passkey even if the lab does not list it.",
      );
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
      await browser?.close();
    } finally {
      await lab.close();
    }
  }
}

try {
  await checkReplacementUi();
} catch {
  process.stderr.write(`Local replacement UI check failed at ${stage}\n`);
  process.exitCode = 1;
}
