import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openLab } from "./lab-process.ts";
import { checkSoftwareCeremonies } from "./lab-protocol.ts";

let stage = "setup";
function step(name: string) {
  stage = name;
}

async function checkBrowser() {
  const lab = openLab();
  let server: Awaited<ReturnType<typeof lab.serve>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    server = await lab.serve();
    const { origin } = server;
    step("browser:launch");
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
    step("browser:setup");
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
    });
    let nonLoopback = 0;
    let creationRequests = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === "/registration/options") creationRequests++;
        return route.continue();
      }
      nonLoopback++;
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send(
      "WebAuthn.addVirtualAuthenticator",
      {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
          defaultBackupEligibility: true,
          defaultBackupState: false,
        },
      },
    );
    try {
      const visible = async (text: string) =>
        page.getByText(text, { exact: true }).waitFor({ state: "visible" });
      const ready = async () =>
        page
          .getByRole("cell", { name: "Ready to sign in", exact: true })
          .waitFor({ state: "visible" });
      const click = async (name: string) =>
        page.getByRole("button", { name, exact: true }).click();
      step("browser:signed-out");
      await page.goto(origin);
      await visible("Sign in to Paper Mill");
      assert.equal(
        await page
          .getByRole("button", { name: "Set up your first passkey" })
          .count(),
        0,
      );
      step("browser:bootstrap");
      await page.goto(`${origin}/setup`);
      await page.getByLabel("Operator code").fill(lab.code());
      await click("Open setup");
      await visible("Passkeys: None saved");
      step("browser:defer");
      await click("Set up your first passkey");
      await click("Do this later");
      await visible("Passkeys: None saved");
      assert.equal(creationRequests, 0);
      step("browser:registration");
      await click("Set up your first passkey");
      const [registration] = await Promise.all([
        page.waitForRequest(`${origin}/registration/finish`),
        click("Continue to browser"),
      ]);
      const body: unknown = registration.postDataJSON();
      assert(typeof body === "object" && body !== null && "credential" in body);
      const { credential } = body;
      assert(
        typeof credential === "object" &&
          credential !== null &&
          "id" in credential,
      );
      assert(typeof credential.id === "string");
      const credentialId = Buffer.from(credential.id, "base64url").toString(
        "base64",
      );
      await visible("Test your first passkey to finish setup.");
      assert.equal(creationRequests, 1);
      step("browser:bound-proof");
      await click("Test the new passkey");
      await ready();
      step("browser:sign-out-after-proof");
      await click("Sign out");
      await visible("Sign in to Paper Mill");
      step("browser:restart-after-process-death");
      await server.crash();
      server = undefined;
      lab.restartDatabase();
      server = await lab.serve(new URL(origin).port);
      assert.equal(server.origin, origin);
      await page.goto(origin);
      step("browser:login-after-restart");
      await click("Sign in with a passkey");
      await ready();
      const focus = await page.evaluate("document.activeElement?.textContent");
      assert.equal(focus, "Passkeys");
      assert.equal(
        await page.evaluate(
          "document.documentElement.scrollWidth <= innerWidth",
        ),
        true,
      );
      await click("Sign out");
      await visible("Sign in to Paper Mill");
      const status = await context.request.get(`${origin}/session`);
      assert.equal(status.status(), 403);

      async function trySignIn(expected: number) {
        const [response] = await Promise.all([
          page.waitForResponse(`${origin}/authentication/finish`),
          click("Sign in with a passkey"),
        ]);
        assert.equal(response.status(), expected);
      }
      step("browser:backup-state-update");
      const before = await lab.credentialFlags();
      assert.equal(before.length, 1);
      assert.partialDeepStrictEqual(before[0], {
        eligible: true,
        backedUp: false,
      });
      await cdp.send("WebAuthn.setCredentialProperties", {
        authenticatorId,
        credentialId,
        backupState: true,
      });
      await trySignIn(200);
      await ready();
      const saved = await lab.credentialFlags();
      assert.equal(saved.length, 1);
      assert.partialDeepStrictEqual(saved[0], {
        eligible: true,
        backedUp: true,
      });
      await click("Sign out");
      await visible("Sign in to Paper Mill");

      step("browser:backup-eligibility-mismatch");
      await cdp.send("WebAuthn.setCredentialProperties", {
        authenticatorId,
        credentialId,
        backupEligibility: false,
        backupState: false,
      });
      await trySignIn(403);
      await visible("Sign-in did not finish");
      assert.deepEqual(await lab.credentialFlags(), saved);
      await click("Back to sign-in");
      await cdp.send("WebAuthn.setCredentialProperties", {
        authenticatorId,
        credentialId,
        backupEligibility: true,
      });
      await trySignIn(200);
      await ready();
      assert.partialDeepStrictEqual((await lab.credentialFlags())[0], {
        eligible: true,
        backedUp: false,
      });
      await click("Sign out");
      assert.equal(nonLoopback, 0);
      return {
        version: browser.version(),
        lane: "Chromium virtual authenticator",
        consent: "defer opened no request",
        result:
          "register, separate proof, restart HTTP and PostgreSQL, sign in, sign out",
        processDeath:
          "isolated HTTP process stopped with SIGKILL before restart",
        backupFlags:
          "BE mismatch refused without a write; signed BS changes persisted",
        nonLoopback,
      };
    } finally {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", {
        authenticatorId,
      });
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        await server?.stop();
      } finally {
        lab.reset();
      }
    }
  }
}

async function checkFailedBrowserSetup() {
  step("browser:failed-setup-cleanup");
  const lab = openLab();
  try {
    const server = await lab.serve();
    try {
      await assert.rejects(async () => {
        // The Node executable cannot start a Chromium session.
        const unexpected = await chromium.launch({
          executablePath: process.execPath,
          timeout: 3_000,
        });
        await unexpected.close();
      });
    } finally {
      await server.stop();
    }
    await assert.rejects(
      fetch(server.origin, { signal: AbortSignal.timeout(1_000) }),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        return (
          typeof error.cause === "object" &&
          error.cause !== null &&
          "code" in error.cause &&
          error.cause.code === "ECONNREFUSED"
        );
      },
    );
  } finally {
    lab.reset();
  }
}

try {
  const software = await checkSoftwareCeremonies(step);
  const browser = await checkBrowser();
  await checkFailedBrowserSetup();
  console.log(
    JSON.stringify({
      probe: "local-lab-webauthn",
      library: "14.1.0",
      software,
      browser,
      cleanup: "complete",
      failedBrowserSetup: "HTTP stopped and disposable database removed",
    }),
  );
} catch {
  process.stderr.write(`Local WebAuthn check failed at ${stage}\n`);
  process.exitCode = 1;
}
