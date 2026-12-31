// Run separately from the fast suite with node packages/test-harness/test/run-demo.ts.
import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import oracle from "../../../examples/supabase-oracle.json" with { type: "json" };

const verdicts = {
  enriched: "Both checks flag four. They disagree on F and G.",
  "verified-f": "F keeps direct access. Three accounts still lose it.",
  "export-only": "The export leaves all seven accounts unresolved.",
};
type Mode = keyof typeof verdicts;

function access(
  account: string,
  { bucket, direct }: typeof oracle.enriched.accounts.A.current,
) {
  switch (bucket) {
    case "T":
      return "Direct via RS256";
    case "O":
      return account === "G" ? "Other direct method" : "Direct";
    case "N":
      return "No eligible method";
    case "R":
      return "Recovery only";
    case "U":
      return direct === "no" ? "No direct sign-in" : "Unknown";
    default:
      assert.fail(bucket);
  }
}

// Read the paint and text the visitor sees, including F's CSS-only change.
async function checkCase(page: Page, mode: Mode) {
  const expected = oracle[mode];
  const accounts = Object.keys(expected.accounts);
  assert.equal(expected.loss.certain, expected.confirmedDirectLoss.length);
  assert.equal(
    expected.loss.possible,
    expected.possibleAdditionalDirectLoss.length,
  );
  const partial = mode === "export-only";
  assert.equal(await page.locator("input:checked").getAttribute("value"), mode);
  assert.equal(await page.locator("#verdict").innerText(), verdicts[mode]);
  assert.equal(
    await page.locator(".policy strong").innerText(),
    partial
      ? "Unknown"
      : `${expected.current.direct.yes} → ${expected.retireNow.direct.yes}`,
  );
  assert.equal(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
    true,
  );
  for (const [row, membership] of [
    ["top", oracle.population.sourceOnly],
    ["bottom", expected.confirmedDirectLoss],
  ] as const) {
    const count = await page.locator(`.${row} .count`).innerText();
    assert.equal(Number.parseInt(count), membership.length);
    const marks = page.locator(`.${row} .mark:visible`);
    const names = await marks.allInnerTexts();
    if (partial && row === "bottom") {
      assert.deepEqual(
        names,
        expected.possibleAdditionalDirectLoss.map(() => "?"),
      );
      assert.ok(
        (await page.locator(".work").innerText()).includes(
          `Up to ${expected.loss.possible} direct losses are possible.`,
        ),
      );
    } else {
      assert.deepEqual(names, accounts);
      const filled: unknown =
        await page.evaluate(`[...document.querySelectorAll(".${row} .mark")].filter(mark => mark.checkVisibility() &&
        getComputedStyle(mark).color === 'rgb(255, 255, 255)' &&
        getComputedStyle(mark).backgroundColor !== 'rgba(0, 0, 0, 0)'
      ).map(mark => mark.innerText)`);
      assert.deepEqual(filled, membership);
    }
  }
  const cells = await page.locator("tbody td:visible").allInnerTexts();
  assert.deepEqual(
    await page
      .locator("tbody th:visible")
      .allInnerTexts()
      .then((rows) => rows.map((name) => name.replace(/^Account\s+/, ""))),
    accounts,
  );
  assert.deepEqual(
    cells,
    Object.entries(expected.accounts).flatMap(
      ([name, { current, retireNow }]) => [
        access(name, current),
        access(name, retireNow),
        retireNow.recovery === "yes"
          ? "Eligible"
          : retireNow.recovery === "no"
            ? "None eligible"
            : "Unknown",
        expected.confirmedDirectLoss.some((account) => account === name)
          ? "Yes"
          : expected.possibleAdditionalDirectLoss.some(
                (account) => account === name,
              )
            ? "Unknown"
            : "No",
      ],
    ),
  );
  const tree = await page.locator("main").ariaSnapshot();
  assert.equal(
    tree.includes("All nine stored passkeys are unchanged."),
    mode === "verified-f",
  );
  assert.equal(tree.includes("G can still sign in"), !partial);
  assert.equal(
    tree.includes("The inventory check misses F"),
    mode === "enriched",
  );
  assert.equal(tree.match(/columnheader /g)?.length, 5);
  assert.equal(tree.match(/rowheader /g)?.length, accounts.length);
  assert.ok(tree.includes("Inventory flags B, C, E and G."));
  assert.ok(
    tree.includes(
      partial
        ? "Zero confirmed losses."
        : mode === "enriched"
          ? "Confirmed losses are B, C, E and F."
          : "Confirmed losses are B, C and E.",
    ),
  );
  for (const verdict of Object.values(verdicts))
    assert.equal(tree.includes(verdict), verdict === verdicts[mode]);
}

async function inventoryStyle(page: Page): Promise<unknown> {
  return page.evaluate(`[...document.querySelectorAll(".top .mark")].map(mark => {
    const style = getComputedStyle(mark);
    return [style.color, style.backgroundColor, style.border, style.fontWeight];
  })`);
}

async function positions(page: Page) {
  const targets = await page
    .locator(".choices label, .mark:visible, .reason h3")
    .all();
  return Promise.all(targets.map((target) => target.boundingBox()));
}

