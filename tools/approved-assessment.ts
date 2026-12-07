import { spawnSync } from "node:child_process";
import { decodeDocument } from "../packages/adapters/src/contracts/index.ts";

interface ApprovedFiles {
  readonly entry: string;
  readonly directory: string;
  readonly inventory: string;
  readonly policy: string;
}

const failed = { exitCode: 3, code: "execution-failure" } as const;

/** Developer tool. The agent's shell must not mount the approved input directory. */
export function assessApprovedFiles(
  files: ApprovedFiles,
  requested: readonly string[],
) {
  if (
    requested.length !== 2 ||
    requested[0] !== files.inventory ||
    requested[1] !== files.policy
  )
    return { exitCode: 2, code: "input-not-approved" } as const;

  const maxBytes = 2 * 1024 ** 2;
  const child = spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=*",
      files.entry,
      "assess",
      "--inventory",
      files.inventory,
      "--policy",
      files.policy,
      "--bundle",
      "--format",
      "json",
    ],
    {
      cwd: files.directory,
      env: { SystemRoot: process.env.SystemRoot },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      maxBuffer: maxBytes,
    },
  );
  try {
    if (child.error || child.signal) return failed;
    if (child.status === 2 && child.stdout.length === 0) {
      const diagnostic: unknown = JSON.parse(child.stderr.toString("utf8"));
      if (
        diagnostic !== null &&
        typeof diagnostic === "object" &&
        "source" in diagnostic &&
        (diagnostic.source === "policy" || diagnostic.source === "inventory")
      ) {
        // Do not forward paths or codes that could contain an imported alias.
        if (
          diagnostic.source === "policy" &&
          "code" in diagnostic &&
          diagnostic.code === "DUPLICATE_REFERENCE" &&
          "path" in diagnostic &&
          typeof diagnostic.path === "string" &&
          /^\/sources\/[0-9]{1,5}$/u.test(diagnostic.path)
        ) {
          return {
            exitCode: 2,
            source: diagnostic.source,
            code: diagnostic.code,
            path: diagnostic.path,
          } as const;
        }
        return {
          exitCode: 2,
          source: diagnostic.source,
          code: "invalid-input",
        } as const;
      }
      return failed;
    }
    if (child.status !== 0 || child.stderr.length !== 0) return failed;
    const bundle = decodeDocument(child.stdout, {
      maxBytes,
      maxResultBytes: maxBytes,
    });
    if (
      bundle.kind !== "result" ||
      bundle.payload.report.basis !== "point-in-time-model"
    )
      return failed;
    const { report } = bundle.payload;
    return {
      exitCode: 0,
      summary: {
        schemaVersion: report.schemaVersion,
        basis: report.basis,
        disposition: bundle.disposition,
        asOf: report.asOf,
        snapshotAgeMs: report.snapshotAgeMs,
        relyingParties: 1,
        cutoff: report.cutoff,
        policyHistory: {
          current: report.policy.current.history,
          retireNow: report.policy.retireNow.history,
          branch: report.policy.retireNow.branch,
        },
        population: report.population,
        current: report.current,
        retireNow: report.retireNow,
        transitions: report.transitions,
        loss: report.loss,
        scopeBounds: report.scopeBounds,
        migration: report.migration,
        credentials: report.credentials,
        nextActions: report.nextActions.map(({ group, accounts }) => ({
          group,
          accounts,
        })),
      },
    } as const;
  } catch {
    // The caller gets no bytes from a result that did not validate.
    return failed;
  }
}

if (import.meta.main) {
  const [entry, directory, inventory, policy, ...requested] =
    process.argv.slice(2);
  const result =
    entry && directory && inventory && policy
      ? assessApprovedFiles({ entry, directory, inventory, policy }, requested)
      : failed;
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.exitCode;
}
