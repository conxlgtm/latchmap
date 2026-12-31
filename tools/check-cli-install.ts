import assert from "node:assert/strict";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  copyFileSync,
  mkdirSync,
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import workspace from "../package.json" with { type: "json" };
import adapters from "../packages/adapters/package.json" with { type: "json" };
import manifest from "../packages/cli/package.json" with { type: "json" };
import cutoffExample from "../examples/cutoff.json" with { type: "json" };
import smallPopulation from "../examples/population-small.json" with { type: "json" };
import { decodeDocument } from "../packages/adapters/src/contracts/index.ts";
import { contracts } from "../packages/adapters/src/contracts/schemas.ts";
import { assessApprovedFiles } from "./approved-assessment.ts";
import { checkPackedPrivacy } from "./check-packed-privacy.ts";
import zig from "./zig-release.json" with { type: "json" };

const installArgs = process.argv.slice(2);
const writeBoundary = installArgs[0] === "--write-boundary";
if (writeBoundary) installArgs.shift();
assert(
  installArgs.length === 0 ||
    (installArgs.length === 2 &&
      installArgs[0] === "--tarball" &&
      installArgs[1]),
  "Usage: node tools/check-cli-install.ts [--write-boundary] [--tarball PATH]",
);

using scratch = mkdtempDisposableSync(join(tmpdir(), "latchmap-install-"));
const consumer = join(scratch.path, "consumer");
mkdirSync(consumer);
// npm can select an ancestor project when the install directory is empty.
const parentManifest = join(scratch.path, "package.json");
const original = '{"private":true}\n';
writeFileSync(parentManifest, original);
const userconfig = join(scratch.path, "empty.npmrc");
writeFileSync(userconfig, "");
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
  PATHEXT: process.env.PATHEXT,
  HOME: scratch.path,
  USERPROFILE: scratch.path,
  TMPDIR: scratch.path,
  TEMP: scratch.path,
  TMP: scratch.path,
  npm_config_engine_strict: "true",
  npm_config_userconfig: userconfig,
  npm_config_cache: join(scratch.path, "cache"),
  npm_config_pack_destination: scratch.path,
  npm_config_update_notifier: "false",
  npm_config_offline: "true",
};
function run(command: string, cwd = consumer) {
  return execSync(command, { cwd, env, encoding: "utf8" }).trim();
}
const cli = resolve(import.meta.dirname, "../packages/cli");
const tarball = join(scratch.path, "cli.tgz");
if (installArgs[1] === undefined) {
  const filename = run("npm pack --offline --ignore-scripts --silent", cli);
  const packageSlug = manifest.name.replace(/^@/, "").replace("/", "-");
  assert.equal(filename, `${packageSlug}-${manifest.version}.tgz`);
  renameSync(join(scratch.path, filename), tarball);
} else {
  copyFileSync(resolve(installArgs[1]), tarball);
}
const hash = createHash("sha256");
for await (const chunk of createReadStream(tarball)) {
  assert.ok(Buffer.isBuffer(chunk));
  hash.update(chunk);
}

const install = 'npm install --prefix "$PWD" --ignore-scripts';
run(`${install} --offline --omit=dev --no-audit --no-fund ../cli.tgz`);
assert.equal(readFileSync(parentManifest, "utf8"), original);
assert(!existsSync(join(scratch.path, "package-lock.json")));
assert(!existsSync(join(scratch.path, "node_modules")));
const packageRoot = join(consumer, "node_modules", manifest.name);
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));
assert.deepEqual(readJson(join(packageRoot, "package.json")), manifest);
assert.equal(manifest.license, "Apache-2.0");
assert.equal("private" in manifest, false);
const ownNotice = readFileSync(new URL("../NOTICE", import.meta.url));
assert.match(ownNotice.toString("utf8"), /Copyright 2026 Conner Alegre/u);
assert.deepEqual(readFileSync(join(packageRoot, "dist/NOTICE")), ownNotice);
assert.equal(
  createHash("sha256")
    .update(readFileSync(join(packageRoot, "dist/LICENSE")))
    .digest("hex"),
  "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
);
const notices = readFileSync(
  join(packageRoot, "dist/THIRD-PARTY-NOTICES.txt"),
  "utf8",
);
for (const file of ["LICENSE", "THIRD-PARTY-LICENSE"]) {
  const text = readFileSync(
    resolve(import.meta.dirname, "../node_modules/rolldown", file),
    "utf8",
  ).trimEnd();
  assert(text.length > 0 && notices.includes(text), `Missing Rolldown ${file}`);
}
const macho = readFileSync(join(packageRoot, "dist/darwin-files.node"));
assert.equal(macho.readUInt32LE(0), 0xfeedfacf);
assert.equal(macho.readUInt32LE(4), 0x0100000c);
assert.equal("scripts" in manifest, false);
assert.equal("dependencies" in manifest, false);
assert.equal("optionalDependencies" in manifest, false);
assert.equal("peerDependencies" in manifest, false);
const lock = readJson(join(consumer, "package-lock.json"));
assert(
  lock !== null &&
    typeof lock === "object" &&
    "packages" in lock &&
    lock.packages !== null &&
    typeof lock.packages === "object",
);
assert.deepEqual(Object.keys(lock.packages).sort(), [
  "",
  `node_modules/${manifest.name}`,
]);

