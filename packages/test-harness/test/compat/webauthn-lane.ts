import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import type * as BrowserAPI from "@simplewebauthn/browser";
import { COSEALG } from "@simplewebauthn/server/helpers";
import { chromium } from "playwright";
import { exercise, runLane, type Client } from "./webauthn-ceremony.ts";

declare const SimpleWebAuthnBrowser: typeof BrowserAPI;

async function native(origin: string) {
  const executablePath = process.env.LATCHMAP_CHROMIUM;
  assert(executablePath);
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--proxy-server=http://127.0.0.1:9",
      "--proxy-bypass-list=<-loopback>",
    ],
  });
  try {
    const chromiumVersion = browser.version();
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: "block",
    });
    const manifest = findPackageJSON(
      "@simplewebauthn/browser",
      import.meta.url,
    );
    assert(manifest);
    // The two fixture responses never open a network connection.
    await context.route("**/*", (route) => {
      switch (route.request().url()) {
        case `${origin}/`:
          return route.fulfill({
            contentType: "text/html",
            headers: {
              "Content-Security-Policy":
                "default-src 'none'; script-src 'self'",
            },
            body: '<!doctype html><title>Local fixture</title><script src="/browser.js"></script>',
          });
        case `${origin}/browser.js`:
          return route.fulfill({
            contentType: "application/javascript",
            path: join(dirname(manifest), "dist/bundle/index.umd.min.js"),
          });
        default:
          return route.abort();
      }
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send("WebAuthn.enable");
    await session.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await page.goto(origin);
    const client: Client = {
      create: (options) =>
        page.evaluate(
          (optionsJSON) =>
            SimpleWebAuthnBrowser.startRegistration({ optionsJSON }),
          options,
        ),
      get: (options) =>
        page.evaluate(
          (optionsJSON) =>
            SimpleWebAuthnBrowser.startAuthentication({ optionsJSON }),
          options,
        ),
    };
    return {
      chromiumVersion,
      ...(await exercise(client, origin, COSEALG.ES256)),
    };
  } finally {
    await browser.close();
  }
}

await runLane(native);
