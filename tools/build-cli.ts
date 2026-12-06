import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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

// Keep the upstream copyright and permission notices with the bundled code.
const adapters = createRequire(
  new URL("../packages/adapters/package.json", import.meta.url),
);
const notices = [
  ["zod", "LICENSE"],
  ["jsonc-parser", "LICENSE.md"],
] as const;
writeFileSync(
  join(out, "THIRD-PARTY-NOTICES.txt"),
  notices
    .map(([pkg, file]) => {
      const dir = dirname(adapters.resolve(`${pkg}/package.json`));
      return `${pkg}\n${readFileSync(join(dir, file), "utf8").trimEnd()}\n`;
    })
    .join("\n"),
);
