import { execFileSync, execSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import type { ICruiseResult } from "dependency-cruiser";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const core = "packages/core/src";
const policy = "packages/policy/src";
const reporting = "packages/reporting/src";
const harness = "packages/test-harness/src";
const rp = "apps/reference-rp/src";
const coreResult = `${core}/public-result.ts`;
const result = "packages/simulator/src/public-result.ts";
const internal = "packages/simulator/src/private.ts";
const lab = `${rp}/test-interface.ts`;
const fixture = "fixtures/src/input.ts";
const policyRule = "policy-imports-only-self-and-core";
const rpRule = "reference-rp-uses-core-and-policy";
const reportingRule = "reporting-imports-only-public-results";
const harnessRule = "harness-imports-only-public-interfaces";
const reportingTypeRule =
  "reporting-imports-only-types-from-other-offline-peers";

type Probe = [
  fromDirectory: string,
  target: string,
  syntax: "load" | "type" | "inline",
  expectedRule?: string,
];

const probes: Probe[] = [
  [core, "node:fs", "load", "core-plain-typescript"],
  [policy, "node:fs", "load", policyRule],
  [policy, "ordinary", "load", policyRule],
  [policy, internal, "type", policyRule],
  [policy, `${policy}/local.ts`, "load"],
  [policy, `${core}/fact.ts`, "load"],
  [rp, fixture, "load", rpRule],
  [rp, "@probe/fixtures", "load", rpRule],
  [rp, "apps/other/src/local.ts", "load", rpRule],
  [rp, `${core}/fact.ts`, "load"],
  [rp, `${policy}/local.ts`, "load"],
  [rp, "pg", "load"],
  ["apps/reference-rp/test", fixture, "load"],
  [reporting, `${core}/fact.ts`, "load"],
  [reporting, coreResult, "type"],
  [reporting, coreResult, "inline", reportingTypeRule],
  [reporting, result, "type"],
  [reporting, "@probe/simulator/result", "type"],
  [reporting, internal, "type", reportingRule],
  [reporting, "ordinary", "load", reportingRule],
  [reporting, result, "inline", reportingTypeRule],
  [harness, result, "type"],
  [harness, lab, "type"],
  [harness, "@playwright/test", "load"],
  [harness, "@probe/simulator/result", "type"],
  [harness, "@probe/simulator/private", "type", harnessRule],
  [harness, `${rp}/implementation.ts`, "load", harnessRule],
  [harness, `${rp}/implementation.ts`, "type", harnessRule],
  [harness, lab, "load"],
  [harness, result, "inline", "harness-imports-only-types-from-result-peers"],
  ["packages/simulator/src", "node:fs", "load", "simulator-workspace-imports"],
  [
    "packages/simulator/src",
    "node:crypto",
    "load",
    "simulator-workspace-imports",
  ],
  ["packages/auditor/src", `${policy}/local.ts`, "load"],
  [
    "packages/adapters/src",
    "@playwright/test",
    "load",
    "offline-excludes-lab-and-fixtures",
  ],
];

test("source owners can import only their permitted code and interfaces", () => {
  using project = mkdtempDisposableSync(join(tmpdir(), "latchmap-imports-"));
  function write(file: string, text: string) {
    const path = join(project.path, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  copyFileSync(
    join(root, "tsconfig.json"),
    join(project.path, "tsconfig.json"),
  );
  write("package.json", JSON.stringify({ name: "probe", type: "module" }));
  write(
    "pnpm-workspace.yaml",
    "packages: ['apps/*', 'packages/*', fixtures]\ndedupeInjectedDeps: false\n",
  );
  function consumer(
    directory: string,
    name: string,
    dependency: string,
    injected: boolean,
  ) {
    write(
      `${directory}/package.json`,
      JSON.stringify({
        name,
        dependencies: { [dependency]: "workspace:*" },
        dependenciesMeta: { [dependency]: { injected } },
      }),
    );
  }
  consumer("apps/reference-rp", "rp", "@probe/fixtures", true);
  consumer("packages/test-harness", "harness", "@probe/simulator", true);
  consumer("packages/reporting", "reporting", "@probe/simulator", false);
  write(
    "fixtures/package.json",
    JSON.stringify({
      name: "@probe/fixtures",
      version: "1.0.0",
      main: "id.js",
    }),
  );
  write("fixtures/id.js", "export {};\n");
  write(
    "packages/simulator/package.json",
    JSON.stringify({
      name: "@probe/simulator",
      version: "1.0.0",
      exports: {
        "./result": "./dist/public-result.js",
        "./private": "./dist/private.js",
      },
    }),
  );
  const resultType = "export type Result = string;\n";
  for (const file of ["public-result", "private"]) {
    write(`packages/simulator/dist/${file}.js`, "export {};\n");
    write(`packages/simulator/dist/${file}.d.ts`, resultType);
  }
  execSync("pnpm install --offline --ignore-scripts --no-frozen-lockfile", {
    cwd: project.path,
    stdio: "pipe",
  });
  for (const [consumer, name] of [
    ["apps/reference-rp", "@probe/fixtures"],
    ["packages/test-harness", "@probe/simulator"],
  ] as const) {
    const installed = realpathSync(
      join(project.path, consumer, "node_modules", name),
    );
    expect(relative(project.path, installed).split(sep)).toContain(
      "node_modules",
    );
  }
  for (const name of ["ordinary", "pg", "@playwright/test"]) {
    write(`node_modules/${name}/index.js`, "export {};\n");
  }
  write(`${policy}/node_modules/ordinary/index.js`, "export {};\n");

  const cases = probes.map(([directory, target, syntax, rule], index) => {
    let specifier = target;
    if (target.endsWith(".ts")) {
      write(target, resultType);
      const path = posix.relative(directory, target).replace(/\.ts$/, ".js");
      specifier = path.startsWith(".") ? path : `./${path}`;
    }
    const source = `${directory}/probe-${index}.ts`;
    const declaration =
      syntax === "type" ? "type { Result }" : "{ type Result }";
    write(
      source,
      syntax === "load"
        ? `import "${specifier}";\n`
        : `import ${declaration} from "${specifier}";\nexport type Output = Result;\n`,
    );
    return { source, specifier, rule };
  });
  const draw = "packages/simulator/src/draw.ts";
  write(draw, 'import "node:crypto";\nimport "node:fs";\n');
  cases.push(
    { source: draw, specifier: "node:crypto", rule: undefined },
    {
      source: draw,
      specifier: "node:fs",
      rule: "simulator-draw-workspace-imports",
    },
  );

  const stdout = execFileSync(
    process.execPath,
    [
      join(root, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs"),
      "--config",
      join(root, ".dependency-cruiser.cjs"),
      "--output-type",
      "json",
      ".",
    ],
    { cwd: project.path, encoding: "utf8" },
  );
  const graph = JSON.parse(stdout) as ICruiseResult;
  for (const { source, specifier, rule } of cases) {
    const moduleId = specifier.replace(/^node:/u, "");
    const edge = graph.modules
      .find((module) => module.source === source)
      ?.dependencies.find(
        (dependency) => dependency.module.replace(/^node:/u, "") === moduleId,
      );
    const label = `${source} -> ${specifier}`;
    expect(edge, label).toMatchObject({ couldNotResolve: false });
    const rules = graph.summary.violations
      .filter(({ from, to }) => from === source && to === edge?.resolved)
      .map((violation) => violation.rule.name);
    expect(rules, label).toEqual(rule ? [rule] : []);
  }
});