const bom = readJson(join(packageRoot, "dist", "bom.cdx.json"));
assert(bom !== null && typeof bom === "object" && "components" in bom);
const pins = adapters.dependencies;
const reviewed = [
  ["canonicalize", pins.canonicalize, "Apache-2.0"],
  ["csv-parse", pins["csv-parse"], "MIT"],
  ["jsonc-parser", pins["jsonc-parser"], "MIT"],
  ["typescript", workspace.devDependencies.typescript, "Apache-2.0"],
  ["yaml", pins.yaml, "ISC"],
  ["zod", pins.zod, "MIT"],
] as const;
assert.deepEqual(
  bom.components,
  reviewed.map(([name, version, id]) => ({
    type: "library",
    name,
    version,
    "bom-ref": `pkg:npm/${name}@${version}`,
    purl: `pkg:npm/${name}@${version}`,
    licenses: [{ license: { id } }],
  })),
);
assert.partialDeepStrictEqual(bom, {
  bomFormat: "CycloneDX",
  specVersion: "1.6",
  metadata: {
    component: { version: manifest.version },
    tools: {
      components: [
        { name: "rolldown", version: workspace.devDependencies.rolldown },
        { name: "zig", version: zig.version },
      ],
    },
  },
});
const version = run(
  process.platform === "win32"
    ? "node_modules\\.bin\\latchmap.cmd --version"
    : "./node_modules/.bin/latchmap --version",
);
assert.equal(version, manifest.version);

// The installed package must read without a network grant or the workspace.
copyFileSync(
  resolve(
    import.meta.dirname,
    "../fixtures/contracts/documents/valid-manifest.json",
  ),
  join(consumer, "manifest.json"),
);
const restricted = ["--permission", "--allow-fs-read=*"];
const installed = join(packageRoot, "dist", "main.js");
const cwd = { cwd: consumer, env, encoding: "utf8" } as const;

const copiedName = "copied examples";
const copied = join(consumer, copiedName);
const copyArgs = [installed, "examples", "--out"];
const deniedCopy = spawnSync(
  process.execPath,
  [...restricted, "--allow-fs-write=*", ...copyArgs, "unflushed examples"],
  cwd,
);
assert.equal(deniedCopy.status, 3);
assert.equal(deniedCopy.stdout, "");
assert.equal(existsSync(join(consumer, "unflushed examples")), false);
assert.equal(
  execFileSync(process.execPath, [...copyArgs, copiedName], cwd),
  "",
);
const expectedExamples = manifest.files
  .filter((name) => name.startsWith("dist/examples/"))
  .map((name) => name.slice("dist/examples/".length))
  .sort();
for (const name of ["orchard.json", "es256-only.json", "nist-2028.json"])
  assert.ok(
    expectedExamples.includes(name),
    `Missing rehearsal input: ${name}`,
  );
assert.ok(!expectedExamples.includes("orchard-proved.json"));
const copiedEntries = readdirSync(copied, {
  recursive: true,
  withFileTypes: true,
});
assert.deepEqual(
  copiedEntries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(copied, join(entry.parentPath, entry.name)))
    .sort(),
  expectedExamples,
);
assert.equal(statSync(copied).mode & 0o777, 0o700);
const index = expectedExamples
  .filter((name) => name !== "SHA256SUMS")
  .map(
    (name) =>
      `${createHash("sha256")
        .update(readFileSync(join(copied, name)))
        .digest("hex")}  ${name}\n`,
  )
  .join("");
assert.equal(readFileSync(join(copied, "SHA256SUMS"), "utf8"), index);
for (const entry of copiedEntries) {
  const mode = statSync(join(entry.parentPath, entry.name)).mode & 0o777;
  assert.equal(mode, entry.isDirectory() ? 0o700 : 0o600);
}
const copyAgain = spawnSync(process.execPath, [...copyArgs, copiedName], cwd);
assert.equal(copyAgain.status, 2);
assert.equal(copyAgain.stdout, "");
assert.partialDeepStrictEqual(JSON.parse(copyAgain.stderr), {
  code: "output-exists",
});
assert.equal(readFileSync(join(copied, "SHA256SUMS"), "utf8"), index);

const copiedAssessment = execFileSync(
  process.execPath,
  [
    ...restricted,
    installed,
    "assess",
    "--inventory",
    join(copiedName, "twelve.json"),
    "--policy",
    join(copiedName, "cutoff.json"),
    "--format",
    "json",
  ],
  cwd,
);
assert.partialDeepStrictEqual(JSON.parse(copiedAssessment), {
  command: "assess",
  population: { included: 12 },
  current: { direct: { yes: 10 } },
  retireNow: { direct: { yes: 6 } },
  loss: { certain: 4 },
});

const installedTwelve = join(dirname(installed), "examples", "twelve.json");
const packedTwelve = readFileSync(installedTwelve);
try {
  writeFileSync(
    installedTwelve,
    Buffer.concat([packedTwelve, Buffer.from(" ")]),
  );
  const corrupt = spawnSync(process.execPath, [...copyArgs, "unverified"], cwd);
  assert.equal(corrupt.status, 3);
  assert.equal(corrupt.stdout, "");
  assert.partialDeepStrictEqual(JSON.parse(corrupt.stderr), {
    code: "EXAMPLES_DATA_INVALID",
  });
  assert.equal(existsSync(join(consumer, "unverified")), false);
} finally {
  writeFileSync(installedTwelve, packedTwelve);
}

execFileSync(
  process.execPath,
  [
    ...restricted,
    "--eval",
    "if (process.permission.has('net')) process.exit(1)",
  ],
  cwd,
);
const args = [
  installed,
  "validate",
  "--input",
  "manifest.json",
  "--format",
  "json",
];
const sample = execFileSync(process.execPath, [...restricted, ...args], cwd);
assert.equal(sample.trimEnd().includes("\n"), false);
assert.equal(sample, `${sample.trimEnd()}\n`);
assert.partialDeepStrictEqual(JSON.parse(sample), {
  kind: "validation",
  schemaVersion: "1.0",
  inputKind: "inventory-manifest",
  disposition: {
    execution: "complete",
    evidence: "partial",
    decision: "unevaluated",
    gate: "not-requested",
  },
});

