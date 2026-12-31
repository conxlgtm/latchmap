import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, isAbsolute, join, sep } from "node:path";
import manifest from "../packages/cli/package.json" with { type: "json" };
import zig from "./zig-release.json" with { type: "json" };

const adapters = new URL("../packages/adapters/package.json", import.meta.url);
const libraries = [
  ["canonicalize", "Apache-2.0", ["LICENSE"]],
  ["csv-parse", "MIT", ["LICENSE"]],
  ["jsonc-parser", "MIT", ["LICENSE.md"]],
  ["typescript", "Apache-2.0", ["LICENSE.txt", "ThirdPartyNoticeText.txt"]],
  ["yaml", "ISC", ["LICENSE"]],
  ["zod", "MIT", ["LICENSE"]],
] as const;

function installed(name: string, license: string) {
  const path = findPackageJSON(name, adapters);
  assert(path !== undefined, `Missing reviewed package: ${name}`);
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  assert(
    value !== null &&
      typeof value === "object" &&
      "name" in value &&
      value.name === name &&
      "version" in value &&
      typeof value.version === "string" &&
      /^\d+\.\d+\.\d+$/u.test(value.version) &&
      "license" in value &&
      value.license === license,
    `Review the identity and license of ${name}`,
  );
  return { directory: realpathSync(dirname(path)), version: value.version };
}

function enclosingPackage(path: string) {
  const marker = `${sep}node_modules${sep}`;
  const index = path.lastIndexOf(marker);
  if (index === -1) return undefined;
  const start = index + marker.length;
  const unscoped = path.indexOf(sep, start);
  const end =
    path[start] === "@" && unscoped !== -1
      ? path.indexOf(sep, unscoped + 1)
      : unscoped;
  return end === -1 ? path : path.slice(0, end);
}

function purl(name: string, version: string) {
  return `pkg:npm/${name.replace(/^@/u, "%40")}@${version}`;
}

export function writeCliBundleNotices(
  out: string,
  moduleIds: Iterable<string>,
): void {
  const notes: string[] = [];
  function component(name: string, license: string, files: readonly string[]) {
    const { directory, version } = installed(name, license);
    for (const file of files)
      notes.push(
        `${name}\n${readFileSync(join(directory, file), "utf8").trimEnd()}\n`,
      );
    const ref = purl(name, version);
    return {
      directory,
      entry: {
        type: "library",
        name,
        version,
        "bom-ref": ref,
        purl: ref,
        licenses: [{ license: { id: license } }],
      },
    };
  }
  const bundled = new Map(
    libraries.map(([name, license, files]) => {
      const { directory, entry } = component(name, license, files);
      return [directory, entry] as const;
    }),
  );
  const seen = new Set<string>();
  for (const id of moduleIds) {
    // Rolldown's generated helper modules do not have a filesystem path.
    if (!isAbsolute(id)) continue;
    const packageRoot = enclosingPackage(realpathSync(id));
    if (packageRoot === undefined) continue;
    assert(bundled.has(packageRoot), "Unreviewed npm component in CLI bundle");
    seen.add(packageRoot);
  }
  assert.equal(seen.size, bundled.size, "Review the CLI bundle component list");

  // The bundle also contains interop helpers from the build tool.
  const { entry: rolldown } = component("rolldown", "MIT", [
    "LICENSE",
    "THIRD-PARTY-LICENSE",
  ]);
  const separator = manifest.name.lastIndexOf("/");
  const components = [...bundled.values()];
  const cli = purl(manifest.name, manifest.version);
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      lifecycles: [{ phase: "post-build" }],
      tools: {
        components: [
          rolldown,
          { type: "application", name: "zig", version: zig.version },
        ],
      },
      component: {
        type: "application",
        ...(separator < 0 ? {} : { group: manifest.name.slice(0, separator) }),
        name: manifest.name.slice(separator + 1),
        version: manifest.version,
        "bom-ref": cli,
        purl: cli,
      },
    },
    components,
    dependencies: [
      { ref: cli, dependsOn: components.map((item) => item["bom-ref"]) },
    ],
  };
  writeFileSync(join(out, "bom.cdx.json"), `${JSON.stringify(bom, null, 2)}\n`);
  writeFileSync(join(out, "THIRD-PARTY-NOTICES.txt"), notes.join("\n"));
}
