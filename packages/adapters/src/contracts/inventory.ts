import { matchesCredential } from "@latchmap/core/inventory-model";
import { schemaRevision } from "@latchmap/core/vocabulary";
import {
  defaultLimits,
  type InventoryCountLimits,
  maxAccountChildren,
} from "./budgets.ts";
import { documentKind, validated } from "./checked.ts";
import {
  ContractError,
  type ContractCode,
  InventoryLimitError,
} from "./error.ts";
import {
  type InventoryData,
  type InventoryRecord,
  inventoryPointer,
  inventoryRows,
  isInventoryTable,
} from "./inventory-rows.ts";
import { jsonLimit, parseStrictJsonText } from "./json.ts";
import {
  adverseSubject,
  hasUnlinkedAdverseEvidence,
  isAssuranceClaim,
  isCredentialClaim,
  isMethodClaim,
  localRecord,
  pathSubject,
  supports,
} from "./path-evidence.ts";

export type { InventoryData } from "./inventory-rows.ts";

type Credential = InventoryData["credentials"][number];
type Evidence = InventoryData["evidence"][number];
type Owner = Pick<Credential, "rp" | "account">;
type Table = "credentials" | "methods" | "sessions";

// The wire alias alphabet excludes the separator in these compound keys.
function scoped(scope: string, alias: string) {
  return `${scope}:${alias}`;
}

function earliestOrigin(row: Credential) {
  if (row.createdAt != null) return row.createdAt;
  if (row.authority != null && row.authority.kind !== "unknown")
    return row.authority.at;
  return null;
}

export type InventoryIssue = (
  message: ContractCode,
  ...path: (string | number)[]
) => void;

type Snapshot = InventoryData["snapshot"];
type Session = InventoryData["sessions"][number];
type AccessTable = Exclude<Table, "sessions">;

export interface InventoryRelations {
  readonly snapshot: Snapshot;
  readonly scopes: ReadonlySet<string>;
  hasAccount(rp: string, account: string): boolean;
  credential(rp: string, credential: string): Credential | undefined;
  evidence(this: void, id: string): Evidence | undefined;
  adverseEvidence(
    table: AccessTable,
    rp: string,
    account: string,
    subject: string,
  ): Iterable<Evidence>;
  ambiguousMethod(rp: string, method: string): boolean;
}

export function checkInventoryUniverse(
  snapshot: Snapshot,
  observed: number,
  issue: InventoryIssue,
) {
  const { accountUniverse, coverage } = snapshot;
  if (accountUniverse === null) return;
  if (accountUniverse < observed)
    issue("ACCOUNT_UNIVERSE_TOO_SMALL", "snapshot", "accountUniverse");
  else if (accountUniverse > observed && coverage.accounts === "complete")
    issue("INCOMPLETE_ACCOUNT_UNIVERSE", "snapshot", "accountUniverse");
}

export function checkInventoryOwner(
  row: Owner,
  relations: InventoryRelations,
  table: Table,
  index: number,
  issue: InventoryIssue,
): boolean {
  if (!relations.scopes.has(row.rp)) issue("UNDECLARED_RP", table, index, "rp");
  else if (!relations.hasAccount(row.rp, row.account))
    issue("UNKNOWN_ACCOUNT", table, index, "account");
  else return true;
  return false;
}

export function checkInventoryAccount(
  row: InventoryData["accounts"][number],
  relations: InventoryRelations,
  index: number,
  issue: InventoryIssue,
) {
  if (!relations.scopes.has(row.rp))
    issue("UNDECLARED_RP", "accounts", index, "rp");
  if (row.lastActivity != null && row.lastActivity > relations.snapshot.asOf)
    issue("INVALID_CHRONOLOGY", "accounts", index, "lastActivity");
}

