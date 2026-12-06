import { execSync } from "node:child_process";
import { accessSync } from "node:fs";
import { join, relative, sep } from "node:path";
import lab from "./lab-packages.json" with { type: "json" };

// Fixed commands let Windows resolve pnpm.cmd without passing project data to a shell.
const listWorkspaces = "pnpm -r list --depth -1 --json";
const listProduction =
  'pnpm --filter "./packages/*" --filter "!./packages/test-harness" list --prod --lockfile-only --depth Infinity --json';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object in pnpm list output");
  }
  return value as Record<string, unknown>;
}

function projects(
  root: string,
  command: typeof listWorkspaces | typeof listProduction,
) {
  const output = execSync(command, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const result: unknown = JSON.parse(output);
  if (!Array.isArray(result)) throw new Error("Expected a pnpm project list");
  return result.map((item: unknown) => {
    const project = record(item);
    if (typeof project.path !== "string" || typeof project.name !== "string") {
      throw new Error("Expected a project name and path from pnpm");
    }
    return { path: project.path, name: project.name, graph: project };
  });
}

export function findForbiddenRuntimeDependency(
  root: string,
): readonly string[] | undefined {
  accessSync(join(root, "pnpm-lock.yaml"));
  const workspaces = projects(root, listWorkspaces);
  const namesByPath = new Map<string, string>();
  const forbidden = new Set(lab.names);
  const scopePrefixes = lab.scopes.map((scope) => `${scope}/`);
  let hasOfflineWorkspace = false;
  for (const { path, name } of workspaces) {
    namesByPath.set(path, name);
    const dir = relative(root, path).split(sep).join("/");
    if (
      dir === "fixtures" ||
      dir === "packages/test-harness" ||
      dir.startsWith("apps/")
    ) {
      forbidden.add(name);
    } else if (dir.startsWith("packages/")) {
      hasOfflineWorkspace = true;
    }
  }
  if (!hasOfflineWorkspace) return;

  // pnpm expands shared and cyclic subtrees only once. Select offline roots
  // before it expands the tree so that a lab or tooling root cannot hide a path.
  const roots = projects(root, listProduction);
  function visit(
    value: unknown,
    chain: string[],
  ): readonly string[] | undefined {
    if (value === undefined) return;
    for (const dep of Object.values(record(value))) {
      const { from, path, version, dependencies } = record(dep);
      if (
        typeof from !== "string" ||
        typeof path !== "string" ||
        typeof version !== "string"
      ) {
        throw new Error("Expected a resolved dependency from pnpm");
      }
      // For link: edges pnpm reports the alias in `from`, not the manifest name.
      const name = version.startsWith("link:") ? namesByPath.get(path) : from;
      if (!name)
        throw new Error(
          `Cannot check a link outside the workspace: ${[...chain, path].join(" -> ")}`,
        );
      chain.push(name);
      if (
        forbidden.has(name) ||
        scopePrefixes.some((prefix) => name.startsWith(prefix))
      ) {
        return chain;
      }
      const violation = visit(dependencies, chain);
      if (violation) return violation;
      chain.pop();
    }
    return undefined;
  }
  for (const { name, graph } of roots) {
    const chain = [name];
    const violation =
      visit(graph.dependencies, chain) ??
      visit(graph.optionalDependencies, chain);
    if (violation) return violation;
  }
  return undefined;
}

if (import.meta.main) {
  const violation = findForbiddenRuntimeDependency(process.cwd());
  if (violation) {
    console.error(
      `Forbidden offline runtime dependency: ${violation.join(" -> ")}`,
    );
    process.exitCode = 1;
  }
}
