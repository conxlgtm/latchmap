import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rolldown } from "rolldown";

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
    file: join(out, "main.js"),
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
mkdirSync(join(out, "examples"), { recursive: true });
mkdirSync(join(out, "skills/latchmap"), { recursive: true });
for (const sample of ["cutoff.json", "population-small.json"]) {
  copyFileSync(
    new URL(`../examples/${sample}`, import.meta.url),
    join(out, "examples", sample),
  );
}
copyFileSync(
  new URL("../docs/file-contracts.md", import.meta.url),
  join(out, "file-contracts.md"),
);
copyFileSync(
  new URL("../skills/latchmap/SKILL.md", import.meta.url),
  join(out, "skills/latchmap/SKILL.md"),
);

// Keep the upstream copyright and permission notices with the bundled code.
const adapters = new URL("../packages/adapters/package.json", import.meta.url);
const notices = [
  ["canonicalize", "LICENSE"],
  ["zod", "LICENSE"],
  ["jsonc-parser", "LICENSE.md"],
  ["yaml", "LICENSE"],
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