export function checkInventoryEvidence(
  record: Evidence,
  relations: InventoryRelations,
  index: number,
  issue: InventoryIssue,
) {
  const rp = record.scope.rp;
  if (typeof rp === "string" && !relations.scopes.has(rp))
    issue("UNDECLARED_RP", "evidence", index, "scope", "rp");
  if (record.account !== undefined) {
    if (typeof rp !== "string")
      issue("EVIDENCE_SCOPE_MISMATCH", "evidence", index, "scope", "rp");
    else if (!relations.hasAccount(rp, record.account))
      issue("UNKNOWN_ACCOUNT", "evidence", index, "account");
    else if (isCredentialClaim(record.claim)) {
      const credential = relations.credential(rp, record.subject);
      if (credential !== undefined && credential.account !== record.account)
        issue("EVIDENCE_SCOPE_MISMATCH", "evidence", index, "account");
    }
  }
  if (record.at > relations.snapshot.asOf)
    issue("INVALID_CHRONOLOGY", "evidence", index, "at");
}

export function checkInventorySessionTotal(issue: InventoryIssue) {
  let total = 0;
  return (row: Session, index: number) => {
    if (row.count > Number.MAX_SAFE_INTEGER - total)
      issue("INVALID_NUMBER", "sessions", index, "count");
    else total += row.count;
  };
}

function addInventoryChild(
  counts: Map<string, number>,
  rp: string,
  account: string,
): boolean {
  const owner = scoped(rp, account);
  const count = counts.get(owner) ?? 0;
  if (count >= maxAccountChildren) return false;
  counts.set(owner, count + 1);
  return true;
}

export function appendInventoryRecord(
  inventory: InventoryData,
  item: InventoryRecord,
  children: Map<string, number>,
  maxAccounts: number,
): void {
  if (item.table === "evidence") {
    const { account, scope } = item.row;
    if (
      account !== undefined &&
      typeof scope.rp === "string" &&
      !addInventoryChild(children, scope.rp, account)
    )
      throw new InventoryLimitError("MAX_ACCOUNT_CHILDREN", "/row");
  } else if (
    item.table !== "accounts" &&
    !addInventoryChild(children, item.row.rp, item.row.account)
  )
    throw new InventoryLimitError("MAX_ACCOUNT_CHILDREN", "/row");
  switch (item.table) {
    case "accounts":
      if (inventory.accounts.length >= maxAccounts)
        throw new InventoryLimitError("MAX_ACCOUNTS", "/row");
      inventory.accounts.push(item.row);
      break;
    case "credentials":
      inventory.credentials.push(item.row);
      break;
    case "methods":
      inventory.methods.push(item.row);
      break;
    case "evidence":
      inventory.evidence.push(item.row);
      break;
    case "sessions":
      inventory.sessions.push(item.row);
      break;
  }
}

