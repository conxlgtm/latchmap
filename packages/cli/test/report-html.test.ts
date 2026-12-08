import {
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeDocument,
  resultPayloadDigest,
} from "@latchmap/adapters/contracts";
import { expect, test } from "vitest";
import { runCommand } from "../src/command.ts";

const run = (...args: string[]) =>
  runCommand(args, new AbortController().signal);
const policy = "examples/cutoff.json";

function save(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
}

async function bundle(path: string, ...args: string[]) {
  const result = await run(...args, "--bundle");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const doc = decodeDocument(Buffer.from(result.stdout));
  if (doc.kind !== "result") throw new Error("Expected a saved result");
  save(path, doc);
  return doc;
}

async function html(path: string, ...args: string[]) {
  const output = await run(
    "report",
    "--input",
    path,
    "--format",
    "html",
    ...args,
  );
  expect(output).toMatchObject({ exitCode: 0, stderr: "" });
  return output.stdout;
}

test("the private letter renders saved counts without reopening evidence and never replaces an output", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const localPolicy = join(temp.path, "operator-file.json");
  writeFileSync(localPolicy, readFileSync(policy), { mode: 0o600 });
  const file = join(temp.path, "saved.json");
  await bundle(file, "assess", "--example", "twelve", "--policy", localPolicy);
  unlinkSync(localPolicy);
  const out = join(temp.path, "letter.html");
  expect(await html(file, "--out", out)).toBe("");
  const letter = readFileSync(out, "utf8");
  expect(statSync(out).mode & 0o777).toBe(0o600);
  expect(letter).toContain("Confidential · Local report");
  expect(letter).toContain("<h1>4 accounts would lose direct sign-in</h1>");
  expect(letter).toMatch(/Up to 1 more account .* may lose direct sign-in/u);
  expect(letter).toContain(
    '<th scope="row">Can sign in directly</th><td class="number">10</td><td class="number">6</td>',
  );
  expect(letter).toContain("&lt;policy&gt;");
  expect(letter).not.toContain("operator-file.json");
  expect(letter).not.toMatch(/<(?:script|iframe|link|img|form)\b/u);
  const duplicate = await run(
    "report",
    "--input",
    file,
    "--format",
    "html",
    "--out",
    out,
  );
  expect(duplicate).toMatchObject({ exitCode: 2, stdout: "" });
  expect(readFileSync(out, "utf8")).toBe(letter);
});

test("the print summary preserves cutoff facts without the technical appendix", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const file = join(temp.path, "supabase.json");
  const saved = await bundle(
    file,
    "assess",
    "--example",
    "supabase",
    "--policy",
    policy,
  );
  const short = await html(file, "--summary");
  const full = await html(file);
  expect(short).toContain("<h1>4 accounts would lose direct sign-in</h1>");
  expect(short).toMatch(
    /<strong>6 of 7<\/strong>[\s\S]*<strong>2 of 7<\/strong>/u,
  );
  expect(short).toMatch(/<strong>1 account<\/strong><span>No eligible method/u);
  expect(short).toMatch(
    /<strong>1 account<\/strong><span>Recovery eligibility is unknown/u,
  );
  expect(short).toMatch(/<strong>2 accounts<\/strong><span>Only recovery/u);
  expect(short).toContain("Synthetic sample");
  expect(short).not.toMatch(/id="evidence"|id="reproduce"|<(?:pre|script)\b/u);
  expect(short).not.toContain(saved.payloadDigest);
  expect(full).toContain(saved.payloadDigest);
  const share = await html(file, "--share");
  expect(share).not.toMatch(/<table|<svg|6 of 7|2027-|demo/u);
  for (const flags of [
    ["--format", "terminal", "--summary"],
    ["--format", "html", "--summary", "--share"],
    ["--format", "html", "--summary", "--detail"],
  ]) {
    const invalid = await run("report", "--input", file, ...flags);
    expect(invalid).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(invalid.stderr)).toMatchObject({ path: "/summary" });
  }
});

test("audit text that resembles markup is displayed as inert text", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const file = join(temp.path, "audit.json");
  const result = await bundle(
    file,
    "audit",
    "--environment",
    "examples/audit-environment.json",
  );
  const { report } = result.payload;
  if (report.basis !== "declared-evidence")
    throw new Error("Expected an audit");
  const marker = `<latchmap-proof> "not a command" & 'data' </latchmap-proof>`;
  const payload = {
    ...result.payload,
    report: {
      ...report,
      outcomes: report.outcomes.map((outcome, i) =>
        i === 0 ? { ...outcome, limitation: marker } : outcome,
      ),
    },
  };
  save(file, {
    ...result,
    payload,
    payloadDigest: resultPayloadDigest(result.disposition, payload),
  });
  const letter = await html(file);
  expect(letter).toContain(
    "&lt;latchmap-proof&gt; &quot;not a command&quot; &amp; &#39;data&#39; &lt;/latchmap-proof&gt;",
  );
  expect(letter).not.toContain("<latchmap-proof>");
  expect(letter).toMatch(
    /default-src 'none'; style-src 'sha256-[A-Za-z0-9+/=]+'/u,
  );
  expect(letter).not.toMatch(/(?:src|href)="(?:http|\/\/)/u);
});

