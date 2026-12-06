import type { Coverage } from "./vocabulary.ts";

type Owner = { readonly rp: string; readonly account: string };
type PathCoverage = {
  readonly credentials: Coverage;
  readonly alternatives: Coverage;
  readonly recovery: Coverage;
};

type Session = Owner & {
  readonly authority: string | null;
  readonly since: string | null;
  readonly until: string | null;
  readonly incidentExposure: string;
  readonly count: number;
  readonly evidence: readonly string[];
};

/** Only fields needed to index, order, or count validated rows. */
export interface InventoryTables {
  readonly snapshot: {
    readonly accountUniverse: number | null;
    readonly coverage: {
      readonly credentials: Coverage;
      readonly methods: Coverage;
    };
  };
  readonly accounts: readonly (Owner & {
    coverage: PathCoverage | "inherit";
  })[];
  readonly credentials: readonly (Owner & { credential: string })[];
  readonly methods: readonly (Owner & { method: string })[];
  readonly sessions: readonly Session[];
  readonly evidence: readonly { id: string }[];
}

type Bundle<T extends InventoryTables> = {
  account: T["accounts"][number];
  credentials: T["credentials"][number][];
  methods: T["methods"][number][];
  sessions: T["sessions"][number][];
  coverage: PathCoverage;
};

type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };

export type AccountGraph<T extends InventoryTables> = DeepReadonly<{
  accounts: Bundle<T>[];
  snapshot: T["snapshot"];
  evidence: T["evidence"][number][];
  observedAccounts: number;
  declaredUniverse: number | null;
  unobservedAccounts: number | null;
}>;

// Validated JSON has only plain records, arrays, and scalar leaves.
function freezeTree<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key in value) {
      freezeTree(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function ownerKey(owner: Owner): string {
  // The alias alphabet excludes the separator.
  return `${owner.rp}:${owner.account}`;
}

// Validated aliases are ASCII and timestamps are normalized UTC. Null sorts first.
function compare(a: string | null, b: string | null): number {
  if (a === b) return 0;
  return a === null || (b !== null && a < b) ? -1 : 1;
}

function compareIds(a: readonly string[], b: readonly string[]): number {
  for (const [i, id] of a.entries()) {
    const other = b[i];
    if (other === undefined) return 1;
    const order = compare(id, other);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

export function compareSessions(a: Session, b: Session): number {
  return (
    compare(a.authority, b.authority) ||
    compare(a.since, b.since) ||
    compare(a.until, b.until) ||
    compare(a.incidentExposure, b.incidentExposure) ||
    a.count - b.count ||
    compareIds(a.evidence, b.evidence)
  );
}

/** Accepts normalized, validated inventory. The caller retains ownership of its rows. */
export function buildAccountBundles<T extends InventoryTables>(
  validated: T,
): AccountGraph<T> {
  return takeAccountBundles(structuredClone(validated));
}

/** Takes exclusive ownership of fresh, unfrozen rows from a validated decode. */
export function takeAccountBundles<T extends InventoryTables>(
  owned: T,
): AccountGraph<T> {
  const owners = new Map<string, Bundle<T>>();
  const accounts: Bundle<T>[] = [];
  const inherited = {
    credentials: owned.snapshot.coverage.credentials,
    alternatives: owned.snapshot.coverage.methods,
    recovery: owned.snapshot.coverage.methods,
  };
  for (const account of owned.accounts) {
    const bundle: Bundle<T> = {
      account,
      credentials: [],
      methods: [],
      sessions: [],
      coverage: account.coverage === "inherit" ? inherited : account.coverage,
    };
    owners.set(ownerKey(account), bundle);
    accounts.push(bundle);
  }

  function owner(row: Owner): Bundle<T> {
    const bundle = owners.get(ownerKey(row));
    if (!bundle) throw new Error("Missing account in validated inventory");
    return bundle;
  }
  for (const row of owned.credentials) owner(row).credentials.push(row);
  for (const row of owned.methods) owner(row).methods.push(row);
  for (const row of owned.sessions) owner(row).sessions.push(row);

  accounts.sort(
    (a, b) =>
      compare(a.account.rp, b.account.rp) ||
      compare(a.account.account, b.account.account),
  );
  for (const bundle of accounts) {
    bundle.credentials.sort((a, b) => compare(a.credential, b.credential));
    bundle.methods.sort((a, b) => compare(a.method, b.method));
    bundle.sessions.sort(compareSessions);
  }
  const declaredUniverse = owned.snapshot.accountUniverse;
  return freezeTree({
    accounts,
    snapshot: owned.snapshot,
    evidence: owned.evidence.toSorted((a, b) => compare(a.id, b.id)),
    observedAccounts: accounts.length,
    declaredUniverse,
    unobservedAccounts:
      declaredUniverse === null ? null : declaredUniverse - accounts.length,
  });
}

type KeyParameter = number | null | { readonly state: "not-applicable" };
/** Match the recorded dimensions without filling in unrecorded row metadata. */
export function matchesCredential(
  record: {
    readonly claim: string;
    readonly scope: {
      readonly alg: KeyParameter;
      readonly environment:
        string | null | { readonly state: "not-applicable" };
    };
  },
  row: {
    readonly alg: number | null;
    readonly environment?: string | null | undefined;
  },
): boolean {
  const { alg, environment } = record.scope;
  if (
    (record.claim === "assert" || record.claim === "reachable-credential") &&
    ((alg !== null && typeof alg !== "number") ||
      (environment !== null && typeof environment !== "string"))
  )
    return false;
  return (
    (row.alg === null || row.alg === alg) &&
    (row.environment == null || row.environment === environment)
  );
}

export interface CredentialFactInput {
  readonly alg: number | null;
  readonly keyType?: KeyParameter | undefined;
  readonly curve?: KeyParameter | undefined;
  readonly state: string;
  readonly lastAssertion: string | null;
  readonly usable: string;
}

export type CredentialFactReason =
  | "MISSING_ALGORITHM"
  | "UNKNOWN_KEY_TYPE"
  | "UNKNOWN_CURVE"
  | "PENDING_PROOF"
  | "MISSING_ASSERTION"
  | "STALE_ASSERTION"
  | "UNKNOWN_REACHABILITY";

/** Describes recorded facts, not trust. Supply validated UTC times. Fresh age is in [0, maxAgeMs). */
export function credentialFacts(
  credential: CredentialFactInput,
  asOf: string,
  maxAgeMs: number,
): readonly CredentialFactReason[] {
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) {
    throw new RangeError("Invalid assertion age limit");
  }
  const reasons: CredentialFactReason[] = [];
  if (credential.alg === null) reasons.push("MISSING_ALGORITHM");
  if (credential.keyType == null) reasons.push("UNKNOWN_KEY_TYPE");
  if (credential.curve == null) reasons.push("UNKNOWN_CURVE");
  if (credential.state === "pendingProof") reasons.push("PENDING_PROOF");
  if (credential.lastAssertion === null) {
    reasons.push("MISSING_ASSERTION");
  } else {
    const age = Date.parse(asOf) - Date.parse(credential.lastAssertion);
    if (!Number.isFinite(age) || age < 0) {
      throw new RangeError("Invalid assertion age at observation time");
    }
    if (age >= maxAgeMs) reasons.push("STALE_ASSERTION");
  }
  if (credential.usable === "unknown") reasons.push("UNKNOWN_REACHABILITY");
  return Object.freeze(reasons);
}