export function checkInventory(
  data: InventoryData,
  issue: InventoryIssue,
  countedChildren?: Map<string, number>,
): void {
  const { snapshot } = data;
  const scopes = new Set(snapshot.scope);
  const accounts = new Set<string>();
  const credentials = new Map<string, Credential>();
  const methods = new Set<string>();
  const methodOwnerCounts = new Map<string, number>();
  const evidence = new Map<string, Evidence>();
  const adverse = new Map<string, Evidence[]>();
  const children = countedChildren ?? new Map<string, number>();
  const relations: InventoryRelations = {
    snapshot,
    scopes,
    hasAccount: (rp, account) => accounts.has(scoped(rp, account)),
    credential: (rp, id) => credentials.get(scoped(rp, id)),
    evidence: (id) => evidence.get(id),
    *adverseEvidence(table, rp, account, subject) {
      if (adverse.size === 0) return;
      const key = scoped(rp, pathSubject(table, subject));
      // Each bucket refers to at most one valid path. Do not rescan for duplicates.
      const take = (owner: string) => {
        const bucket = scoped(key, owner);
        const records = adverse.get(bucket);
        adverse.delete(bucket);
        return records;
      };
      const owned = take(account);
      if (owned !== undefined) yield* owned;
      if (table === "credentials") {
        const unowned = take("");
        if (unowned !== undefined) yield* unowned;
      }
    },
    ambiguousMethod: (rp, id) =>
      (methodOwnerCounts.get(scoped(rp, id)) ?? 0) > 1,
  };

  function checkChild(
    rp: string,
    account: string,
    table: Table | "evidence",
    index: number,
  ) {
    if (!addInventoryChild(children, rp, account))
      issue("MAX_ACCOUNT_CHILDREN", table, index);
  }

  for (const [i, row] of data.accounts.entries()) {
    checkInventoryAccount(row, relations, i, issue);
    const key = scoped(row.rp, row.account);
    if (accounts.has(key)) issue("DUPLICATE_ACCOUNT", "accounts", i, "account");
    accounts.add(key);
  }
  checkInventoryUniverse(snapshot, accounts.size, issue);

  function checkOwner(table: Table, i: number, row: Owner) {
    if (
      checkInventoryOwner(row, relations, table, i, issue) &&
      countedChildren === undefined
    )
      checkChild(row.rp, row.account, table, i);
  }
  for (const [i, row] of data.credentials.entries()) {
    checkOwner("credentials", i, row);
    const key = scoped(row.rp, row.credential);
    if (credentials.has(key))
      issue("DUPLICATE_CREDENTIAL", "credentials", i, "credential");
    else credentials.set(key, row);
  }
  for (const [i, row] of data.methods.entries()) {
    checkOwner("methods", i, row);
    const subject = scoped(row.rp, row.method);
    const key = scoped(subject, row.account);
    if (methods.has(key)) issue("DUPLICATE_METHOD", "methods", i, "method");
    else {
      methods.add(key);
      methodOwnerCounts.set(subject, (methodOwnerCounts.get(subject) ?? 0) + 1);
    }
  }
  for (const [i, record] of data.evidence.entries()) {
    checkInventoryEvidence(record, relations, i, issue);
    const rp = record.scope.rp;
    if (
      countedChildren === undefined &&
      record.account !== undefined &&
      typeof rp === "string" &&
      relations.hasAccount(rp, record.account)
    )
      checkChild(rp, record.account, "evidence", i);
    if (evidence.has(record.id))
      issue("DUPLICATE_EVIDENCE", "evidence", i, "id");
    else {
      evidence.set(record.id, record);
      const subject = adverseSubject(record);
      if (subject !== undefined && typeof rp === "string") {
        const key = scoped(scoped(rp, subject), record.account ?? "");
        const records = adverse.get(key);
        if (records === undefined) adverse.set(key, [record]);
        else records.push(record);
      }
    }
  }

  const sessions = new Set<string>();
  const checkSessionTotal = checkInventorySessionTotal(issue);
  checkInventoryPaths(data, relations, issue, checkChild, (row, index) => {
    checkOwner("sessions", index, row);
    // Aliases, normalized times and exposure states exclude the separator.
    const key = `${row.rp}|${row.account}|${row.authority ?? ""}|${row.since ?? ""}|${row.until ?? ""}|${row.incidentExposure}|${row.count}|${row.evidence.join(",")}`;
    if (sessions.has(key)) issue("DUPLICATE_SESSION", "sessions", index);
    sessions.add(key);
    checkSessionTotal(row, index);
  });
}

