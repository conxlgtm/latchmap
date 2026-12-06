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
      await click("Continue to browser");
      await visible("Test your first passkey to finish setup.");
      assert.equal(creationRequests, 1);
      step("browser:bound-proof");
      await click("Test the new passkey");
      await ready();
      step("browser:sign-out-after-proof");
      await click("Sign out");
      await visible("Sign in to Paper Mill");
      step("browser:restart");
      await server.stop();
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
      assert.equal(nonLoopback, 0);
      return {
        version: browser.version(),
        lane: "Chromium virtual authenticator",
        consent: "defer opened no request",
        result:
          "register, separate proof, restart HTTP and PostgreSQL, sign in, sign out",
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

try {
  const software = await checkSoftwareCeremonies(step);
  const browser = await checkBrowser();
  console.log(
    JSON.stringify({
      probe: "local-lab-webauthn",
      library: "14.1.0",
      software,
      browser,
      cleanup: "complete",
    }),
  );
} catch {
  process.stderr.write(`Local WebAuthn check failed at ${stage}\n`);
  process.exitCode = 1;
}