test("provider totals render credential counts but no account outcome table", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const source = join(temp.path, "totals.json");
  writeFileSync(source, readFileSync("examples/provider-totals.json"), {
    mode: 0o600,
  });
  const file = join(temp.path, "saved.json");
  await bundle(file, "assess", "--provider-totals", source, "--policy", policy);
  const letter = await html(file);
  expect(letter).toContain("<h1>Account impact is not available.</h1>");
  expect(letter).toContain("<dt>Recorded credential rows</dt><dd>18</dd>");
  expect(letter).toContain("<dt>Included accounts</dt><dd>Unknown</dd>");
  expect(letter).not.toContain("Sign-in outcomes for the same snapshot");
  const short = await run(
    "report",
    "--input",
    file,
    "--format",
    "html",
    "--summary",
  );
  expect(short).toMatchObject({ exitCode: 2, stdout: "" });
  expect(JSON.parse(short.stderr)).toMatchObject({ path: "/input" });
});

test("a forecast labels exact observations on both sides of the boundary", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const file = join(temp.path, "deadline.json");
  await bundle(file, "simulate", "--example", "deadline");
  const letter = await html(file);
  expect(letter).toMatch(
    /Modeled direct sign-in falls from 8 to 6 of 8 included accounts at the planned cutoff \(3 January 2027/u,
  );
  expect(letter).toContain(
    "<caption>Modeled access counts by observation</caption>",
  );
  const atBoundary =
    /<th scope="row">2027-01-03 00:00:00 UTC<\/th><td>(Just before|Immediately after) policy change<\/td><td>Planned cutoff<\/td><td class="number">8<\/td><td class="number">(\d+)<\/td>/gu;
  expect(
    Array.from(letter.matchAll(atBoundary), ([, phase, accounts]) => [
      phase,
      accounts,
    ]),
  ).toEqual([
    ["Just before", "8"],
    ["Immediately after", "6"],
  ]);
});

test("earlier unknown access does not become a confirmed loss in HTML", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const file = join(temp.path, "unproved-inventory.json");
  const saved = join(temp.path, "unproved.json");
  const inventory = decodeDocument(
    readFileSync("examples/provider-inventory.json"),
  );
  if (inventory.kind !== "inventory") throw new Error("Expected an inventory");
  const evidence = inventory.evidence.filter(({ claim }) => claim !== "assert");
  const kept = new Set(evidence.map(({ id }) => id));
  save(file, {
    ...inventory,
    evidence,
    credentials: inventory.credentials.map((credential) => ({
      ...credential,
      lastAssertion: null,
      usable: "unknown",
      evidence: credential.evidence.filter((id) => kept.has(id)),
    })),
  });
  const result = await bundle(
    saved,
    "assess",
    "--inventory",
    file,
    "--policy",
    policy,
  );
  expect(result.payload.report).toMatchObject({
    transitions: { U: { N: 1 } },
    loss: { certain: 0, possible: 1 },
  });
  const letter = await html(saved);
  expect(letter).toContain("<h1>No confirmed direct sign-in losses</h1>");
  expect(letter).toMatch(/Up to 1 more account .* may lose direct sign-in/u);
  expect(letter).not.toContain('<ul class="actions"');
  expect(letter).toContain(
    "<dt>Previously had an eligible method</dt><dd>0</dd>",
  );
  expect(letter).toContain("<dt>Earlier outcome unresolved</dt><dd>1</dd>");
});

test("a withheld share copy cannot expose a neighboring count or a private field", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "latchmap-html-"));
  const inventory = decodeDocument(
    readFileSync("examples/inventory-small.json"),
  );
  if (inventory.kind !== "inventory") throw new Error("Expected an inventory");
  const model = inventory.accounts[0];
  if (!model) throw new Error("Expected a synthetic account");
  const input = join(temp.path, "private-roster.json");
  const result = join(temp.path, "saved.json");
  const roster = (count: number, partial: boolean) => {
    const accounts = Array.from({ length: count }, (_, i) => ({
      ...model,
      account: `private-account-${i}`,
      coverage:
        partial && i === 0
          ? {
              credentials: "complete",
              alternatives: "unknown",
              recovery: "complete",
            }
          : "inherit",
    }));
    save(input, {
      ...inventory,
      snapshot: { ...inventory.snapshot, accountUniverse: count },
      accounts,
    });
  };
  roster(12, true);
  const mixed = await bundle(
    result,
    "assess",
    "--inventory",
    input,
    "--policy",
    policy,
  );
  expect(mixed.payload.report).toMatchObject({
    retireNow: { buckets: { N: 11, U: 1 } },
  });
  const withheld = await html(result, "--share");
  expect(withheld).toContain("Account breakdown withheld");
  expect(withheld).not.toMatch(
    /<table|<svg|<pre|<time|2027-|demo|private-account-/u,
  );
  expect(withheld).not.toContain(mixed.payloadDigest);
  roster(10, false);
  await bundle(result, "assess", "--inventory", input, "--policy", policy);
  const allowed = await html(result, "--share");
  expect(allowed).toContain(
    '<th scope="row">No eligible method in these records</th><td class="number">10</td>',
  );
  expect(allowed).not.toMatch(/<svg|<pre|<time|2027-|demo|private-account-/u);
  expect(await html(result, "--share", "--min-cell", "11")).not.toContain(
    "<table",
  );
  for (const flags of [
    ["--share", "--min-cell", "9"],
    ["--min-cell", "10"],
  ]) {
    const out = join(temp.path, "invalid.html");
    const invalid = await run(
      "report",
      "--input",
      result,
      "--format",
      "html",
      "--out",
      out,
      ...flags,
    );
    expect(invalid).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(invalid.stderr)).toMatchObject({ path: "/min-cell" });
  }
});
