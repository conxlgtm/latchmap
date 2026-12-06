import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { findForbiddenRuntimeDependency } from "../check-runtime-deps.js";

type BridgeField = "dependencies" | "devDependencies" | "optionalDependencies";

function workspace(field: BridgeField, leaf: "registry" | "fixtures" | "pure") {
  const root = mkdtempSync(join(tmpdir(), "latchmap-deps-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    "packages: ['packages/*', 'tools/*', 'fixtures']\n",
  );

  const importers: Record<string, object> = {};
  function project(
    dir: string,
    name: string,
    fields: Record<string, Record<string, string>>,
  ) {
    const path = join(root, dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "package.json"),
      JSON.stringify({ name, private: true, ...fields }),
    );
    importers[dir] = Object.fromEntries(
      Object.entries(fields).map(([key, deps]) => [
        key,
        Object.fromEntries(
          Object.entries(deps).map(([alias, version]) => [
            alias,
            { specifier: version, version },
          ]),
        ),
      ]),
    );
  }
  project(".", "root", { dependencies: { pg: "1.0.0" } });
  project("fixtures", "sample-fixtures", { dependencies: { pg: "1.0.0" } });
  project("packages/offline", "offline", {
    dependencies: { bridgeAlias: "link:../../tools/bridge" },
  });
  project("tools/bridge", "bridge", {
    [field]: {
      back: "link:../../packages/offline",
      [leaf === "fixtures" ? "samples" : "wrapper"]:
        leaf === "fixtures" ? "link:../../fixtures" : "1.0.0",
    },
  });
  const packages = Object.fromEntries(
    ["wrapper", "pg", "pure"].map((name) => [
      `${name}@1.0.0`,
      { resolution: { integrity: "sha512-AA==" } },
    ]),
  );
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    JSON.stringify({
      lockfileVersion: "9.0",
      importers,
      packages,
      snapshots: {
        "wrapper@1.0.0": {
          optionalDependencies: {
            hidden: `${leaf === "pure" ? "pure" : "pg"}@1.0.0`,
          },
        },
        "pg@1.0.0": {},
        "pure@1.0.0": {},
      },
    }),
  );
  return root;
}

test("rejects a registry alias below an optional dependency and a workspace link", () => {
  const root = workspace("optionalDependencies", "registry");
  expect(findForbiddenRuntimeDependency(root)).toEqual([
    "offline",
    "bridge",
    "wrapper",
    "pg",
  ]);
});

test("rejects a fixture workspace reached through a second aliased link", () => {
  const root = workspace("dependencies", "fixtures");
  expect(findForbiddenRuntimeDependency(root)).toEqual([
    "offline",
    "bridge",
    "sample-fixtures",
  ]);
});

test("ignores a linked workspace's dev-only route to a lab library", () => {
  expect(
    findForbiddenRuntimeDependency(workspace("devDependencies", "registry")),
  ).toBeUndefined();
});

test("allows a pure runtime chain with a cycle", () => {
  expect(
    findForbiddenRuntimeDependency(workspace("dependencies", "pure")),
  ).toBeUndefined();
});
