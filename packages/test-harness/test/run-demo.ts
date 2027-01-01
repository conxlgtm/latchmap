// Run with node packages/test-harness/test/run-demo.ts after pnpm build.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  doctorResultSchema,
  parseStrictJson,
} from "@latchmap/adapters/contracts";
import { chromium, type Page } from "playwright";
import cli from "../../cli/package.json" with { type: "json" };
import oracle from "../../../examples/supabase-oracle.json" with { type: "json" };

// Doctor's two source examples are independent of River's synthetic event.
const before = {
  "server-passkey": "present",
  "auth-hook": "not-seen",
  "credential-use": "not-checked",
  "uv-use": "not-checked",
  "credential-binding": "present",
  "algorithm-field": "not-seen",
  "event-link": "not-seen",
  "event-uv": "not-seen",
  "event-scope": "not-seen",
  "weak-markers": "present",
} as const;
const stateLabels = {
  present: "Found",
  "not-seen": "Not seen",
  "not-checked": "Not checked",
};

const launch = `npx --yes --ignore-scripts @latchmap/cli@${cli.version} doctor`;
const commands = [
  `${launch} --format terminal`,
  `${launch} --example after --format terminal`,
];

async function checkDoctorTable(page: Page) {
  const rows = page.locator(".disclosure tbody tr");
  assert.equal(await rows.count(), Object.keys(before).length);
  for (const example of ["before", "after"]) {
    const main = fileURLToPath(
      new URL("../../cli/dist/main.js", import.meta.url),
    );
    const bytes = execFileSync(process.execPath, [
      main,
      "doctor",
      "--example",
      example,
      "--format",
      "json",
    ]);
    const report = doctorResultSchema.parse(parseStrictJson(bytes));
    assert.equal(report.example, example);
    assert.equal(report.runtime, "unverified");
    const terminal = execFileSync(
      process.execPath,
      [
        main,
        "doctor",
        "--example",
        example,
        "--format",
        "terminal",
        "--no-color",
      ],
      { encoding: "utf8" },
    ).replace(/\s+/g, " ");
    const sample = await page
      .locator(`samp[data-example="${example}"]`)
      .innerText();
    assert.match(
      sample,
      example === "before" ? /Either P or Q/ : /discards both/,
    );
    assert.ok(terminal.includes(sample.replace(/\s+/g, " ")), sample);
    for (const [index, { id, state }] of report.checks.entries()) {
      const expected = example === "before" ? before[id] : "present";
      assert.equal(state, expected, id);
      const row = rows.nth(index);
      assert.equal(await row.getAttribute("data-check"), id);
      const cell = row.locator("td").nth(example === "before" ? 0 : 1);
      assert.equal(await cell.innerText(), stateLabels[expected], id);
    }
  }
}

