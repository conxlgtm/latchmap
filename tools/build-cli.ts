import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import { rolldown } from "rolldown";
import { doctorExamples } from "../examples/doctor.ts";
import { orchardExample } from "../examples/orchard-example.ts";
import { supabaseExample } from "../examples/supabase-example.ts";
import { contracts } from "../packages/adapters/src/contracts/schemas.ts";
import {
  exampleChecksums,
  exampleIndex,
  examplePaths,
} from "../packages/cli/src/example-catalog.ts";
import { writeCliBundleNotices } from "./cli-bundle-notices.ts";
import zig from "./zig-release.json" with { type: "json" };

const root = resolve(import.meta.dirname, "../packages/cli");
const out = join(root, "dist");
mkdirSync(out, { recursive: true });
const compilerVersion = execFileSync("zig", ["version"], {
  encoding: "utf8",
}).trim();
if (compilerVersion !== zig.version)
  throw new Error(`Build the macOS CLI bridge with Zig ${zig.version}`);
const native = join(out, "darwin-files.node");
execFileSync(
  "zig",
  [
    "cc",
    "-target",
    "aarch64-macos.13.0",
    "-std=c11",
    "-O2",
    "-g0",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-shared",
    "-Wl,-undefined,dynamic_lookup",
    "-Wl,-install_name,@rpath/darwin-files.node",
    "-I",
    resolve(dirname(process.execPath), "../include/node"),
    resolve(import.meta.dirname, "../packages/adapters/src/darwin-files.c"),
    "-o",
    native,
  ],
  { stdio: "inherit" },
);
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
        hash
          .update("darwin-files.node")
          .update("\0")
          .update(readFileSync(native))
          .update("\0");
        const allowed = (name: string) =>
          isBuiltin(name) || Object.hasOwn(output, name.replace(/^\.\//u, ""));
        for (const name of Object.keys(output).sort()) {
          const artifact = output[name];
          if (artifact?.type !== "chunk") continue;
          if (
            !artifact.imports.every(allowed) ||
            !artifact.dynamicImports.every(allowed)
          )
            throw new Error("CLI bundle has an external npm dependency");
          hash.update(name).update("\0").update(artifact.code).update("\0");
        }
        entry.code = entry.code.replace(buildMarker, hash.digest("hex"));
      },
    },
  ],
});
try {
  const { output } = await bundle.write({
    dir: out,
    entryFileNames: "main.js",
    chunkFileNames: "parser-[name].js",
    format: "esm",
    banner: (chunk) =>
      chunk.isEntry ? `const __LATCHMAP_BUILD_ID__ = "${buildMarker}";` : "",
    minify: false,
  });
  function* includedModules() {
    for (const file of output) if (file.type === "chunk") yield* file.moduleIds;
  }
  writeCliBundleNotices(out, includedModules());
} finally {
  await bundle.close();
}
copyFileSync(
  new URL("../data/registry/initial.json", import.meta.url),
  join(out, "registry.json"),
);
for (const name of ["LICENSE", "NOTICE"]) {
  copyFileSync(new URL(`../${name}`, import.meta.url), join(out, name));
}
const docs = [
  "file-contracts.md",
  "first-assessment.md",
  "doctor.md",
  "doctor-js.md",
  "doctor-sql.md",
  "doctor-providers.md",

  "account-model.md",
  "policy.md",
  "orchard.md",
  "capabilities.md",
  "organization-export.md",
];
const schemas = Object.keys(contracts).map((name) => `${name}.schema.json`);
for (const [directory, files] of [
  ["docs", docs],
  ["docs/pilots", ["supabase.md"]],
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

const generatedExamples = new Map([
  ["orchard.json", () => orchardExample()],
  ["supabase-export-only.json", () => supabaseExample("export-only")],
  ["supabase-enriched.json", () => supabaseExample("enriched")],
  ["supabase-verified-f.json", () => supabaseExample("verified-f")],
]);
const doctorSources = new Map<string, string>();
for (const stage of ["before", "after"] as const) {
  for (const ext of ["ts", "sql"] as const)
    doctorSources.set(
      "doctor/" + stage + "." + ext + ".txt",
      doctorExamples[stage][ext],
    );
}
const exampleData = new Map<string, Buffer>();
for (const path of examplePaths) {
  const input = path === "twelve.json" ? "twelve-inventory.json" : path;
  const generate = generatedExamples.get(path);
  const source = doctorSources.get(path);
  const bytes =
    source !== undefined
      ? Buffer.from(source)
      : generate
        ? Buffer.from(`${JSON.stringify(generate(), null, 2)}\n`)
        : readFileSync(new URL(`../examples/${input}`, import.meta.url));
  exampleData.set(path, bytes);
  const destination = join(out, "examples", path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
}
writeFileSync(
  join(out, "examples", exampleIndex),
  exampleChecksums(exampleData),
);