export function checkInventoryPaths(
  data: Pick<InventoryData, "credentials" | "methods" | "sessions">,
  relations: InventoryRelations,
  issue: InventoryIssue,
  countInherited: (
    rp: string,
    account: string,
    table: Table,
    index: number,
  ) => void,
  beforeSession?: (row: Session, index: number) => void,
): void {
  const { snapshot } = relations;
  const inheritedEvidence = new Map<string, Set<string>>();

  function addInheritedEvidence(
    table: Table,
    index: number,
    row: Owner,
    record: Evidence,
  ) {
    if (record.account !== undefined) return;
    const key = scoped(row.rp, row.account);
    let assigned = inheritedEvidence.get(key);
    if (assigned === undefined) {
      assigned = new Set();
      inheritedEvidence.set(key, assigned);
    }
    if (!assigned.has(record.id)) {
      countInherited(row.rp, row.account, table, index);
      assigned.add(record.id);
    }
  }

  function checkReferences(
    table: Table,
    i: number,
    row: Owner & { evidence: string[] },
    subject: string,
    visit?: (record: Evidence) => void,
  ) {
    for (const id of row.evidence) {
      const record = relations.evidence(id);
      if (record === undefined) issue("UNKNOWN_EVIDENCE", table, i, "evidence");
      else if (
        (typeof record.scope.rp === "string" && record.scope.rp !== row.rp) ||
        (record.account !== undefined && record.account !== row.account) ||
        (localRecord(record) &&
          typeof record.scope.rp === "string" &&
          record.subject !== subject)
      )
        issue("EVIDENCE_SCOPE_MISMATCH", table, i, "evidence");
      else {
        addInheritedEvidence(table, i, row, record);
        visit?.(record);
      }
    }
  }
  function checkLatest(
    table: "credentials" | "methods",
    i: number,
    field: "lastAssertion" | "lastVerified",
    declared: string | null | undefined,
    latest: string | null,
  ) {
    if (latest !== null && (declared == null || latest > declared))
      issue("INVALID_PROOF_STATE", table, i, field);
    else if (declared != null && latest !== declared)
      issue("MISSING_PATH_EVIDENCE", table, i, "evidence");
  }

  function checkUnlinked(
    table: AccessTable,
    i: number,
    row: Owner & { evidence: string[] },
    subject: string,
    matches: (record: Evidence) => boolean,
    from?: string | null,
  ) {
    const { rp, account, evidence } = row;
    if (
      hasUnlinkedAdverseEvidence(
        evidence,
        relations.adverseEvidence(table, rp, account, subject),
        relations.evidence,
        (record) =>
          record.scope.rp === rp &&
          record.subject === subject &&
          (record.account === account ||
            (table === "credentials" && record.account === undefined)) &&
          matches(record),
        snapshot.asOf,
        from,
      )
    )
      issue("UNLINKED_ADVERSE_EVIDENCE", table, i, "evidence");
  }

  const parents = new Map<string, { origin: string; index: number }>();
  for (const [i, row] of data.credentials.entries()) {
    const { createdAt, lastAssertion, authority } = row;
    if (createdAt != null && createdAt > snapshot.asOf)
      issue("INVALID_CHRONOLOGY", "credentials", i, "createdAt");
    const storage = row.storage;
    if (storage !== undefined) {
      const { lastUsedAt, algorithm } = storage;
      if (
        lastUsedAt !== null &&
        (lastUsedAt > snapshot.asOf ||
          (createdAt != null && lastUsedAt < createdAt))
      )
        issue("INVALID_CHRONOLOGY", "credentials", i, "storage", "lastUsedAt");
      if ((row.alg === null) !== (algorithm === "unreadable-key"))
        issue(
          "INCOMPATIBLE_KEY_PARAMETERS",
          "credentials",
          i,
          "storage",
          "algorithm",
        );
    }
    if (
      lastAssertion !== null &&
      (lastAssertion > snapshot.asOf ||
        (createdAt != null && lastAssertion <= createdAt))
    )
      issue("INVALID_CHRONOLOGY", "credentials", i, "lastAssertion");
    if (
      lastAssertion !== null &&
      (row.state === "pendingProof" ||
        (row.state === "active" &&
          row.usable === "yes" &&
          row.persisted === false))
    )
      issue("INVALID_PROOF_STATE", "credentials", i, "lastAssertion");
    if (row.backupEligible === false && row.backupState === true)
      issue("INVALID_BACKUP_FLAGS", "credentials", i, "backupState");
    let latest: string | null = null;
    let persisted = false;
    let reachable = false;
    const earliest = earliestOrigin(row);
    checkReferences("credentials", i, row, row.credential, (record) => {
      const claim = record.claim;
      if (
        (claim !== "assert" &&
          claim !== "persist-credential" &&
          claim !== "reachable-credential") ||
        (claim !== "assert" && earliest !== null && record.at < earliest) ||
        !supports(record, row.rp, row.credential, claim) ||
        !matchesCredential(record, row)
      )
        return;
      if (claim === "persist-credential") persisted = true;
      else if (claim === "reachable-credential") reachable = true;
      else if (latest === null || record.at > latest) latest = record.at;
    });
    checkLatest("credentials", i, "lastAssertion", lastAssertion, latest);
    if (
      (row.persisted === true && !persisted) ||
      (row.usable === "yes" && !reachable)
    )
      issue("MISSING_PATH_EVIDENCE", "credentials", i, "evidence");
    if (
      row.state === "active" &&
      row.persisted !== false &&
      row.usable !== "no"
    )
      checkUnlinked(
        "credentials",
        i,
        row,
        row.credential,
        (record) =>
          typeof record.scope.environment === "string" &&
          matchesCredential(record, row) &&
          ((record.claim === "assert" && lastAssertion !== null) ||
            (isAssuranceClaim(record.claim) && record.at === lastAssertion) ||
            (record.claim === "persist-credential" && row.persisted === true) ||
            (record.claim === "reachable-credential" && row.usable === "yes")),
        earliest,
      );

    if (authority == null || authority.kind === "unknown") continue;
    if (
      authority.at > snapshot.asOf ||
      (createdAt != null && authority.at > createdAt) ||
      (lastAssertion !== null && authority.at > lastAssertion)
    )
      issue("INVALID_CHRONOLOGY", "credentials", i, "authority", "at");
    if (authority.kind === "independent") {
      const record = relations.evidence(authority.evidence);
      if (record === undefined)
        issue("UNKNOWN_EVIDENCE", "credentials", i, "authority", "evidence");
      else if (
        record.scope.rp !== row.rp ||
        record.subject !== row.credential ||
        (record.account !== undefined && record.account !== row.account)
      )
        issue(
          "EVIDENCE_SCOPE_MISMATCH",
          "credentials",
          i,
          "authority",
          "evidence",
        );
      else if (
        record.at !== authority.at ||
        !supports(record, row.rp, row.credential, "independent-authority") ||
        !matchesCredential(record, row)
      )
        issue(
          "MISSING_PATH_EVIDENCE",
          "credentials",
          i,
          "authority",
          "evidence",
        );
      else addInheritedEvidence("credentials", i, row, record);
    } else {
      const origin = relations.credential(authority.rp, authority.credential);
      if (
        authority.rp !== row.rp ||
        authority.account !== row.account ||
        origin?.account !== row.account
      ) {
        issue("INVALID_AUTHORITY", "credentials", i, "authority", "credential");
      } else {
        const earliest = earliestOrigin(origin);
        if (earliest !== null && earliest > authority.at)
          issue("INVALID_CHRONOLOGY", "credentials", i, "authority", "at");
        parents.set(scoped(row.rp, row.credential), {
          origin: scoped(origin.rp, origin.credential),
          index: i,
        });
      }
    }
  }
  // Each enrollment has at most one parent. Walk each edge once, without recursion.
  const visited = new Map<string, string>();
  for (const start of parents.keys()) {
    let current = start;
    while (!visited.has(current)) {
      visited.set(current, start);
      const edge = parents.get(current);
      if (edge === undefined) break;
      if (visited.get(edge.origin) === start) {
        issue(
          "AUTHORITY_CYCLE",
          "credentials",
          edge.index,
          "authority",
          "credential",
        );
        break;
      }
      current = edge.origin;
    }
  }

  for (const [i, row] of data.methods.entries()) {
    const { lastVerified, expiresAt } = row;
    if (lastVerified != null && lastVerified > snapshot.asOf)
      issue("INVALID_CHRONOLOGY", "methods", i, "lastVerified");
    if (lastVerified != null && expiresAt != null && expiresAt <= lastVerified)
      issue("INVALID_CHRONOLOGY", "methods", i, "expiresAt");
    const ambiguous = relations.ambiguousMethod(row.rp, row.method);
    let approved = false;
    let independent = false;
    let available = false;
    let latest: string | null = null;
    checkReferences("methods", i, row, row.method, (record) => {
      if (ambiguous && record.account === undefined) return;
      const claim = record.claim;
      if (!isMethodClaim(claim) || !supports(record, row.rp, row.method, claim))
        return;
      if (claim === "approve-method") approved = true;
      else if (claim === "independent-method") independent = true;
      else if (claim === "available-method") available = true;
      else if (latest === null || record.at > latest) latest = record.at;
    });
    checkLatest("methods", i, "lastVerified", lastVerified, latest);
    if (
      (row.status === "approved" && !approved) ||
      (row.independent === "yes" && !independent) ||
      (row.available === "yes" && !available)
    )
      issue("MISSING_PATH_EVIDENCE", "methods", i, "evidence");
    if (
      row.status !== "unavailable" &&
      row.status !== "revoked" &&
      row.available !== "no" &&
      row.independent !== "no" &&
      (expiresAt == null || expiresAt > snapshot.asOf)
    )
      checkUnlinked(
        "methods",
        i,
        row,
        row.method,
        (record) =>
          record.scope.alg !== null &&
          typeof record.scope.alg === "object" &&
          ((record.claim === "verify-method" && lastVerified != null) ||
            (isAssuranceClaim(record.claim) && record.at === lastVerified) ||
            (record.claim === "approve-method" && row.status === "approved") ||
            (record.claim === "independent-method" &&
              row.independent === "yes") ||
            (record.claim === "available-method" && row.available === "yes")),
      );
  }
  for (const [i, row] of data.sessions.entries()) {
    beforeSession?.(row, i);
    if (row.since !== null && row.since > snapshot.asOf)
      issue("INVALID_CHRONOLOGY", "sessions", i, "since");
    if (row.since !== null && row.until !== null && row.until <= row.since)
      issue("INVALID_CHRONOLOGY", "sessions", i, "until");
    if (row.authority !== null) {
      const origin = relations.credential(row.rp, row.authority);
      if (origin?.account !== row.account)
        issue("INVALID_AUTHORITY", "sessions", i, "authority");
      else {
        const earliest = earliestOrigin(origin);
        if (earliest !== null && row.since !== null && row.since < earliest)
          issue("INVALID_CHRONOLOGY", "sessions", i, "since");
        if (earliest !== null && row.until !== null && row.until <= earliest)
          issue("INVALID_CHRONOLOGY", "sessions", i, "until");
      }
    }
    checkReferences("sessions", i, row, row.account);
  }
}