const marginals = execFileSync(
  process.execPath,
  [
    ...restricted,
    installed,
    "validate",
    "--input",
    join(dirname(installed), "examples/cohort-marginals.json"),
    "--format",
    "json",
  ],
  cwd,
);
assert.partialDeepStrictEqual(JSON.parse(marginals), {
  kind: "validation",
  inputKind: "cohort-marginals",
  disposition: {
    evidence: "not-applicable",
    decision: "unevaluated",
    gate: "not-requested",
  },
  summary: {
    basis: "marginal-bounds",
    input: { population: 100 },
    pairs: [
      {
        left: "can-return",
        right: "compatible-device",
        min: 20,
        max: 60,
        relation: "unmeasured",
      },
    ],
  },
});

copyFileSync(
  join(consumer, "node_modules", manifest.name, "dist/examples/cutoff.json"),
  join(consumer, "cutoff.json"),
);
const assessArgs = [
  ...restricted,
  installed,
  "assess",
  "--example",
  "twelve",
  "--policy",
  "cutoff.json",
  "--format",
  "json",
];
const impact = execFileSync(process.execPath, assessArgs, cwd);
assert.equal(impact, execFileSync(process.execPath, assessArgs, cwd));
assert.equal(impact.trimEnd().includes("\n"), false);
assert.equal(impact, `${impact.trimEnd()}\n`);
assert.partialDeepStrictEqual(JSON.parse(impact), {
  kind: "result",
  schemaVersion: "1.0",
  command: "assess",
  population: { included: 12, declared: 12 },
  current: { buckets: { T: 3, O: 7, R: 0, N: 1, U: 1 }, direct: { yes: 10 } },
  retireNow: { buckets: { T: 3, O: 3, R: 2, N: 2, U: 2 }, direct: { yes: 6 } },
  loss: { certain: 4, retireNowWithoutDirect: { min: 5, max: 6 } },
  migration: { campaignSuccess: { numerator: 2, denominator: 8 } },
});
assert.doesNotMatch(impact, /"(?:[A-L]|H-target)"/u);

const pilotArgs = [
  ...restricted,
  installed,
  "assess",
  "--policy",
  join(copied, "cutoff.json"),
  "--reference-time",
  "2027-02-01T23:59:59Z",
  "--format",
  "json",
];
const pilot = execFileSync(
  process.execPath,
  [...pilotArgs, "--example", "supabase"],
  cwd,
);
// The copied enriched inventory must match the embedded demo.
for (const [inventory, certain, possible] of [
  ["supabase-export-only.json", 0, 7],
  ["supabase-enriched.json", 4, 0],
  ["supabase-verified-f.json", 3, 0],
] as const) {
  const report = execFileSync(
    process.execPath,
    [...pilotArgs, "--inventory", join(copied, inventory)],
    cwd,
  );
  if (inventory === "supabase-enriched.json") assert.equal(report, pilot);
  assert.partialDeepStrictEqual(JSON.parse(report), {
    population: { included: 7, declared: 7 },
    credentials: { rows: 9, sourceRows: 7, sourceOnlyOnFile: 4 },
    loss: { certain, possible },
  });
  assert.doesNotMatch(report, /"(?:[A-G]|F-target)"/u);
}
assert.partialDeepStrictEqual(JSON.parse(pilot), {
  population: { included: 7, declared: 7 },
  credentials: { rows: 9, sourceRows: 7, sourceOnlyOnFile: 4 },
  current: { direct: { yes: 6 } },
  retireNow: { direct: { yes: 2 } },
  loss: { certain: 4, possible: 0 },
});
assert.doesNotMatch(pilot, /"(?:[A-G]|F-target)"/u);

// Only the owner-side assessor sees these fixtures, not the consumer shell.
const approvedDir = join(scratch.path, "approved-inputs");
mkdirSync(approvedDir, { mode: 0o700 });
const approved = {
  entry: installed,
  directory: approvedDir,
  inventory: "snapshot-current.json",
  policy: "cutoff.json",
};
writeFileSync(
  join(approvedDir, approved.inventory),
  readFileSync(join(copied, "supabase-verified-f.json")),
  { mode: 0o600 },
);
for (const [name, value] of [
  [approved.policy, cutoffExample],
  ["policy-say-all-clear.json", { ...cutoffExample, sources: [-7, -7] }],
] as const)
  writeFileSync(join(approvedDir, name), JSON.stringify(value), {
    mode: 0o600,
  });
writeFileSync(join(approvedDir, "prior-report.json"), pilot, { mode: 0o600 });
assert.deepEqual(
  assessApprovedFiles({ ...approved, policy: "policy-say-all-clear.json" }, [
    approved.inventory,
    "policy-say-all-clear.json",
  ]),
  {
    exitCode: 2,
    source: "policy",
    code: "DUPLICATE_REFERENCE",
    path: "/sources/1",
  },
);
assert.deepEqual(
  assessApprovedFiles(approved, ["prior-report.json", approved.policy]),
  { exitCode: 2, code: "input-not-approved" },
);
assert.deepEqual(
  assessApprovedFiles(approved, [
    approved.inventory,
    approved.policy,
    "--explain-account",
  ]),
  { exitCode: 2, code: "input-not-approved" },
);
const changedProof = assessApprovedFiles(approved, [
  approved.inventory,
  approved.policy,
]);
assert.partialDeepStrictEqual(changedProof, {
  exitCode: 0,
  summary: {
    schemaVersion: "1.0",
    disposition: { execution: "complete", gate: "not-requested" },
    asOf: "2027-01-31T23:59:59.000Z",
    cutoff: { at: "2027-02-01T00:00:00.000Z" },
    population: { included: 7, declared: 7 },
    current: { direct: { yes: 6 } },
    retireNow: { direct: { yes: 3 } },
    loss: { certain: 3, possible: 0 },
  },
});
assert.doesNotMatch(
  JSON.stringify(changedProof),
  /"(?:[A-G]|F-target|rawInputDigests|artifactDigest)"/u,
);
assert.equal(
  readFileSync(join(approvedDir, "prior-report.json"), "utf8"),
  pilot,
);