async function evidence(
  page: Page,
  url: string,
  width: number,
  height: number,
  fontOverride?: string,
) {
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await page.reload();
  if (fontOverride) await page.addStyleTag({ content: fontOverride });
  assert.ok(await page.locator("#current").isChecked());
  assert.ok(await page.locator("#migration").isHidden());
  assert.match(
    await page.locator("main").ariaSnapshot(),
    /Which passkey was used/,
  );
  assert.deepEqual(await page.locator(".credential b").allInnerTexts(), [
    "Passkey P",
    "Passkey Q",
  ]);
  const buttons = page.locator(
    ".stages label, .guess label:visible, .continue summary",
  );
  const initial = await Promise.all(
    (await buttons.all()).map((button) => button.boundingBox()),
  );
  for (const box of initial) {
    assert.ok(
      box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width,
    );
    if (width === 1280 || width === 390)
      assert.ok(
        box.y + box.height <= height,
        `Doctor control ends at ${box.y + box.height}px in a ${width}×${height} viewport`,
      );
  }
  for (const [name, passkey, uv] of [
    ["Current schema", "No field", "No field"],
    ["With a credential field", "No value", "No value"],
    ["With a verified test event", "Q", "Yes"],
  ] as const) {
    await page.getByRole("radio", { name, exact: true }).check();
    assert.equal(
      await page.locator(".guess input:visible:checked").count(),
      0,
      name,
    );
    assert.equal(
      await page.locator(".answer .answered:visible").count(),
      0,
      name,
    );
    assert.deepEqual(await page.locator(".receipt dd").allInnerTexts(), [
      "River",
      "Success",
      passkey,
      uv,
    ]);
    const observed = passkey === "Q";
    const time = await page.locator(".stamp small:visible").innerText();
    assert.ok(time.startsWith(observed ? "Today" : "Yesterday"));
    assert.equal(
      await page.evaluate(
        "getComputedStyle(document.querySelector('.p-link')).opacity",
      ),
      observed ? "0" : "1",
    );
    for (const guess of ["P", "Q", "Can’t tell"]) {
      await page.getByRole("radio", { name: guess, exact: true }).check();
      const answer = await page
        .locator(".decision")
        .getByRole("status")
        .innerText();
      assert.equal(
        answer.startsWith("Correct."),
        guess === (observed ? "Q" : "Can’t tell"),
      );
      if (observed) {
        assert.match(answer, /yesterday/i);
        assert.match(
          answer,
          /This is a separate test event\. Doctor checks source patterns\. Runtime writes remain unverified\./,
        );
      } else if (passkey === "No value") {
        assert.match(answer, /yesterday/i);
        assert.match(answer, /saves neither/);
      }
      assert.equal(
        await page.evaluate(
          "document.documentElement.scrollWidth <= innerWidth",
        ),
        true,
      );
      if (width === 1280 || width === 390) {
        assert.equal(await page.evaluate("scrollY"), 0);
        assert.deepEqual(
          await Promise.all(
            (await buttons.all()).map((button) => button.boundingBox()),
          ),
          initial,
          `Doctor controls moved at ${width}×${height} for ${name}, answer ${guess}`,
        );
      }
    }
  }
  await page.locator(".continue summary").click();
  const localGuide = await page.locator(".local").innerText();
  assert.deepEqual(
    await page.locator(".local code").allTextContents(),
    commands,
  );
  assert.match(localGuide, /npm may download and cache/);
  assert.doesNotMatch(localGuide, /pnpm|--source/);
  assert.match(localGuide, /select .*command/i);
  assert.equal(
    await page
      .locator(".local a[href$='#use-my-own-files']")
      .getAttribute("href"),
    `https://github.com/conxlgtm/latchmap/blob/v${cli.version}/docs/doctor.md#use-my-own-files`,
  );
  if (
    url.startsWith("file:") ||
    !(await page.evaluate("navigator.clipboard?.writeText !== undefined"))
  ) {
    assert.equal(await page.locator(".local button:visible").count(), 0);
  }
  assert.match(localGuide, /never opens your files/);
  await page.locator(".disclosure summary").click();
  if (width === 1280) await checkDoctorTable(page);
  assert.equal(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
    true,
  );
  await page.locator(".continue > a").click();
  await checkCase(page, "enriched");
  await page.locator(".check-link").click();
  assert.ok(await page.locator("#check").isVisible());
  assert.equal(await page.evaluate("scrollY"), 0);
}

