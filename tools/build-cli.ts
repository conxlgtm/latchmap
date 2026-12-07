import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rolldown } from "rolldown";
import { contracts } from "../packages/adapters/src/contracts/schemas.ts";
import {
  exampleChecksums,
  exampleIndex,
  examplePaths,
} from "../packages/cli/src/example-catalog.ts";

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
  "first-assessment.md",
  "account-model.md",
  "policy.md",
  "capabilities.md",
  "organization-export.md",
];
const schemas = Object.keys(contracts).map((name) => `${name}.schema.json`);
for (const [directory, files] of [
  ["docs", docs],
  ["schemas/v1", [...schemas, "inventory-csv.layout.json"]],
  ["skills/latchmap", ["SKILL.md"]],
] as const) {
  mkdirSync(join(out, directory), { recursive: true });
  for (const file of files) {
    const source = new URL(`../${directory}/${file}`, import.meta.url);
    const destination = join(out, directory, file);
    if (file === "account-model.md") {
      const text = readFileSync(source, "utf8");
      writeFileSync(
        destination,
        text.replace(
          "[scoped account fixture (source checkout only)](../fixtures/domain/scoped-accounts.json)",
          "scoped account fixture (source checkout only)",
        ),
      );
    } else copyFileSync(source, destination);
  }
}

const exampleData = new Map<string, Buffer>();
for (const path of examplePaths) {
  const input = path === "twelve.json" ? "twelve-inventory.json" : path;
  const bytes = readFileSync(new URL(`../examples/${input}`, import.meta.url));
  exampleData.set(path, bytes);
  const destination = join(out, "examples", path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
}
writeFileSync(
  join(out, "examples", exampleIndex),
  exampleChecksums(exampleData),
);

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
