import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rolldown } from "rolldown";
import { contracts } from "../packages/adapters/src/contracts/schemas.ts";

const root = resolve(import.meta.dirname, "../packages/cli");
const out = join(root, "dist");
mkdirSync(out, { recursive: true });
const buildMarker = "latchmap-entry-content-digest";
const bundle = await rolldown({
  input: join(root, "src/main.ts"),
  platform: "node",
  // Prefer the parser's static ESM imports over its dynamic UMD loader.
  resolve: { mainFields: ["module", "main"] },
  plugins: [
    {
      name: "stamp-build-content",
      generateBundle(_options, output) {
        const entry = output["main.js"];
        if (entry?.type !== "chunk" || !entry.code.includes(buildMarker))
          throw new Error("CLI build fingerprint marker is missing");
        const hash = createHash("sha256");
        for (const name of Object.keys(output).sort()) {
          const artifact = output[name];
          if (artifact?.type === "chunk")
            hash.update(name).update("\0").update(artifact.code).update("\0");
        }
        entry.code = entry.code.replace(buildMarker, hash.digest("hex"));
      },
    },
  ],
});
try {
  await bundle.write({
    dir: out,
    entryFileNames: "main.js",
    chunkFileNames: "parser-[name].js",
    format: "esm",
    banner: (chunk) =>
      chunk.isEntry ? `const __LATCHMAP_BUILD_ID__ = "${buildMarker}";` : "",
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
  "ci-check.sh",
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
  "release-gate.json",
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