async function exercise(
  page: Page,
  url: string,
  width: number,
  height: number,
) {
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await checkCase(page, "enriched");
  const initial = await positions(page);
  const inventory = await inventoryStyle(page);
  const historyLength: unknown = await page.evaluate("history.length");
  for (const label of await page.locator(".choices label").all()) {
    const box = await label.boundingBox();
    assert.ok(
      box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width,
    );
  }
  if (width >= 1280 || width === 390) {
    const reasons = await page.locator(".reasons").boundingBox();
    assert.ok(reasons && reasons.y + reasons.height <= height);
  }
  const sequence: Mode[] = [
    "verified-f",
    "enriched",
    "verified-f",
    "enriched",
    "export-only",
    "verified-f",
    "export-only",
    "enriched",
    "enriched",
  ];
  for (const mode of sequence) {
    await page.locator("#" + mode).click();
    assert.equal(await page.locator("input:focus").getAttribute("value"), mode);
    assert.equal(await page.evaluate("scrollY"), 0);
    assert.equal(await page.evaluate("history.length"), historyLength);
    assert.equal(page.url(), url + "#" + mode);
    await checkCase(page, mode);
    if (mode !== "export-only") {
      assert.deepEqual(await positions(page), initial);
      assert.deepEqual(await inventoryStyle(page), inventory);
    }
  }
  assert.ok(
    (await page.locator(".intro").innerText()).includes("Filled circles"),
  );
  await page.evaluate("scrollTo(0, 120)");
  await page.locator("#verified-f").click();
  assert.equal(await page.evaluate("scrollY"), 120);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate("scrollY"), 120);
  await checkCase(page, "enriched");
}

async function keyboard(page: Page, url: string) {
  await page.goto(url);
  await checkCase(page, "enriched");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#enriched input:focus-visible").isVisible());
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await page.keyboard.press("Shift+Tab");
  for (const [key, mode] of [
    ["Space", "enriched"],
    ["ArrowRight", "verified-f"],
    ["ArrowLeft", "enriched"],
    ["ArrowLeft", "export-only"],
  ] as const) {
    await page.keyboard.press(key);
    await checkCase(page, mode);
    const proof = page.locator(".proof[open]");
    assert.ok(await proof.isVisible());
    assert.deepEqual(
      await proof.locator("li b").allInnerTexts(),
      Array<string>(4).fill(mode === "verified-f" ? "Supplied" : "Missing"),
    );
    const text = await proof.innerText();
    assert.match(text, /F-target.*19 January 2027 at 12:00 UTC/s);
    assert.equal(
      text.includes("31 January 2027 at 23:58 UTC"),
      mode === "verified-f",
    );
  }
}

using stage = mkdtempDisposableSync(join(tmpdir(), "latchmap-demo-"));
const file = join(stage.path, "index.html");
copyFileSync(new URL("../../../demo/index.html", import.meta.url), file);
const local = pathToFileURL(file).href;
await using server = createServer((request, response) => {
  assert.equal(request.url, "/latchmap/");
  response
    .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    .end(readFileSync(file));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const hosted = `http://127.0.0.1:${address.port}/latchmap/`;
const browser = await chromium.launch();
try {
  for (const [url, javaScriptEnabled] of [
    [local, true],
    [local, false],
    [hosted, true],
  ] as const) {
    const page = await browser.newPage({
      javaScriptEnabled,
      offline: url === local,
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    const requests: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (request) => errors.push(request.url()));
    page.on("request", (request) => requests.push(request.url()));
    await page.route("**/*", (route) =>
      route.request().url() === url && route.request().isNavigationRequest()
        ? route.continue()
        : route.abort(),
    );
    if (url === local && javaScriptEnabled) {
      for (const [w, h] of [
        [1280, 720],
        [1366, 768],
        [320, 568],
        [390, 844],
        [768, 1024],
        [640, 360],
      ] as const)
        await exercise(page, url, w, h);

      // Text-only enlargement can overflow even when viewport zoom works.
      await page.addStyleTag({ content: ":root { font-size: 200% }" });
      for (const width of [390, 860]) {
        await page.setViewportSize({ width, height: 844 });
        await checkCase(page, "enriched");
      }
      await page.reload();
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await keyboard(page, url);
    if (javaScriptEnabled) {
      for (const mode of ["enriched", "verified-f", "export-only"] as const) {
        await page.goto(url + "#" + mode);
        await checkCase(page, mode);
        await page.reload();
        await checkCase(page, mode);
      }
      await page.goBack();
      await checkCase(page, "verified-f");
      await page.goForward();
      await checkCase(page, "export-only");
      await page.goto(url + "#evidence-heading");
      await checkCase(page, "enriched");
      await page.emulateMedia({ forcedColors: "active" });
      await page.keyboard.press("Tab");
      await page.locator("#verified-f input").check();
      assert.ok(
        await page
          .getByRole("radio", { name: "With proof for F", checked: true })
          .isVisible(),
      );
    } else {
      // Without script a fragment can identify a label but cannot check a radio.
      for (const mode of ["verified-f", "export-only", "enriched"] as const) {
        await page.goto(url + "#" + mode);
        await page.reload();
        await checkCase(page, "enriched");
        const label = page.locator("#" + mode);
        const hint = page.locator(".bookmark span:visible");
        if (mode !== "enriched")
          assert.ok((await hint.innerText()).includes(await label.innerText()));
        await label.click();
        assert.equal(await hint.count(), 0);
        await checkCase(page, mode);
      }
    }
    await page.locator("footer summary").click();
    assert.equal(await page.getByRole("link").count(), 5);
    await page.close();
    assert.deepEqual(errors, []);
    assert.ok(requests.length > 0);
    assert.deepEqual([...new Set(requests)], [url]);
    console.log(
      `${browser.version()} ${url === local ? "offline" : "loopback"} scripts=${javaScriptEnabled}: ${requests.length} document requests only`,
    );
  }
} finally {
  await browser.close();
}
