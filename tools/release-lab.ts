import { readFileSync } from "node:fs";

export type ReleaseLabLane =
  "lab-smoke" | "lab-full-1" | "lab-full-2" | "lab-full-3";

export interface ReleaseLabStep {
  readonly id: string;
  readonly file: string;
  readonly args: readonly string[];
}

const registrationRaceRequirements = {
  distinctFreshAccounts: 50,
  overlappingPairs: 50,
  registrationDenials: 50,
  duplicateEffects: 0,
  losingCredentialLoginDenials: 50,
  exactProofLogins: 52,
  startConflicts: 2,
};

const incidentFinishReasons = {
  "incident:registration:incident-first": "denied",
  "incident:registration:finish-first": "pending_proof",
  "incident:proof:incident-first": "denied",
  "incident:proof:finish-first": "proved",
} as const;
const incidentOrderings = Object.entries(incidentFinishReasons);

type IncidentCase = keyof typeof incidentFinishReasons;
type IncidentRaceEvidence = {
  readonly case: IncidentCase;
  readonly finishReason: (typeof incidentFinishReasons)[IncidentCase];
  readonly staleSessionDenials: number;
  readonly freshLoginDenials: number;
  readonly staleFinishDenials: number;
  readonly independentLogins: number;
};

export interface DurableRaceEvidence {
  readonly registration: Readonly<typeof registrationRaceRequirements>;
  readonly incidents: readonly IncidentRaceEvidence[];
}

function exactFields(
  value: unknown,
  expected: Record<string, unknown>,
): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const fields = Object.entries(expected);
  return (
    Object.keys(value).length === fields.length &&
    fields.every(
      ([key, field]) =>
        Object.hasOwn(value, key) && observedField(value, key) === field,
    )
  );
}

export function isDurableRaceEvidence(
  value: unknown,
): value is DurableRaceEvidence {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const registration = observedField(value, "registration");
  const incidents = observedField(value, "incidents");
  return (
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "registration") &&
    Object.hasOwn(value, "incidents") &&
    exactFields(registration, registrationRaceRequirements) &&
    Array.isArray(incidents) &&
    incidents.length === incidentOrderings.length &&
    incidentOrderings.every(([name, finishReason]) =>
      incidents.some((row: unknown) =>
        exactFields(row, {
          case: name,
          finishReason,
          staleSessionDenials: 2,
          freshLoginDenials: 2,
          staleFinishDenials: 1,
          independentLogins: 1,
        }),
      ),
    )
  );
}

interface ReleaseLabVersions {
  readonly postgres?: string;
  readonly chromium?: string;
  readonly durableRaces?: DurableRaceEvidence;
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
      const registrationRows = records.filter(
        (row) =>
          row.case === "registration-races" || "registrationTrials" in row,
      );
      const [registration] = registrationRows;
      const backendRows = records.filter(
        (row) => row.case === "save-backend-termination",
      );
      const durableRaces = {
        registration: {
          distinctFreshAccounts: registration?.distinctFreshAccounts,
          overlappingPairs: registration?.overlappingPairs,
          registrationDenials: registration?.registrationDenials,
          duplicateEffects: registration?.duplicateEffects,
          losingCredentialLoginDenials:
            registration?.losingCredentialLoginDenials,
          exactProofLogins: registration?.exactProofLogins,
          startConflicts: registration?.startConflicts,
        },
        incidents: records.flatMap((row) =>
          typeof row.case === "string" && row.case.startsWith("incident:")
            ? [
                {
                  case: row.case,
                  finishReason: row.finishReason,
                  staleSessionDenials: row.staleSessionDenials,
                  freshLoginDenials: row.freshLoginDenials,
                  staleFinishDenials: row.staleFinishDenials,
                  independentLogins: row.independentLogins,
                },
              ]
            : [],
        ),
      };
      if (
        registrationRows.length === 1 &&
        registration?.case === "registration-races" &&
        registration.registrationTrials ===
          registration.distinctFreshAccounts &&
        lostAcknowledgments.length === 1 &&
        lost?.expiredClaims === 1 &&
        lost.replayDenials === 2 &&
        backendRows.length === 1 &&
        backendRows[0]?.backendStopConfirmed === true &&
        isDurableRaceEvidence(durableRaces)
      ) {
        return { durableRaces };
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
