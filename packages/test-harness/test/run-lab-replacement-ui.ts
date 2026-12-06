import assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import { startRoutineTestLab } from "../../../apps/reference-rp/src/test-interface.ts";

let stage = "setup";

function credentialId(value: unknown): string {
  assert(typeof value === "object" && value !== null && "id" in value);
  assert(typeof value.id === "string" && value.id.length > 0);
  return value.id;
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
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
    });
    let nonLoopback = 0;
    let creationRequests = 0;
    let retirementRequests = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== lab.origin) {
        nonLoopback++;
        return route.abort();
      }
      if (url.pathname === "/migrations/options") creationRequests++;
      if (url.pathname === "/migrations/retire") retirementRequests++;
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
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
            protocol: "ctap2",
            transport,
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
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
    const submitted: unknown = registration.postDataJSON();
    assert(
      typeof submitted === "object" &&
        submitted !== null &&
        "credential" in submitted,
    );
    const sourceId = credentialId(submitted.credential);
    await visible("Test your first passkey to finish setup.");
    lab.advance(1);
    await button("Test the new passkey").click();
    await keyState("First passkey", "Ready to sign in");
    await button("Sign out").click();
    await lab.activateRoutinePolicy();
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

    stage = "defer and consent";
    await page.reload();
    await button("Add a passkey").click();
    assert.equal(await button("Continue to browser").isEnabled(), false);
    await button("Do this later").click();
    await button("Add a passkey").waitFor();
    assert.equal(creationRequests, 0);
    await button("Add a passkey").click();
    await page.getByRole("radio").check();
    await choose(destination);
    await button("Continue to browser").click();
    await keyState("New passkey", "Needs a sign-in test");
    assert.equal(creationRequests, 1);
    assert.equal(await button("Review the old passkey").count(), 0);

    stage = "separate proof";
    lab.advance(1);
    await button("Test the new passkey").click();
    await button("Continue to browser").click();
    await page
      .getByRole("heading", { name: "Your new passkey is ready", exact: true })
      .waitFor();
    await button("Back to passkeys").click();
    await keyState("Original passkey", "Ready to sign in");
    assert.equal(await button("Review the old passkey").count(), 0);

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
    await button("Sign in with a passkey").click();
    await button("Review the old passkey").click();
    await button("Keep old passkey").click();
    await keyState("Original passkey", "Ready to sign in");
    assert.equal(retirementRequests, 0);
    await button("Review the old passkey").click();
    await button("Retire this passkey").click();
    await visible("Original passkey retired");
    await button("Back to sign-in").click();
    await button("Sign in with a passkey").click();
    await keyState("Original passkey", "Retired");
    await keyState("New passkey", "Ready to sign in");
    assert.equal(nonLoopback, 0);
    console.log(
      JSON.stringify({
        browser: browser.version(),
        viewport: 390,
        canceledRetest: "no new proof shown",
        lostReply: "reconciled from saved proof",
        staleView: "no credit from another test",
        keptUntilExplicitRetirement: true,
        nonLoopback,
      }),
    );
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