async function evidenceKeyboard(
  page: Page,
  url: string,
  javaScriptEnabled: boolean,
) {
  await page.goto(url);
  await page.reload();
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".check-link:focus-visible").isVisible());
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#current:focus-visible").isVisible());
  await page.keyboard.press("Tab");
  const status = page.locator(".decision").getByRole("status");
  for (const [key, expected] of [
    ["Space", "There isn’t enough evidence."],
    ["ArrowRight", "There isn’t enough evidence."],
    ["ArrowRight", "Correct. Either passkey fits."],
  ] as const) {
    await page.keyboard.press(key);
    assert.ok((await status.innerText()).startsWith(expected));
  }
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowRight");
  assert.ok(await page.locator("#field:checked:focus-visible").isVisible());
  assert.match(
    await status.innerText(),
    /^The schema has changed.*new fields/s,
  );
  assert.equal(await page.locator(".guess input:visible:checked").count(), 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  assert.match(await status.innerText(), /^There isn’t enough evidence/);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowRight");
  assert.ok(await page.locator("#event:checked:focus-visible").isVisible());
  assert.match(await status.innerText(), /^Review today’s test sign-in/);
  assert.equal(await page.locator(".guess input:visible:checked").count(), 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowRight");
  assert.match(await status.innerText(), /Correct. This test used Q/);
  if (javaScriptEnabled) {
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowLeft");
    assert.ok(await page.locator("#field:checked:focus-visible").isVisible());
    assert.equal(await page.locator(".guess input:checked").count(), 0);
    assert.match(await status.innerText(), /^The schema has changed/);
    await page.keyboard.press("Tab");
  }
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await checkCase(page, "enriched");
}

async function checkCopy(page: Page, url: string) {
  // Keep the real clipboard untouched. Resolve writes out of order to check
  // that an older result cannot replace the most recent feedback.
  await page.addInitScript(`
    globalThis.writes = [];
    Object.defineProperty(navigator, "clipboard", { value: location.hash === "#manual" ? undefined : {
      writeText: (text) => new Promise((resolve, reject) => {
        writes.push({ text, resolve, reject });
      }),
    }});
  `);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(url);
    await page.reload();
    await page.locator(".continue summary").press("Enter");
    const first = page.getByRole("button", { name: "Copy first command" });
    const second = page.getByRole("button", { name: "Copy updated command" });
    const statuses = page.locator(".local").getByRole("status");
    for (const button of [first, second]) {
      const box = await button.boundingBox();
      assert.ok(
        box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width,
      );
    }
    await first.press("Space");
    assert.deepEqual(await statuses.allInnerTexts(), ["", ""]);
    await page.evaluate("writes[0].resolve()");
    assert.deepEqual(await statuses.allInnerTexts(), ["Copied.", ""]);
    await first.click();
    await second.click();
    await second.click();
    await page.evaluate("writes[3].reject()");
    await page.evaluate("writes[1].resolve(); writes[2].resolve()");
    assert.deepEqual(await page.evaluate("writes.map(w => w.text)"), [
      commands[0],
      commands[0],
      commands[1],
      commands[1],
    ]);
    assert.deepEqual(await statuses.allInnerTexts(), [
      "",
      "Copy blocked. Select the text.",
    ]);
    assert.equal(
      await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
      true,
    );
    await second.click();
    await page.evaluate("writes[4].resolve()");
    assert.deepEqual(await statuses.allInnerTexts(), ["", "Copied."]);
    assert.equal(await page.locator(".answer:visible").count(), 1);
  }
  await page.goto(url + "#manual");
  await page.reload();
  await page.locator(".continue summary").click();
  assert.equal(await page.locator(".local button:visible").count(), 0);
  for (const [index, command] of commands.entries()) {
    await page.locator(".local code").nth(index).dblclick();
    assert.equal(await page.evaluate("getSelection().toString()"), command);
  }
}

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
  assert.equal(
    await page.locator("input[name=evidence]:checked").getAttribute("value"),
    mode,
  );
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
  await page.goto(url + "#enriched");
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
    assert.ok(reasons, "Missing migration explanations");
    assert.ok(
      reasons.y + reasons.height <= height,
      `Migration explanations end at ${reasons.y + reasons.height}px in a ${width}×${height} viewport`,
    );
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
    (await page.locator("#migration .intro").innerText()).includes(
      "Filled circles",
    ),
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
  await page.reload();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".migration-link:focus-visible").isVisible());
  await page.keyboard.press("Enter");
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
const browser = await chromium.launch({ channel: "chromium" });
try {
  for (const [url, javaScriptEnabled] of [
    [local, true],
    [local, false],
    [hosted, true],
    [hosted, false],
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
      ] as const) {
        await evidence(page, url, w, h);
        await exercise(page, url, w, h);
      }

      // Wider Linux fonts can wrap both the test event and G’s explanation.
      // Both examples share the same document until the next reload.
      await evidence(
        page,
        url,
        390,
        844,
        ':root { font-family: "DejaVu Sans", sans-serif; --serif: "DejaVu Serif", serif; }',
      );
      await exercise(page, url, 390, 844);
      await page.reload();

      // Text-only enlargement can overflow even when viewport zoom works.
      await page.addStyleTag({ content: ":root { font-size: 200% }" });
      for (const width of [390, 860]) {
        await page.setViewportSize({ width, height: 844 });
        await checkCase(page, "enriched");
        await page.goto(url + "#check");
        assert.equal(
          await page.evaluate(
            "document.documentElement.scrollWidth <= innerWidth",
          ),
          true,
        );
        await page.goto(url + "#enriched");
      }
      await page.reload();
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    if (!javaScriptEnabled || url === hosted)
      await evidence(page, url, 1280, 720);
    await page.goto(url + "#unknown");
    await page.reload();
    assert.ok(await page.locator("#check").isVisible());
    assert.ok(await page.locator("#migration").isHidden());
    if (!javaScriptEnabled)
      assert.equal(
        await page.locator(".local button:not([hidden])").count(),
        0,
      );
    await evidenceKeyboard(page, url, javaScriptEnabled);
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
      for (const target of ["evidence-heading", "verdict", "ledger"]) {
        await page.goto(url + "#" + target);
        await checkCase(page, "enriched");
      }
      await page.goto(url + "#check");
      await page.emulateMedia({ forcedColors: "active" });
      await page.locator("#event").check();
      await page.getByRole("radio", { name: "Q", exact: true }).check();
      assert.match(
        await page.locator(".decision").getByRole("status").innerText(),
        /Correct. This test used Q/,
      );
      await page.goto(url + "#enriched");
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
    assert.equal(await page.locator("footer").getByRole("link").count(), 5);
    if (url === hosted && javaScriptEnabled) await checkCopy(page, url);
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
