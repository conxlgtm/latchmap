const { globSync, readFileSync } = require("node:fs");
const { dirname, sep } = require("node:path");
const { names, scopes } = require("./tools/lab-packages.json");

const offline = "^packages/(?!test-harness/)[^/]+/src/";
const workspace = "^(?:packages|apps|fixtures)/";
const nodeModules = "(?:^|/)node_modules/";
const labPackages = [
  ...names.map(RegExp.escape),
  ...scopes.map((scope) => `${RegExp.escape(scope)}/[^/]+`),
].join("|");

// pnpm can install a workspace as a hard-linked copy instead of a symlink.
const manifests = globSync([
  "packages/*/package.json",
  "apps/*/package.json",
  "fixtures/package.json",
]);
const installedNames = new Map(
  manifests.map((file) => [
    dirname(file).split(sep).join("/"),
    RegExp.escape(JSON.parse(readFileSync(file, "utf8")).name),
  ]),
);
const localNames = [...installedNames.values()].join("|");
const externalModule = `${nodeModules}(?!\\.pnpm/|(?:${localNames})/)(?!.*?/node_modules/)`;

function ownerRoot(directory) {
  const name = installedNames.get(directory);
  return name ? `(?:^${directory}|${nodeModules}${name})` : `^${directory}`;
}

const code = "(?!.*?/node_modules/)(?:src|dist)/";
function packageCode(...owners) {
  const roots = owners.map((owner) => ownerRoot(`packages/${owner}`));
  return `(?:${roots.join("|")})/${code}`;
}

const policyCode = packageCode("core", "policy");
const reportingCode = packageCode("core", "reporting");
const rpCode = `${ownerRoot("apps/reference-rp")}/${code}`;
const harnessCode = packageCode("test-harness");

function publicEntry(roots, name) {
  return `(?:${roots.map(ownerRoot).join("|")})/(?:src/${name}\\.ts|dist/${name}\\.(?:d\\.ts|js))$`;
}

const publicResult = publicEntry(
  [
    "core",
    "policy",
    "adapters",
    "simulator",
    "auditor",
    "reporting",
    "cli",
  ].map((owner) => `packages/${owner}`),
  "public-result",
);
const labInterface = publicEntry(["apps/reference-rp"], "test-interface");

function allowWithExternals(...paths) {
  return { pathNot: [...paths, externalModule], dependencyTypesNot: ["core"] };
}

function workspaceRule(owner, peers, external = false) {
  const paths = packageCode(owner, ...peers);
  return {
    name: `${owner}-workspace-imports`,
    severity: "error",
    from: { path: `^packages/${owner}/src/` },
    to: external ? allowWithExternals(paths) : { pathNot: paths },
  };
}

const simulatorDraw = "^packages/simulator/src/draw\\.ts$";
const simulatorPopulationInput =
  "^packages/simulator/src/population-source\\.ts$";
const scenarioTypes = publicEntry(["packages/adapters"], "contracts/index");

module.exports = {
  forbidden: [
    {
      name: "resolve-workspace-imports",
      severity: "error",
      from: { path: workspace },
      to: { couldNotResolve: true },
    },
    {
      name: "core-plain-typescript",
      severity: "error",
      from: { path: "^packages/core/src/" },
      to: { pathNot: "^packages/core/src/.*\\.[cm]?ts$" },
    },
    {
      name: "fixtures-are-self-contained",
      severity: "error",
      from: { path: "^fixtures/src/" },
      to: { pathNot: "^fixtures/src/.*\\.[cm]?ts$" },
    },
    {
      name: "offline-excludes-lab-and-fixtures",
      severity: "error",
      from: { path: offline },
      to: {
        reachable: true,
        path: [
          "^(?:apps|packages/test-harness|fixtures)/",
          `${nodeModules}(?:${labPackages})/`,
        ],
      },
    },
    {
      name: "production-excludes-workspace-tests",
      severity: "error",
      from: { path: "^(?:packages/[^/]+|apps/[^/]+|fixtures)/src/" },
      to: { path: "^(?:packages/[^/]+|apps/[^/]+|fixtures)/test/" },
    },
    {
      name: "policy-imports-only-self-and-core",
      severity: "error",
      from: { path: "^packages/policy/src/" },
      to: { pathNot: policyCode },
    },
    workspaceRule("adapters", ["core"], true),
    {
      ...workspaceRule("simulator", ["core", "policy"]),
      from: {
        path: "^packages/simulator/src/",
        pathNot: [simulatorDraw, simulatorPopulationInput],
      },
      to: {
        pathNot: [
          packageCode("simulator", "core", "policy"),
          publicEntry(["packages/auditor"], "account-view"),
          publicEntry(["packages/auditor"], "public-result"),
          scenarioTypes,
        ],
      },
    },
    {
      name: "simulator-draw-workspace-imports",
      severity: "error",
      from: { path: simulatorDraw },
      to: {
        pathNot: [
          packageCode("simulator", "core", "policy"),
          "^(?:node:)?crypto$",
        ],
      },
    },
    {
      name: "simulator-population-input-imports",
      severity: "error",
      from: { path: simulatorPopulationInput },
      to: {
        pathNot: [
          packageCode("simulator", "core"),
          scenarioTypes,
          publicEntry(["packages/adapters"], "account-model"),
          "^(?:node:)?util$",
        ],
      },
    },
    {
      name: "simulator-runtime-contracts-only-at-planning-boundary",
      severity: "error",
      from: {
        path: "^packages/simulator/src/",
        pathNot: [
          "^packages/simulator/src/simulation-plan\\.ts$",
          "^packages/simulator/src/experiment-plan\\.ts$",
          simulatorPopulationInput,
        ],
      },
      to: { path: scenarioTypes, dependencyTypesNot: ["pre-compilation-only"] },
    },
    workspaceRule("auditor", ["core", "policy"]),
    {
      name: "reporting-imports-only-public-results",
      severity: "error",
      from: { path: "^packages/reporting/src/" },
      to: { pathNot: [reportingCode, publicResult] },
    },
    {
      name: "reporting-imports-only-types-from-other-offline-peers",
      severity: "error",
      from: { path: "^packages/reporting/src/" },
      to: {
        path: publicResult,
        pathNot: packageCode("reporting"),
        dependencyTypesNot: ["pre-compilation-only"],
      },
    },
    {
      name: "reference-rp-uses-core-and-policy",
      severity: "error",
      from: { path: "^apps/reference-rp/src/" },
      to: allowWithExternals(rpCode, policyCode),
    },
    {
      name: "harness-imports-only-public-interfaces",
      severity: "error",
      from: { path: "^packages/test-harness/src/" },
      to: allowWithExternals(harnessCode, publicResult, labInterface),
    },
    {
      name: "harness-imports-only-types-from-result-peers",
      severity: "error",
      from: { path: "^packages/test-harness/src/" },
      to: {
        path: publicResult,
        dependencyTypesNot: ["pre-compilation-only"],
      },
    },
  ],
  options: {
    // Prune directories before scanning. Imported files still have resolved paths.
    doNotFollow: {
      path: [
        "^(?!(?:apps|packages|fixtures)$)[^/]+$",
        "^(?:apps/[^/]+|packages/[^/]+|fixtures)/(?!(?:src|test)$)[^/]+$",
        "(?:^|/)node_modules(?:/|$)",
      ],
    },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: "specify",
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
    },
  },
};