export const inventory = inventoryRows.superRefine((data, ctx) => {
  checkInventory(data, (message, ...path) => {
    ctx.addIssue({ code: "custom", message, path });
  });
});

export function checkedInventoryCounts(limits?: InventoryCountLimits) {
  return {
    maxRows: jsonLimit(limits?.maxRows, defaultLimits.maxRows),
    maxAccounts: jsonLimit(limits?.maxAccounts, defaultLimits.maxAccounts),
  };
}

export function rejectInventoryIssue(code: ContractCode, path: string): never {
  if (code === "MAX_ACCOUNT_CHILDREN")
    throw new InventoryLimitError(code, path);
  throw new ContractError(code, path);
}

export function parseInventoryText(
  text: string,
  options: Parameters<typeof parseStrictJsonText>[1],
): unknown {
  try {
    return parseStrictJsonText(text, options);
  } catch (error) {
    if (error instanceof ContractError && error.code === "MAX_DEPTH")
      throw new InventoryLimitError(error.code, error.path);
    throw error;
  }
}

export function decodeInventoryText(
  text: string,
  version: string | undefined,
  options?: InventoryCountLimits & { maxDepth?: number },
): InventoryData {
  const { maxRows, maxAccounts } = checkedInventoryCounts(options);
  if (version !== undefined && version !== schemaRevision)
    throw new ContractError("UNSUPPORTED_VERSION", "/schemaVersion");
  let rows = 0;
  let badNumber: string | undefined;
  const value = parseInventoryText(text, {
    maxDepth: options?.maxDepth,
    pointer: inventoryPointer,
    beforeTopLevelArrayItem(table, index) {
      if (!isInventoryTable(table)) return;
      if (rows >= maxRows)
        throw new InventoryLimitError("MAX_ROWS", `/${table}/${index}`);
      if (table === "accounts" && index >= maxAccounts)
        throw new InventoryLimitError("MAX_ACCOUNTS", `/accounts/${index}`);
      rows++;
    },
    onUnsafeInteger(path) {
      badNumber ??= inventoryPointer(path);
    },
  });
  if (documentKind(value) !== "inventory")
    throw new ContractError("INVALID_DOCUMENT", "/kind");
  if (badNumber !== undefined)
    throw new ContractError("INVALID_NUMBER", badNumber);
  const data = validated(inventoryRows, value);
  checkInventory(data, (code, ...path) =>
    rejectInventoryIssue(code, inventoryPointer(path)),
  );
  return data;
}
