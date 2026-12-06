import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rolldown } from "rolldown";
import { contracts } from "../packages/adapters/src/contracts/schemas.ts";

const root = resolve(import.meta.dirname, "../packages/cli");
const out = join(root, "dist");
mkdirSync(out, { recursive: true });
const bundle = await rolldown({
  input: join(root, "src/main.ts"),
  platform: "node",
  // Prefer the parser's static ESM imports over its dynamic UMD loader.
  resolve: { mainFields: ["module", "main"] },
});
try {
  await bundle.write({
    dir: out,
    entryFileNames: "main.js",
    chunkFileNames: "parser-[name].js",
    format: "esm",
    minify: false,
  });
} finally {
  await bundle.close();
}
copyFileSync(
  new URL("../data/registry/initial.json", import.meta.url),
  join(out, "registry.json"),
);
const docs = [
  "file-contracts.md",
  "account-model.md",
  "policy.md",
  "capabilities.md",
  "organization-export.md",
];
const examples = [
  "assessment-lab-sample.json",
  "audit-environment.json",
  "audit-rules.json",
  "audit-source.sql",
  "audit-source.ts.txt",
  "cohort-marginals.json",
  "cutoff.json",
  "coverage-gate.json",
  "emergency-policy.json",
  "emergency.yaml",
  "es256-retirement.yaml",
  "inventory-small.json",
  "population-small.json",
  "provider-inventory.json",
  "provider-inventory-scenario.yaml",
  "provider-totals.json",
  "provider-totals-scenario.yaml",
  "retirement-control-capabilities.json",
  "retirement-control-emergency-anchor.json",
  "retirement-control-emergency-policy.json",
  "retirement-control-population.json",
];
const csvExampleFiles = [
  "manifest.json",
  "accounts.csv",
  "credentials.csv",
  "methods.csv",
  "evidence.csv",
  "sessions.csv",
];
const schemas = Object.keys(contracts).map((name) => `${name}.schema.json`);
for (const [directory, files] of [
  ["docs", docs],
  ["examples", examples],
  ["examples/inventory-csv", csvExampleFiles],
  ["schemas/v1", [...schemas, "inventory-csv.layout.json"]],
  ["skills/latchmap", ["SKILL.md"]],
] as const) {
  mkdirSync(join(out, directory), { recursive: true });
  for (const file of files) {
    copyFileSync(
      new URL(`../${directory}/${file}`, import.meta.url),
      join(out, directory, file),
    );
  }
}

// Keep the upstream copyright and permission notices with the bundled code.
const adapters = new URL("../packages/adapters/package.json", import.meta.url);
const notices = [
  ["canonicalize", "LICENSE"],
  ["csv-parse", "LICENSE"],
  ["zod", "LICENSE"],
  ["jsonc-parser", "LICENSE.md"],
  ["yaml", "LICENSE"],
  ["typescript", "LICENSE.txt"],
  ["typescript", "ThirdPartyNoticeText.txt"],
] as const;
writeFileSync(
  join(out, "THIRD-PARTY-NOTICES.txt"),
  notices
    .map(([pkg, file]) => {
      const manifest = findPackageJSON(pkg, adapters);
      if (!manifest) throw new Error(`Missing bundled package: ${pkg}`);
      return `${pkg}\n${readFileSync(join(dirname(manifest), file), "utf8").trimEnd()}\n`;
    })
    .join("\n"),
);