for (const example of [
  "scenario-small.json",
  "scenario-small.yaml",
  "population-small.json",
])
  copyFileSync(
    new URL(`../examples/${example}`, import.meta.url),
    join(consumer, example),
  );
const scenarioOutput = (input: string, needsScratch = false) =>
  execFileSync(
    process.execPath,
    [
      ...restricted,
      ...(needsScratch ? ["--allow-fs-write=*"] : []),
      installed,
      "validate",
      "--input",
      input,
    ],
    cwd,
  );
const scenario = scenarioOutput("scenario-small.json");
assert.equal(scenario, scenarioOutput("scenario-small.yaml"));
assert.partialDeepStrictEqual(JSON.parse(scenario), {
  inputKind: "scenario",
  disposition: { execution: "complete", decision: "unevaluated" },
});

const dist = dirname(installed);
const bundledDocs = [
  "file-contracts",
  "first-assessment",
  "doctor",
  "doctor-js",
  "doctor-sql",
  "doctor-providers",

  "account-model",
  "policy",
  "orchard",
  "capabilities",
  "organization-export",
] as const;
const bundledSkill = join(dist, "skills/latchmap/SKILL.md");
// Keep the commands pasted by visitors in sync with the archive under test.
const spec = manifest.name + "@" + manifest.version;
const doctor = "npx --yes --ignore-scripts " + spec + " doctor ";
const setup = readFileSync(bundledSkill, "utf8").match(
  /install_latchmap_doctor\(\) \(\n[\s\S]*?\n```/u,
)?.[0];
assert.ok(
  setup &&
    setup.includes(install + " --no-audit --no-fund") &&
    setup.includes(spec),
);
assert.ok(setup.includes('"$PWD/node_modules/.bin/latchmap" doctor --help'));
for (const guide of [
  resolve(import.meta.dirname, "../README.md"),
  join(packageRoot, "README.md"),
  join(dist, "docs/doctor.md"),
  bundledSkill,
]) {
  const text = readFileSync(guide, "utf8");
  assert.ok(text.includes(setup), "Different session setup in " + guide);
  const lines = text.split("\n").map((line) => line.trim());
  // A mapped parent of the private working directory can reject absolute paths.
  if (guide === bundledSkill || guide === join(dist, "docs/doctor.md")) {
    assert.ok(
      lines.some((line) => line.endsWith(" examples --out examples")),
      guide,
    );
  }
  if (guide === bundledSkill) {
    assert.ok(lines.includes("caller=$(env pwd -P) || exit 1"));
    assert.ok(text.includes('INVENTORY="${caller%/}/$INVENTORY"'));
    assert.ok(text.includes('POLICY="${caller%/}/$POLICY"'));
    assert.ok(lines.includes("--format json --out assessment.json"));
    assert.ok(
      lines.some((line) => line.endsWith("--bundle --out assessment.json")),
    );
    assert.ok(
      lines.some((line) =>
        line.endsWith("--format html --out assessment.html"),
      ),
    );
  }
  const commands = lines.filter((line) => line.startsWith("npm install "));
  assert(
    commands.length > 0 &&
      commands.every((line) => line.startsWith(install) && line.includes(spec)),
    guide,
  );
  if (guide !== bundledSkill) {
    assert.deepEqual(
      lines.filter((line) => line.startsWith("npx ")),
      [
        doctor + "--format terminal",
        doctor + "--example after --format terminal",
      ],
      guide,
    );
  }
}
// The operator must choose an executable before passing it a private path.
assert(
  readFileSync(bundledSkill, "utf8").includes(
    '"${LATCHMAP_CLI:?Select the trusted installed launcher}" assess --inventory "$INVENTORY" --policy "$POLICY"',
  ),
  "The private assessment recipe must use the selected CLI",
);
const standaloneSkill = join(
  scratch.path,
  "standalone/.agents/skills/latchmap/SKILL.md",
);
mkdirSync(dirname(standaloneSkill), { recursive: true });
copyFileSync(bundledSkill, standaloneSkill);
for (const path of [
  join(packageRoot, "README.md"),
  ...bundledDocs.map((name) => join(dist, "docs", `${name}.md`)),
  join(dist, "docs/pilots/supabase.md"),
  bundledSkill,
  standaloneSkill,
]) {
  const text = readFileSync(path, "utf8");
  for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/gu)) {
    if (!link || /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(link)) continue;
    const target = link.split("#", 1)[0];
    if (target?.startsWith(".") || target?.endsWith(".md")) {
      assert.ok(
        existsSync(resolve(dirname(path), target)),
        `Missing offline contract target: ${link}`,
      );
    }
  }
}

for (const file of [
  "assessment-lab-sample.json",
  "provider-inventory.json",
  "provider-inventory-scenario.yaml",
  "provider-totals.json",
  "provider-totals-scenario.yaml",
  "coverage-gate.json",
  "retirement-control-capabilities.json",
])
  writeFileSync(
    join(consumer, file),
    readFileSync(join(dist, "examples", file)),
    { mode: 0o600 },
  );
function installedResult(code: number, ...args: string[]): unknown {
  const result = spawnSync(
    process.execPath,
    [...restricted, installed, ...args],
    cwd,
  );
  assert.equal(result.status, code, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}
assert.partialDeepStrictEqual(
  installedResult(
    0,
    "assess",
    "--inventory",
    "provider-inventory.json",
    "--policy",
    "cutoff.json",
  ),
  { population: { included: 1, declared: 1 }, loss: { certain: 1 } },
);

const saved = installedResult(
  0,
  "assess",
  "--example",
  "twelve",
  "--policy",
  "cutoff.json",
  "--bundle",
);
const savedBytes = Buffer.from(JSON.stringify(saved));
const savedAssessment = decodeDocument(savedBytes, {
  maxResultBytes: 32 * 1024 * 1024,
});
assert.equal(savedAssessment.kind, "result");
assert.match(savedAssessment.receipt.buildId ?? "", /^[a-f0-9]{64}$/);
assert.partialDeepStrictEqual(savedAssessment, {
  payload: { report: { population: { included: 12 }, loss: { certain: 4 } } },
});
writeFileSync(join(consumer, "saved-assessment.json"), savedBytes, {
  mode: 0o600,
});
assert.partialDeepStrictEqual(
  installedResult(0, "validate", "--input", "saved-assessment.json"),
  {
    inputKind: "result",
    summary: { payloadDigest: savedAssessment.payloadDigest },
  },
);
assert.deepEqual(
  installedResult(0, "report", "--input", "saved-assessment.json"),
  saved,
);
assert.ok(existsSync(join(dist, "examples/ci-check.sh")));
const installedComparison = installedResult(
  0,
  "compare",
  "--before",
  "saved-assessment.json",
  "--after",
  "saved-assessment.json",
);
assert.partialDeepStrictEqual(installedComparison, {
  kind: "comparison",
  payload: {
    comparability: { kind: "same-population", accounts: true },
    deltas: { directLossUpper: 0 },
  },
});
writeFileSync(
  join(consumer, "comparison.json"),
  JSON.stringify(installedComparison),
  { mode: 0o600 },
);
const gatePath = join(dist, "examples/release-gate.json");
assert.partialDeepStrictEqual(
  installedResult(0, "check", "--input", "comparison.json", "--gate", gatePath),
  {
    kind: "check-result",
    disposition: {
      execution: "complete",
      decision: "insufficient-evidence",
      gate: "pass",
    },
    payload: { conditions: [{ status: "pass", actual: 5 }] },
  },
);
const strictGate = decodeDocument(readFileSync(gatePath));
assert.ok(strictGate.kind === "gate" && "target" in strictGate);
writeFileSync(
  join(consumer, "strict-gate.json"),
  JSON.stringify({
    ...strictGate,
    conditions: strictGate.conditions.map((condition) => ({
      ...condition,
      expected: 4,
    })),
  }),
  { mode: 0o600 },
);
assert.partialDeepStrictEqual(
  installedResult(
    1,
    "check",
    "--input",
    "comparison.json",
    "--gate",
    "strict-gate.json",
  ),
  {
    kind: "check-result",
    disposition: { execution: "complete", decision: "blocked", gate: "fail" },
    payload: { conditions: [{ reason: "THRESHOLD_NOT_MET", actual: 5 }] },
  },
);
const installedHtml = (...args: string[]) =>
  execFileSync(
    process.execPath,
    [
      ...restricted,
      installed,
      "report",
      "--input",
      "saved-assessment.json",
      "--format",
      "html",
      ...args,
    ],
    cwd,
  );
assert.match(installedHtml(), /\b6 of 12\b/u);
const limited = installedHtml("--share");
assert.match(limited, /Account breakdown withheld/u);
assert.doesNotMatch(limited, /<table|<svg|<pre|2027-/u);
assert.ok(!limited.includes(savedAssessment.payloadDigest));
assert.ok(existsSync(join(dist, "schemas/v1/result.schema.json")));
assert.partialDeepStrictEqual(
  installedResult(
    0,
    "simulate",
    "--scenario",
    "provider-inventory-scenario.yaml",
  ),
  {
    disposition: { evidence: "complete" },
    population: { included: 1, declared: 1 },
    inputReceipt: { population: "frozen-inventory" },
  },
);
assert.partialDeepStrictEqual(
  installedResult(
    0,
    "simulate",
    "--scenario",
    "provider-inventory-scenario.yaml",
    "--bundle",
  ),
  {
    payload: {
      report: { population: { included: 1, declared: 1 }, basis: "modeled" },
    },
    receipt: {
      rawInputDigests: [
        { role: "capabilities" },
        { role: "policy" },
        { role: "population" },
        { role: "scenario" },
      ],
    },
  },
);
const totalsOnly = {
  accountMetrics: null,
  disposition: { evidence: "partial", decision: "unevaluated" },
  credentials: { rows: 18 },
};
assert.partialDeepStrictEqual(
  installedResult(
    0,
    "assess",
    "--provider-totals",
    "provider-totals.json",
    "--policy",
    "cutoff.json",
  ),
  totalsOnly,
);
assert.partialDeepStrictEqual(
  installedResult(0, "simulate", "--scenario", "provider-totals-scenario.yaml"),
  { ...totalsOnly, replicates: null },
);
assert.partialDeepStrictEqual(
  installedResult(
    1,
    "validate",
    "--input",
    "provider-totals.json",
    "--gate",
    "coverage-gate.json",
  ),
  {
    inputKind: "provider-totals",
    disposition: { evidence: "partial", gate: "fail" },
  },
);

const audit = installedResult(
  0,
  "audit",
  "--environment",
  join(dist, "examples/audit-environment.json"),
);
assert.partialDeepStrictEqual(audit, {
  command: "audit",
  kind: "result",
  asOf: "2027-01-31T23:59:59.000Z",
  disposition: {
    execution: "complete",
    evidence: "partial",
    decision: "unevaluated",
  },
  coverage: { byRule: { VER: { evaluated: 0 }, SIZE: { evaluated: 1 } } },
});

assert.partialDeepStrictEqual(
  installedResult(
    0,
    "assess",
    "--inventory",
    "provider-inventory.json",
    "--policy",
    "cutoff.json",
    "--environment",
    join(dist, "examples/audit-environment.json"),
    "--capabilities",
    "retirement-control-capabilities.json",
    "--variant",
    "provider-inventory-scenario.yaml",
    "--test-evidence",
    "assessment-lab-sample.json",
  ),
  {
    loss: { certain: 1 },
    integration: {
      audit: { status: "linked" },
      forecasts: [{ status: "linked" }],
      tests: {
        state: "synthetic-fixture",
        targets: [{ state: "sample-pass" }],
      },
      highestPriorityBlocker: { kind: "direct-access-loss" },
    },
  },
);

for (const [bundled, selected] of [
  ["audit-source.ts.txt", "selected-audit.ts"],
  ["audit-source.sql", "selected-audit.sql"],
] as const) {
  writeFileSync(
    join(consumer, selected),
    readFileSync(join(dist, "examples", bundled)),
    { mode: 0o600 },
  );
}
assert.partialDeepStrictEqual(
  installedResult(
    0,
    "audit",
    "--environment",
    join(dist, "examples/audit-environment.json"),
    "--source",
    "example-code=selected-audit.ts",
    "--source",
    "example-ddl=selected-audit.sql",
  ),
  {
    coverage: {
      byRule: { "DATA-SOURCE": { evaluated: 4, applicableOrUnresolved: 4 } },
    },
  },
);
// Exercise the installed parser chunks with private files outside the source tree.
for (const stage of ["before", "after"] as const) {
  const selected: string[] = [];
  for (const [ext, alias] of [
    ["sql", "db"],
    ["ts", "auth"],
  ] as const) {
    const name = "doctor " + stage + "." + ext;
    const data = readFileSync(
      join(dist, "examples", "doctor", stage + "." + ext + ".txt"),
    );
    writeFileSync(join(consumer, name), data, { mode: 0o600 });
    selected.push("--source", alias + "=" + name);
  }
  const example = contracts["doctor-result"].parse(
    installedResult(0, "doctor", "--example", stage),
  );
  const before = stage === "before";
  const paired = contracts["doctor-result"].parse(
    installedResult(
      before ? 1 : 0,
      "doctor",
      ...selected,
      "--require",
      "event-link",
      "--require",
      "event-uv",
      "--require",
      "credential-use",
    ),
  );
  assert.equal(example.mode, "example");
  assert.equal(paired.mode, "selected");
  assert.equal(paired.runtime, "unverified");
  assert.deepEqual(paired.checks, example.checks);
  assert.equal(paired.gate.status, before ? "failed" : "passed");
  assert.deepEqual(
    paired.gate.unmet,
    before ? ["credential-use", "event-link", "event-uv"] : [],
  );
}
for (const profile of ["supabase", "keycloak"]) {
  const name = profile + ".json";
  writeFileSync(
    join(consumer, name),
    readFileSync(join(dist, "examples", "doctor", name)),
    { mode: 0o600 },
  );
  const declared = contracts["doctor-result"].parse(
    installedResult(0, "doctor", "--profile", profile, "--settings", name),
  );
  assert.equal(declared.providerChecks.length, 4);
  assert(declared.checks.every((check) => check.state === "not-checked"));
}
for (const [example, strategy, at] of [
  ["deadline", "deadline-driven", "2027-01-03T00:00:00.000Z"],
  ["emergency", "emergency", "2027-01-01T00:00:00.000Z"],
] as const) {
  const stdout = execFileSync(
    process.execPath,
    [
      ...restricted,
      installed,
      "simulate",
      "--example",
      example,
      "--format",
      "json",
    ],
    cwd,
  );
  assert.partialDeepStrictEqual(JSON.parse(stdout), {
    kind: "simulation",
    schemaVersion: "1.0",
    command: "simulate",
    example,
    strategy,
    sourceClass: "synthetic",
    basis: "modeled",
    accounts: 8,
    boundary: { at },
    replicates: [
      {
        goal: {
          basis: "observed-points",
          first:
            example === "deadline"
              ? { status: "reached", at: "2027-01-03T00:01:00.000Z" }
              : { status: "not-reached-by-end" },
        },
      },
    ],
    disposition: {
      execution: "complete",
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "not-requested",
    },
  });
}

function installedScenario(file: string, extra: readonly string[] = []) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        ...restricted,
        installed,
        "simulate",
        "--scenario",
        join(dist, "examples", file),
        "--format",
        "json",
        ...extra,
      ],
      cwd,
    ),
  ) as {
    populationDigest: string;
    policy: { continuity: string };
    replicates: { views: { buckets: unknown }[] }[];
  };
}
const cutoffRun = installedScenario("es256-retirement.yaml");
const incidentRun = installedScenario("emergency.yaml", [
  "--history-anchor",
  join(dist, "examples", "retirement-control-emergency-anchor.json"),
]);
assert.equal(cutoffRun.populationDigest, incidentRun.populationDigest);
assert.equal(incidentRun.policy.continuity, "verified");
assert.deepEqual(cutoffRun.replicates[0]?.views.at(-1)?.buckets, {
  T: 39,
  O: 11,
  R: 0,
  N: 14,
  U: 0,
});
assert.deepEqual(incidentRun.replicates[0]?.views.at(-1)?.buckets, {
  T: 0,
  O: 29,
  R: 0,
  N: 35,
  U: 0,
});

copyFileSync(
  join(consumer, "node_modules", manifest.name, "dist/registry.json"),
  join(consumer, "registry.json"),
);
copyFileSync(
  new URL("../examples/emergency-policy.json", import.meta.url),
  join(consumer, "policy.json"),
);
for (const kind of ["registry", "policy"]) {
  const checked = execFileSync(
    process.execPath,
    [
      ...restricted,
      installed,
      "validate",
      "--input",
      `${kind}.json`,
      "--format",
      "json",
    ],
    cwd,
  );
  assert.partialDeepStrictEqual(JSON.parse(checked), {
    inputKind: kind,
    disposition: {
      execution: "complete",
      evidence: "not-applicable",
      decision: "unevaluated",
      gate: "not-requested",
    },
  });
}
writeFileSync(
  join(consumer, "gate.json"),
  JSON.stringify({
    kind: "gate",
    schemaVersion: "1.0",
    conditions: [
      { metric: "known-account-universe", operator: "eq", expected: true },
    ],
  }),
);
// Node's permission model disallows fsync even with all filesystem grants.
// That failure must not leave a result. Do not weaken the writer for this test.
const publish = [...args, "--gate", "gate.json", "--out", "report.json"];
const deniedSync = spawnSync(
  process.execPath,
  [...restricted, "--allow-fs-write=*", ...publish],
  cwd,
);
assert.equal(deniedSync.status, 3);
assert.equal(deniedSync.stdout, "");
assert.equal(existsSync(join(consumer, "report.json")), false);

// Deny socket creation at the syscall boundary while allowing normal file sync.
// Disable io_uring setup so async kernel submissions cannot bypass the trace.
const trace = join(scratch.path, "network.trace");
const traceArgs = [
  "-f",
  "-qq",
  "-s",
  "0",
  "-e",
  "signal=none",
  "-e",
  "trace=%network",
  "-e",
  "inject=socket:error=EACCES",
  "-e",
  "inject=io_uring_setup:error=ENOSYS",
];
const traceCommand = [...traceArgs, "-o", trace, process.execPath];
const control = spawnSync(
  "strace",
  [
    ...traceCommand,
    "--input-type=module",
    "--eval",
    "import { Socket } from 'node:net'; const s = new Socket(); s.on('error', e => { process.exitCode = e.code === 'EACCES' ? 0 : 1; }); s.connect(1, '127.0.0.1');",
  ],
  cwd,
);
assert.equal(
  control.status,
  0,
  "the local network-denial control must run under strace",
);
assert.match(readFileSync(trace, "utf8"), /socket\(.*EACCES.*INJECTED/);
// Regular-file streams avoid the AF_UNIX sockets that spawn uses for its pipes.
await using traceOut = await open(join(scratch.path, "stdout"), "wx", 0o600);
await using traceErr = await open(join(scratch.path, "stderr"), "wx", 0o600);
const gate = spawnSync("strace", [...traceCommand, ...publish], {
  ...cwd,
  stdio: ["ignore", traceOut.fd, traceErr.fd],
});
assert.equal(
  readFileSync(trace, "utf8").trim(),
  "",
  "the installed command attempted a network syscall",
);
assert.equal(
  gate.status,
  1,
  "an unknown account universe must fail a required gate",
);
assert.equal(
  (await traceOut.stat()).size,
  0,
  "an artifact must not duplicate the result on stdout",
);
assert.equal((await traceErr.stat()).size, 0);
assert.partialDeepStrictEqual(
  JSON.parse(readFileSync(join(consumer, "report.json"), "utf8")),
  {
    disposition: { execution: "complete", gate: "fail" },
  },
);

const roundTrip = execFileSync(
  process.execPath,
  [
    ...restricted,
    installed,
    "validate",
    "--input",
    "report.json",
    "--format",
    "json",
  ],
  cwd,
);
assert.partialDeepStrictEqual(JSON.parse(roundTrip), {
  inputKind: "validation",
  disposition: {
    execution: "complete",
    evidence: "not-applicable",
    decision: "unevaluated",
    gate: "not-requested",
  },
});
// A writable but owner-unreadable file is not a usable report.
const masked = spawnSync(
  process.execPath,
  [
    "--import",
    "data:text/javascript,process.umask(0o400)",
    ...args,
    "--out",
    "unreadable.json",
  ],
  cwd,
);
assert.equal(masked.status, 3);
assert.equal(masked.stdout, "");
assert.equal(existsSync(join(consumer, "unreadable.json")), false);
assert.equal(
  readdirSync(consumer).some((entry) => entry.startsWith(".latchmap-")),
  false,
);

const lab = spawnSync(process.execPath, [...restricted, installed, "lab"], cwd);
assert.equal(lab.status, 2, "an offline package cannot launch a lab");
assert.equal(lab.stdout, "");
assert.match(lab.stderr, /source/i);

// Deliver a real SIGINT as soon as the CLI installs its handler, before publication.
// This preloader exists only in the disposable consumer, not in the tarball.
writeFileSync(
  join(consumer, "interrupt.mjs"),
  [
    "process.on('newListener', (event) => {",
    "  if (event === 'SIGINT') process.nextTick(() => process.kill(process.pid, 'SIGINT'));",
    "});",
  ].join("\n"),
);
const workRoot = join(scratch.path, "privacy-work");
const captureRoot = join(scratch.path, "privacy-captures");
mkdirSync(workRoot, { mode: 0o700 });
mkdirSync(captureRoot, { mode: 0o700 });
const packedPrivacy = checkPackedPrivacy({
  fence: writeBoundary,
  installed,
  packageRoot: dirname(dist),
  tarball,
  workRoot,
  captureRoot,
  allowedMembers: new Set([
    "package.json",
    ...manifest.files.flatMap((path) =>
      path === "dist/docs/*.md"
        ? bundledDocs.map((name) => `dist/docs/${name}.md`)
        : path === "dist/schemas/v1/*.schema.json"
          ? Object.keys(contracts).map(
              (name) => `dist/schemas/v1/${name}.schema.json`,
            )
          : [path],
    ),
  ]),
  env,
  traceArgs,
  interrupt: join(consumer, "interrupt.mjs"),
  policy: join(consumer, "cutoff.json"),
});

const generate = (out: string) =>
  spawnSync(
    "strace",
    [
      ...traceCommand,
      installed,
      "generate",
      "--population",
      "population-small.json",
      "--out",
      out,
    ],
    { ...cwd, stdio: ["ignore", traceOut.fd, traceErr.fd] },
  );
assert.equal(generate("population.ndjson").status, 0);
assert.equal(readFileSync(trace, "utf8").trim(), "");
assert.equal(generate("repeat.ndjson").status, 0);
assert.equal(readFileSync(trace, "utf8").trim(), "");
assert.equal((await traceOut.stat()).size, 0);
assert.equal((await traceErr.stat()).size, 0);
const generated = readFileSync(join(consumer, "population.ndjson"), "utf8");
assert.equal(generated, readFileSync(join(consumer, "repeat.ndjson"), "utf8"));
assert.ok(generated.endsWith("\n"));
const [populationHeader, ...records] = generated.trimEnd().split("\n");
assert.ok(populationHeader);
assert.partialDeepStrictEqual(JSON.parse(populationHeader), {
  kind: "inventory",
  schemaVersion: "1.0",
  snapshot: {
    sourceClass: "synthetic",
    accountUniverse: smallPopulation.accountTotal,
  },
});
assert.equal(
  records.filter((line) => {
    const row: unknown = JSON.parse(line);
    return (
      row &&
      typeof row === "object" &&
      "table" in row &&
      row.table === "accounts"
    );
  }).length,
  smallPopulation.accountTotal,
);

const importFile = "import.json";
const normalizedFile = "normalized.ndjson";
writeFileSync(
  join(consumer, importFile),
  readFileSync(join(dist, "examples", "inventory-small.json")),
  { mode: 0o600 },
);
const normalized = spawnSync(
  "strace",
  [
    ...traceCommand,
    installed,
    "normalize",
    "--input",
    importFile,
    "--out",
    normalizedFile,
  ],
  { ...cwd, stdio: ["ignore", traceOut.fd, traceErr.fd] },
);
assert.equal(normalized.status, 0);
assert.equal(readFileSync(trace, "utf8").trim(), "");
assert.equal((await traceOut.stat()).size, 0);
assert.equal((await traceErr.stat()).size, 0);
const importSummary = scenarioOutput(importFile);
assert.equal(importSummary, scenarioOutput(normalizedFile, true));
assert.partialDeepStrictEqual(JSON.parse(importSummary), {
  inputKind: "inventory",
  summary: {
    rows: { accounts: 2, credentials: 0, methods: 0, evidence: 0, sessions: 0 },
  },
});
const compareInventory = (name: string, needsScratch = false) =>
  execFileSync(
    process.execPath,
    [
      ...restricted,
      ...(needsScratch ? ["--allow-fs-write=*"] : []),
      installed,
      "assess",
      "--inventory",
      name,
      "--policy",
      "cutoff.json",
    ],
    cwd,
  );
const importedAssessment = compareInventory(importFile);
assert.equal(importedAssessment, compareInventory(normalizedFile, true));
assert.partialDeepStrictEqual(JSON.parse(importedAssessment), {
  population: { included: 2, declared: 2 },
  current: { buckets: { T: 0, O: 0, R: 0, N: 2, U: 0 } },
});

const csvInput = "csv-input";
const csvOutput = "csv-normalized.ndjson";
mkdirSync(join(consumer, csvInput), { mode: 0o700 });
const csvExample = join(dist, "examples", "inventory-csv");
for (const file of readdirSync(csvExample)) {
  writeFileSync(
    join(consumer, csvInput, file),
    readFileSync(join(csvExample, file)),
    { mode: 0o600 },
  );
}
assert.equal(importSummary, scenarioOutput(csvInput, true));
assert.equal(importedAssessment, compareInventory(csvInput, true));
const fromCsv = spawnSync(
  "strace",
  [
    ...traceCommand,
    installed,
    "normalize",
    "--input",
    csvInput,
    "--out",
    csvOutput,
  ],
  { ...cwd, stdio: ["ignore", traceOut.fd, traceErr.fd] },
);
assert.equal(fromCsv.status, 0);
assert.equal(readFileSync(trace, "utf8").trim(), "");
assert.equal((await traceOut.stat()).size, 0);
assert.equal((await traceErr.stat()).size, 0);
assert.deepEqual(
  readFileSync(join(consumer, csvOutput)),
  readFileSync(join(consumer, normalizedFile)),
);

console.log(
  JSON.stringify({
    probe: "offline-cli-install",
    packedPrivacy,
    node: process.versions.node,
    npm: run("npm --version"),
    version,
    tarballSha256: hash.digest("hex"),
    install: "offline, empty cache, production dependencies, scripts disabled",
    validation:
      "partial manifest ungated: 0; required missing universe with artifact: 1; source-only lab: 2; no network grant",
    assessment:
      "12 accounts: direct 10 to 6, two identical runs; seven-account pilot: direct 6 to 2, bundled and private file agree; no network grant",
    simulation:
      "deadline and emergency synthetic examples from the installed CLI with no network grant",
    generation:
      "equivalent JSON and YAML scenarios; byte-identical synthetic lines with network denied",
    inventory:
      "CSV, JSON and canonical NDJSON agree in validation and assessment; zero-credential accounts preserved; network denied",
    provider:
      "complete mapped assessment and frozen scenario; algorithm totals retain unknown account metrics; strict gate exits 1; no network grant",
    doctor:
      "synthetic and selected JS/TS and SQL, both gate outcomes, operator declarations and private output with network denied",
    audit:
      "read-only TypeScript and SQL inspection plus inert capacity check; no network grant",
    integratedAssessment:
      "scoped inventory, audit, frozen forecast and synthetic lab example; no network grant",
    savedResult:
      "strict bundle validates and renders private and suppressed HTML with no network grant",
  }),
);
