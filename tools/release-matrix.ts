import workspace from "../package.json" with { type: "json" };

const linux = { platform: "linux", arch: "x64" } as const;
const lab = { ...linux, lab: true, artifacts: [] } as const;
const installArtifacts = ["package", "semantic"] as const;

const lanes = {
  workspace: { ...linux, lab: false, artifacts: [] },
  "workspace-full": { ...linux, lab: false, artifacts: [] },
  pack: { ...linux, lab: false, artifacts: ["package"] },
  "pack-strict": { ...linux, lab: false, artifacts: ["package"] },
  "cli-linux-x64": { ...linux, lab: false, artifacts: installArtifacts },
  "cli-darwin-arm64": {
    platform: "darwin",
    arch: "arm64",
    lab: false,
    artifacts: installArtifacts,
  },
  "cli-win32-x64": {
    platform: "win32",
    arch: "x64",
    lab: false,
    artifacts: installArtifacts,
  },
  "lab-smoke": lab,
  "lab-full-1": lab,
  "lab-full-2": lab,
  "lab-full-3": lab,
  "dependency-audit": { ...linux, lab: false, artifacts: [] },
  docs: { ...linux, lab: false, artifacts: [] },
  performance: { ...linux, lab: false, artifacts: ["benchmark"] },
  "performance-smoke": { ...linux, lab: false, artifacts: [] },
} as const;

export type ReleaseLane = keyof typeof lanes;

const merge = [
  "workspace",
  "pack",
  "cli-linux-x64",
  "lab-smoke",
] as const satisfies readonly ReleaseLane[];

const fullLabLanes = [
  "lab-full-1",
  "lab-full-2",
  "lab-full-3",
] as const satisfies readonly ReleaseLane[];

const extended = [
  ...merge,
  "cli-darwin-arm64",
  "cli-win32-x64",
  "workspace-full",
  "pack-strict",
  ...fullLabLanes,
  "dependency-audit",
  "docs",
] as const satisfies readonly ReleaseLane[];
const candidate = [...extended, "performance"] as const;
const scheduled = [...extended, "performance-smoke"] as const;

export const RELEASE_MATRIX = {
  schemaVersion: "1.1",
  node: workspace.engines.node,
  maxAgeMs: 24 * 60 * 60 * 1000,
  lanes,
  fullLabLanes,
  histories: { workspace: 1_000, "workspace-full": 10_000 },
  profiles: { merge, candidate, scheduled },
} as const;

export type ReleaseProfile = keyof typeof RELEASE_MATRIX.profiles;

export function isReleaseLane(value: unknown): value is ReleaseLane {
  return (
    typeof value === "string" &&
    value.length <= 32 &&
    Object.hasOwn(lanes, value)
  );
}

export function releaseBoundaryTools(lane: ReleaseLane) {
  const fenced =
    lane === "pack-strict" || fullLabLanes.some((full) => full === lane);
  return {
    strace: fenced || lane === "pack" || lane === "docs" ? "6.13" : null,
    setpriv: fenced ? "2.41.5" : null,
  };
}
