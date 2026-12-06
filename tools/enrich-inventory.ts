import { relative } from "node:path";
import {
  decodeAccountInventory,
  type InventoryData,
} from "../packages/adapters/src/account-model.ts";
import {
  defaultLimits,
  ContractError,
} from "../packages/adapters/src/contracts/index.ts";
import {
  isCredentialClaim,
  isMethodClaim,
} from "../packages/adapters/src/contracts/path-evidence.ts";
import {
  LocalFileFault,
  publishFile,
  readLocalFile,
} from "../packages/adapters/src/local-files.ts";
import { matchesCredential } from "../packages/core/src/inventory-model.ts";

type Credential = InventoryData["credentials"][number];

class EnrichmentError extends Error {}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameStoredCredential(a: Credential, b: Credential): boolean {
  return (
    a.rp === b.rp &&
    a.account === b.account &&
    a.credential === b.credential &&
    a.alg === b.alg &&
    a.createdAt === b.createdAt &&
    a.persisted === b.persisted &&
    a.backupEligible === b.backupEligible &&
    a.backupState === b.backupState &&
    same(a.keyType, b.keyType) &&
    same(a.curve, b.curve) &&
    same(a.storage, b.storage)
  );
}

function fixedSnapshot(snapshot: InventoryData["snapshot"]) {
  const { coverage, ...fields } = snapshot;
  return {
    ...fields,
    accounts: coverage.accounts,
    credentials: coverage.credentials,
    sessions: coverage.sessions,
  };
}

function verifyEnrichment(
  original: InventoryData,
  candidate: InventoryData,
): void {
  if (
    original.snapshot.scope.length !== 1 ||
    !same(
      fixedSnapshot(original.snapshot),
      fixedSnapshot(candidate.snapshot),
    ) ||
    original.accounts.length !== candidate.accounts.length ||
    original.credentials.length !== candidate.credentials.length ||
    !same(original.sessions, candidate.sessions)
  )
    throw new EnrichmentError("snapshot-changed");

  const accounts = new Map(candidate.accounts.map((row) => [row.account, row]));
  const credentialLists = original.snapshot.coverage.credentials;
  for (const old of original.accounts) {
    const row = accounts.get(old.account);
    if (!row || row.rp !== old.rp)
      throw new EnrichmentError("account-roster-changed");
    const oldCoverage =
      old.coverage === "inherit" ? credentialLists : old.coverage.credentials;
    const newCoverage =
      row.coverage === "inherit" ? credentialLists : row.coverage.credentials;
    if (oldCoverage !== newCoverage)
      throw new EnrichmentError("credential-coverage-changed");
  }
  const credentials = new Map(
    candidate.credentials.map((row) => [row.credential, row]),
  );
  for (const old of original.credentials) {
    const row = credentials.get(old.credential);
    if (!row || !sameStoredCredential(old, row))
      throw new EnrichmentError("stored-credential-changed");
  }
  const methods = new Map(
    candidate.methods.map((row) => [`${row.account}:${row.method}`, row.kind]),
  );
  for (const row of original.methods)
    if (methods.get(`${row.account}:${row.method}`) !== row.kind)
      throw new EnrichmentError("original-method-changed");
  const addedEvidence = new Map(candidate.evidence.map((row) => [row.id, row]));
  for (const old of original.evidence) {
    if (!same(old, addedEvidence.get(old.id)))
      throw new EnrichmentError("original-evidence-changed");
    addedEvidence.delete(old.id);
  }
  if (addedEvidence.size === 0) return;

  // C2 can preserve unattached historical evidence. New pilot evidence must
  // identify a subject in the same validated snapshot, even before a row cites it.
  const rp = candidate.snapshot.scope[0];
  for (const record of addedEvidence.values()) {
    const { account, scope, subject, claim } = record;
    if (account === undefined || scope.rp !== rp)
      throw new EnrichmentError("unscoped-added-evidence");
    const row = credentials.get(subject);
    const isCredential = row !== undefined && row.account === account;
    if (
      isCredentialClaim(claim) &&
      isCredential &&
      !matchesCredential(record, row)
    )
      throw new EnrichmentError("credential-evidence-scope-mismatch");
    const resolves = isCredentialClaim(claim)
      ? isCredential
      : (!isMethodClaim(claim) && (isCredential || subject === account)) ||
        methods.has(`${account}:${subject}`);
    if (!resolves) throw new EnrichmentError("unknown-evidence-subject");
  }
}

async function enrich(args: readonly string[], signal: AbortSignal) {
  const [original, candidate, out] = args;
  if (args.length !== 3 || !original || !candidate || !out)
    throw new EnrichmentError(
      "expected-original-candidate-and-new-destination",
    );
  if (relative(original, out) === "" || relative(candidate, out) === "")
    throw new EnrichmentError("output-exists");
  const read = (path: string) =>
    readLocalFile(path, defaultLimits.maxInventoryBytes, signal, {
      ownerOnly: true,
    });
  const base = decodeAccountInventory(await read(original));
  const bytes = await read(candidate);
  verifyEnrichment(base, decodeAccountInventory(bytes));
  await publishFile(out, bytes, signal);
}

if (import.meta.main) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await enrich(process.argv.slice(2), controller.signal);
  } catch (error) {
    const failure = controller.signal.aborted
      ? { code: "interrupted", exitCode: 130 }
      : error instanceof EnrichmentError
        ? { code: error.message, exitCode: 2 }
        : error instanceof LocalFileFault
          ? error
          : error instanceof ContractError
            ? {
                code: error.code,
                exitCode:
                  error.code === "MAX_DEPTH" || error.code === "INPUT_TOO_LARGE"
                    ? 3
                    : 2,
              }
            : { code: "execution-failure", exitCode: 3 };
    process.exitCode = failure.exitCode;
    process.stderr.write(
      `Inventory enrichment failed: ${failure.code}. Keep the original and correct the candidate.\n`,
    );
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
