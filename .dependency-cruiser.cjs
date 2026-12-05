const offline = "^packages/(?!test-harness/)[^/]+/src/";
const workspace = "^(?:packages|apps|fixtures)/";

function workspaceRule(owner, allowed) {
  const peers = [owner, ...allowed].join("|");
  return {
    name: `${owner}-workspace-imports`,
    severity: "error",
    from: { path: `^packages/${owner}/src/` },
    to: { path: workspace, pathNot: `^packages/(?:${peers})/` },
  };
}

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
          "(?:^|/)node_modules/(?:@playwright/[^/]+|playwright(?:-core)?|@simplewebauthn/[^/]+|pg|postgres)/",
        ],
      },
    },
    {
      name: "production-excludes-workspace-tests",
      severity: "error",
      from: { path: "^(?:packages/[^/]+|apps/[^/]+|fixtures)/src/" },
      to: { path: "^(?:packages/[^/]+|apps/[^/]+|fixtures)/test/" },
    },
    workspaceRule("policy", ["core"]),
    workspaceRule("adapters", ["core"]),
    workspaceRule("simulator", ["core", "policy"]),
    workspaceRule("auditor", ["core", "policy"]),
    {
      name: "reporting-imports-only-types-from-other-offline-peers",
      severity: "error",
      from: { path: "^packages/reporting/src/" },
      to: {
        path: "^packages/(?!(?:core|reporting)/)",
        preCompilationOnly: false,
      },
    },
    {
      name: "reference-rp-uses-core-and-policy",
      severity: "error",
      from: { path: "^apps/reference-rp/src/" },
      to: { path: "^packages/(?!(?:core|policy)/)" },
    },
    {
      name: "harness-imports-only-types-from-offline-peers",
      severity: "error",
      from: { path: "^packages/test-harness/src/" },
      to: { path: "^packages/(?!test-harness/)", preCompilationOnly: false },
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
    tsPreCompilationDeps: "specify",
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
    },
  },
};
