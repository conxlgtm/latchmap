import { readFileSync } from "node:fs";

export type ReleaseLabLane =
  "lab-smoke" | "lab-full-1" | "lab-full-2" | "lab-full-3";

export interface ReleaseLabStep {
  readonly id: string;
  readonly file: string;
  readonly args: readonly string[];
}

interface ReleaseLabVersions {
  readonly postgres?: string;
  readonly chromium?: string;
}

function step(id: string, file: string, ...args: string[]): ReleaseLabStep {
  return { id, file, args };
}

const smoke = [
  step("postgres-bytea", "apps/reference-rp/test/compat/postgres.ts"),
  step("storage", "apps/reference-rp/test/run-storage.ts"),
  step("webauthn-lifecycle", "packages/test-harness/test/run-lab-webauthn.ts"),
] as const;

const full = [
  ...smoke,
  step("isolation", "apps/reference-rp/test/run-isolation.ts"),
  step("authority", "apps/reference-rp/test/run-authority.ts"),
  step("webauthn-compat", "packages/test-harness/test/compat/webauthn.ts"),
  step("replacement", "packages/test-harness/test/run-lab-replacement.ts"),
  step(
    "replacement-ui",
    "packages/test-harness/test/run-lab-replacement-ui.ts",
  ),
  step("incident", "packages/test-harness/test/run-lab-incident.ts"),
  step(
    "rotation",
    "packages/test-harness/test/run-lab-replacement-ui.ts",
    "--rotation",
  ),
  step("fault-races", "packages/test-harness/test/run-lab-fault-races.ts"),
  step(
    "fault-ui",
    "packages/test-harness/test/run-lab-replacement-ui.ts",
    "--faults",
  ),
  step(
    "reconciliation",
    "packages/test-harness/test/run-lab-reconciliation.ts",
  ),
  step(
    "privacy",
    "packages/test-harness/test/run-lab-privacy.ts",
    "--write-boundary",
  ),
] as const;

// Run each file with the pinned Node executable from the workspace root.
// Use PostgreSQL 17 and Playwright's pinned Chromium cache. Full runs also
// need strace, Landlock setpriv, a read-only root and workspace, private /tmp
// and /dev/shm, no live NSS socket, and an empty owner-only /privacy-fence-control.
export function releaseLabPlan(
  lane: ReleaseLabLane,
): readonly ReleaseLabStep[] {
  return lane === "lab-smoke" ? smoke : full;
}

export function requireReleaseLabPlatform(lane: ReleaseLabLane): void {
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    !process.getuid?.()
  ) {
    throw new Error("Release lab requires a non-root Linux x64 runner");
  }
  if (lane === "lab-smoke") return;

  // Read the current network namespace, including interfaces without IP addresses.
  const interfaces = readFileSync("/proc/net/dev", "utf8")
    .trimEnd()
    .split("\n")
    .slice(2)
    .map((line) => line.split(":", 1)[0]?.trim());
  if (interfaces.length !== 1 || interfaces[0] !== "lo") {
    throw new Error(
      "Full release lab requires a loopback-only network namespace",
    );
  }
}

function observedField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  return Reflect.get(value, key);
}

const chromiumVersion = /^\d{1,4}(?:\.\d{1,5}){3}$/u;

// Call after a zero exit status. Keep raw probe output out of release receipts.
export function checkReleaseLabOutput(
  step: ReleaseLabStep,
  stdout: string,
): ReleaseLabVersions {
  const lines = stdout.trimEnd().split("\n");
  const records: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    try {
      // A valid JSON line that starts with "{" is an object.
      records.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      throw new Error(`Invalid lab observation: ${step.id}`);
    }
  }
  const has = (key: string, value: unknown) =>
    records.some((row) => row[key] === value);

  switch (step.id) {
    case "postgres-bytea": {
      const row = records.find(
        ({ probe, ok }) => probe === "postgres-bytea" && ok === true,
      );
      const version = row?.serverVersion;
      if (typeof version === "string" && /^17\.\d{1,4}$/u.test(version)) {
        return { postgres: version };
      }
      break;
    }
    case "storage":
      if (has("probe", "local-lab-storage")) return {};
      break;
    case "webauthn-lifecycle": {
      const row = records.find(
        ({ probe, cleanup }) =>
          probe === "local-lab-webauthn" && cleanup === "complete",
      );
      const version = observedField(row?.browser, "version");
      if (typeof version === "string" && chromiumVersion.test(version)) {
        return { chromium: version };
      }
      break;
    }
    case "isolation":
      if (has("probe", "local-lab-isolation")) return {};
      break;
    case "authority":
      if (has("probe", "local-lab-authority")) return {};
      break;
    case "webauthn-compat": {
      const [row] = records;
      const native = row?.nativeVirtualAuthenticator;
      const software = row?.softwareAuthenticator;
      const version = observedField(native, "chromiumVersion");
      if (
        observedField(native, "verifiedKeyAlgorithm") === -7 &&
        observedField(native, "signatureVerified") === true &&
        observedField(software, "verifiedKeyAlgorithm") === -257 &&
        observedField(software, "signatureVerified") === true &&
        typeof version === "string" &&
        chromiumVersion.test(version)
      ) {
        return { chromium: version };
      }
      break;
    }
    case "replacement":
      if (lines.at(-1) === "Local signed software replacement checks passed.")
        return {};
      break;
    case "replacement-ui":
      if (has("lane", "algorithm_migration")) return {};
      break;
    case "incident":
      if (
        lines.includes(
          "Signed software credentials recovered access only through the independent enrollment. Enrollment remains frozen.",
        )
      ) {
        return {};
      }
      break;
    case "rotation":
      if (has("lane", "credential_rotation")) return {};
      break;
    case "fault-races": {
      const lostAcknowledgments = records.filter(
        (row) => row.case === "claim-ack-loss",
      );
      const [lost] = lostAcknowledgments;
      if (
        records.some(
          (row) =>
            row.registrationTrials === 50 &&
            row.registrationDenials === 50 &&
            row.duplicateEffects === 0 &&
            row.exactProofLogins === 52 &&
            row.startConflicts === 2,
        ) &&
        lostAcknowledgments.length === 1 &&
        lost?.expiredClaims === 1 &&
        lost.replayDenials === 2 &&
        records.some(
          (row) =>
            row.case === "save-backend-termination" &&
            row.backendStopConfirmed === true,
        ) &&
        ["registration", "proof"].every((ceremony) =>
          ["incident", "finish"].every((first) =>
            has("case", `incident:${ceremony}:${first}-first`),
          ),
        )
      ) {
        return {};
      }
      break;
    }
    case "fault-ui":
      if (
        [
          "registration_save_rollback",
          "registration_finish_expired",
          "original_device_withheld",
          "registration_reply_lost",
        ].every((id) =>
          records.some((row) => row.case === id && row.result === "pass"),
        )
      ) {
        return {};
      }
      break;
    case "reconciliation":
      if (
        records.some(
          ({ cases, agreements, differences, alteredControl }) =>
            cases === 7 &&
            agreements === cases &&
            Array.isArray(differences) &&
            differences.length === 0 &&
            Array.isArray(alteredControl) &&
            alteredControl.length === 1 &&
            alteredControl[0] === "pending",
        )
      ) {
        return {};
      }
      break;
    case "privacy":
      if (
        records.some(
          ({ labPrivacy, writeBoundary, removed }) =>
            labPrivacy === "passed" &&
            writeBoundary === "enforced" &&
            removed === true,
        )
      ) {
        return {};
      }
      break;
  }
  throw new Error(`Missing successful lab observation: ${step.id}`);
}
