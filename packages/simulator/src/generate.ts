import {
  populationSize,
  type PopulationCredential,
  type PopulationDefinition,
  type PopulationMethod,
  type PopulationSession,
  type PopulationStratum,
} from "@latchmap/core/population";
import type { Coverage } from "@latchmap/core/vocabulary";

type Owner = { rp: string; account: string };
type NotApplicable = { state: "not-applicable" };
type Account = Owner &
  Pick<
    PopulationStratum,
    "activity" | "assurance" | "coverage" | "environment" | "lastActivity"
  > & {
    cohort: string;
    criticality?: string | null;
    deviceProfile: string | null;
  };
type CredentialAuthority =
  | (Owner & { kind: "credential"; credential: string; at: string })
  | { kind: "independent"; evidence: string; at: string };
type Credential = Owner &
  Omit<
    PopulationCredential,
    | "id"
    | "persistedAt"
    | "userVerified"
    | "phishingResistant"
    | "independentAuthority"
    | "authority"
  > & {
    credential: string;
    evidence: string[];
    environment: string | null;
    authority?: CredentialAuthority;
  };
type Method = Owner &
  Omit<
    PopulationMethod,
    "id" | "userVerified" | "phishingResistant" | "algorithms" | "factors"
  > & {
    method: string;
    evidence: string[];
    algorithms: number[] | null;
    factors: string[] | null;
  };
type Session = Owner &
  Pick<PopulationSession, "authority" | "count" | "since" | "until"> & {
    incidentExposure: "unknown";
    evidence: string[];
  };
type Claim =
  | "persist-credential"
  | "reachable-credential"
  | "assert"
  | "independent-authority"
  | "approve-method"
  | "independent-method"
  | "available-method"
  | "verify-method"
  | "user-verification"
  | "phishing-resistance";
type Witness = {
  claim: Claim;
  at: string;
  outcome: "positive" | "negative";
  artifactDigest: string | null;
};
type Evidence = Witness & {
  account: string;
  id: string;
  subject: string;
  class: "imported-account-fact";
  subtype: null;
  source: "synthetic";
  scope: {
    rp: string;
    alg: number | null | NotApplicable;
    environment: string | null;
  };
  expiresAt: null;
  confidence: "high";
  rationale: string;
};

export interface PopulationBundle {
  account: Account;
  credentials: Credential[];
  methods: Method[];
  evidence: Evidence[];
  sessions: Session[];
  sessionsKnown: boolean;
  operationalGroup: string | null;
}

export type PopulationRecord =
  | { table: "accounts"; row: Account }
  | { table: "credentials"; row: Credential }
  | { table: "methods"; row: Method }
  | { table: "evidence"; row: Evidence }
  | { table: "sessions"; row: Session };

type Projection = PopulationRecord["table"] | "all";

function combinedCoverage(
  seenComplete: boolean,
  seenUnknown: boolean,
  seenPartial: boolean,
): Coverage {
  if (seenPartial || (seenComplete && seenUnknown)) return "partial";
  return seenUnknown ? "unknown" : "complete";
}

export function populationSnapshot(definition: PopulationDefinition) {
  populationSize(definition);
  let credentialComplete = false;
  let credentialPartial = false;
  let credentialUnknown = false;
  let methodComplete = false;
  let methodPartial = false;
  let methodUnknown = false;
  let sessionComplete = false;
  let sessionUnknown = definition.strata.length === 0;
  for (const { coverage, sessions } of definition.strata) {
    sessionComplete ||= sessions !== undefined;
    sessionUnknown ||= sessions === undefined;
    credentialComplete ||= coverage.credentials === "complete";
    credentialPartial ||= coverage.credentials === "partial";
    credentialUnknown ||= coverage.credentials === "unknown";
    methodComplete ||=
      coverage.alternatives === "complete" || coverage.recovery === "complete";
    methodPartial ||=
      coverage.alternatives === "partial" || coverage.recovery === "partial";
    methodUnknown ||=
      coverage.alternatives === "unknown" || coverage.recovery === "unknown";
  }
  return {
    asOf: definition.asOf,
    scope: [definition.rp],
    sourceClass: "synthetic" as const,
    accountUniverse: definition.accountTotal,
    coverage: {
      accounts: "complete" as const,
      credentials: combinedCoverage(
        credentialComplete,
        credentialUnknown,
        credentialPartial,
      ),
      methods: combinedCoverage(methodComplete, methodUnknown, methodPartial),
      evidence: "complete" as const,
      sessions: combinedCoverage(sessionComplete, sessionUnknown, false),
    },
    mappingRevision: "synthetic-1",
    aliasNamespace: definition.aliasNamespace,
  };
}

function byId(a: { readonly id: string }, b: { readonly id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareNullable(a: string | null, b: string | null) {
  if (a === b) return 0;
  return a === null || (b !== null && a < b) ? -1 : 1;
}

function compareSessions(a: SessionPlan, b: SessionPlan) {
  return (
    compareNullable(a.authority, b.authority) ||
    compareNullable(a.since, b.since) ||
    compareNullable(a.until, b.until) ||
    a.count - b.count
  );
}

function credentialSuffix(index: number) {
  return `-c${String(index).padStart(4, "0")}`;
}

// The length prefix keeps each stratum contiguous in ASCII order, including prefix IDs.
function stratumOrder(definition: PopulationDefinition) {
  return definition.strata.toSorted(
    (a, b) => a.id.length - b.id.length || byId(a, b),
  );
}

type CredentialPlan = {
  suffix: string;
  body: Omit<Credential, keyof Owner | "credential" | "evidence" | "authority">;
  authority:
    | { kind: "credential"; suffix: string; at: string }
    | { kind: "independent"; evidenceIndex: number; at: string }
    | undefined;
  witnesses: Witness[];
};
type MethodPlan = {
  suffix: string;
  body: Omit<Method, keyof Owner | "method" | "evidence">;
  witnesses: Witness[];
};

type SessionPlan = Pick<Session, "authority" | "count" | "since" | "until">;
type PathPlans = {
  credentials: CredentialPlan[];
  methods: MethodPlan[];
  sessions: SessionPlan[];
};

function pathPlans(
  asOf: string,
  group: PopulationStratum,
  projection: Projection,
  digest: string,
): PathPlans {
  function proof(
    witnesses: Witness[],
    row: PopulationCredential | PopulationMethod,
    claim: "assert" | "verify-method",
    at: string,
  ) {
    // The digest identifies the authored population, not a captured artifact.
    witnesses.push({ claim, at, outcome: "positive", artifactDigest: digest });
    if (row.userVerified !== null) {
      witnesses.push({
        claim: "user-verification",
        at,
        outcome: row.userVerified ? "positive" : "negative",
        artifactDigest: digest,
      });
    }
    if (row.phishingResistant !== null) {
      witnesses.push({
        claim: "phishing-resistance",
        at,
        outcome: row.phishingResistant ? "positive" : "negative",
        artifactDigest: digest,
      });
    }
  }
  const credentials: CredentialPlan[] = [];
  const methods: MethodPlan[] = [];
  const all = projection === "all";
  const credentialRows = all || projection === "credentials";
  const includeCredentials = credentialRows || projection === "evidence";
  const sessionTemplates =
    all || projection === "sessions" ? group.sessions : undefined;
  const bindSessions = sessionTemplates?.some((row) => row.authority !== null);
  const bindCredentials =
    credentialRows &&
    group.credentials.some((row) => row.authority?.kind === "credential");
  const credentialTemplates =
    includeCredentials || bindSessions ? group.credentials.toSorted(byId) : [];
  let credentialIndices: Map<string, number> | undefined;
  if (bindSessions || bindCredentials) {
    credentialIndices = new Map();
    for (const [i, { id }] of credentialTemplates.entries()) {
      credentialIndices.set(id, i);
    }
  }
  function boundSuffix(id: string) {
    const index = credentialIndices?.get(id);
    if (index === undefined) {
      throw new Error("Unknown synthetic credential template");
    }
    return credentialSuffix(index);
  }
  if (includeCredentials) {
    for (const [i, row] of credentialTemplates.entries()) {
      const witnesses: Witness[] = [];
      const { persistedAt } = row;
      if (persistedAt !== null) {
        witnesses.push({
          claim: "persist-credential",
          at: persistedAt,
          outcome: "positive",
          artifactDigest: null,
        });
      }
      if (row.usable === "yes") {
        witnesses.push({
          claim: "reachable-credential",
          at: asOf,
          outcome: "positive",
          artifactDigest: null,
        });
      }
      if (row.lastAssertion !== null) {
        proof(witnesses, row, "assert", row.lastAssertion);
        if (row.independentAuthority != null)
          witnesses.push({
            claim: "independent-authority",
            at: row.lastAssertion,
            outcome: row.independentAuthority ? "positive" : "negative",
            artifactDigest: digest,
          });
      }
      let authority: CredentialPlan["authority"];
      const origin = row.authority;
      if (origin?.kind === "independent") {
        if (credentialRows) {
          authority = {
            kind: "independent",
            evidenceIndex: witnesses.length,
            at: origin.at,
          };
        }
        witnesses.push({
          claim: "independent-authority",
          at: origin.at,
          outcome: "positive",
          artifactDigest: digest,
        });
      } else if (origin?.kind === "credential" && credentialRows) {
        authority = {
          kind: "credential",
          suffix: boundSuffix(origin.credential),
          at: origin.at,
        };
      }
      if (projection === "evidence" && witnesses.length === 0) continue;
      credentials.push({
        suffix: credentialSuffix(i),
        authority,
        body: {
          alg: row.alg,
          keyType: row.keyType,
          curve: row.curve,
          state: row.state,
          persisted: row.persisted,
          usable: row.usable,
          createdAt: row.createdAt,
          lastAssertion: row.lastAssertion,
          assurance: row.assurance,
          environment: group.environment,
        },
        witnesses,
      });
    }
  }
  if (all || projection === "methods" || projection === "evidence") {
    for (const [i, row] of group.methods.toSorted(byId).entries()) {
      const witnesses: Witness[] = [];
      if (row.status === "approved") {
        witnesses.push({
          claim: "approve-method",
          at: asOf,
          outcome: "positive",
          artifactDigest: null,
        });
      }
      if (row.independent === "yes") {
        witnesses.push({
          claim: "independent-method",
          at: asOf,
          outcome: "positive",
          artifactDigest: null,
        });
      }
      if (row.available === "yes") {
        witnesses.push({
          claim: "available-method",
          at: asOf,
          outcome: "positive",
          artifactDigest: null,
        });
      }
      if (row.lastVerified !== null)
        proof(witnesses, row, "verify-method", row.lastVerified);
      if (projection === "evidence" && witnesses.length === 0) continue;
      methods.push({
        suffix: `-m${String(i).padStart(4, "0")}`,
        body: {
          kind: row.kind,
          status: row.status,
          assurance: row.assurance,
          independent: row.independent,
          available: row.available,
          lastVerified: row.lastVerified,
          expiresAt: row.expiresAt,
          dependencyGroup: row.dependencyGroup,
          algorithms: row.algorithms?.toSorted((a, b) => a - b) ?? null,
          factors: row.factors?.toSorted() ?? null,
        },
        witnesses,
      });
    }
  }
  const sessions =
    sessionTemplates
      ?.map(({ authority, count, since, until }) => ({
        authority: authority === null ? null : boundSuffix(authority),
        count,
        since,
        until,
      }))
      .sort(compareSessions) ?? [];
  return { credentials, methods, sessions };
}

function* evidenceRows(
  owner: Owner,
  subject: string,
  environment: string | null,
  alg: Evidence["scope"]["alg"],
  witnesses: readonly Witness[],
): IterableIterator<PopulationRecord> {
  for (const [i, witness] of witnesses.entries()) {
    yield {
      table: "evidence",
      row: {
        ...witness,
        account: owner.account,
        id: `e-${subject}-${i}`,
        subject,
        class: "imported-account-fact",
        subtype: null,
        source: "synthetic",
        scope: {
          rp: owner.rp,
          alg: typeof alg === "object" && alg !== null ? { ...alg } : alg,
          environment,
        },
        expiresAt: null,
        confidence: "high",
        rationale: "Authored synthetic model input.",
      },
    };
  }
}

function* accountRecords(
  owner: Owner,
  group: PopulationStratum,
  plans: PathPlans,
  projection: Projection,
): Generator<PopulationRecord, void> {
  const all = projection === "all";
  if (all || projection === "accounts") {
    const row: Account = {
      ...owner,
      assurance: group.assurance,
      coverage: { ...group.coverage },
      cohort: group.id,
      activity: group.activity,
      deviceProfile: group.device,
      environment: group.environment,
      lastActivity: group.lastActivity,
    };
    if (group.criticality !== undefined) row.criticality = group.criticality;
    yield { table: "accounts", row };
  }
  for (const plan of plans.credentials) {
    const credential = `${owner.account}${plan.suffix}`;
    if (all || projection === "credentials") {
      const { keyType, curve } = plan.body;
      const row: Credential = {
        ...plan.body,
        ...owner,
        credential,
        keyType:
          typeof keyType === "object" && keyType !== null
            ? { ...keyType }
            : keyType,
        curve:
          typeof curve === "object" && curve !== null ? { ...curve } : curve,
        evidence: plan.witnesses.map((_, i) => `e-${credential}-${i}`),
      };
      const { authority } = plan;
      if (authority !== undefined) {
        row.authority =
          authority.kind === "credential"
            ? {
                ...owner,
                kind: "credential",
                credential: `${owner.account}${authority.suffix}`,
                at: authority.at,
              }
            : {
                kind: "independent",
                evidence: `e-${credential}-${authority.evidenceIndex}`,
                at: authority.at,
              };
      }
      yield { table: "credentials", row };
    }
    if (all || projection === "evidence") {
      yield* evidenceRows(
        owner,
        credential,
        group.environment,
        plan.body.alg,
        plan.witnesses,
      );
    }
  }
  for (const plan of plans.methods) {
    const method = `${owner.account}${plan.suffix}`;
    if (all || projection === "methods") {
      const { algorithms, factors } = plan.body;
      yield {
        table: "methods",
        row: {
          ...plan.body,
          ...owner,
          method,
          algorithms: algorithms?.slice() ?? null,
          factors: factors?.slice() ?? null,
          evidence: plan.witnesses.map((_, i) => `e-${method}-${i}`),
        },
      };
    }
    if (all || projection === "evidence") {
      yield* evidenceRows(
        owner,
        method,
        group.environment,
        { state: "not-applicable" },
        plan.witnesses,
      );
    }
  }
  for (const { authority, count, since, until } of plans.sessions) {
    yield {
      table: "sessions",
      row: {
        ...owner,
        authority: authority === null ? null : `${owner.account}${authority}`,
        count,
        since,
        until,
        incidentExposure: "unknown",
        evidence: [],
      },
    };
  }
}

function* groups(
  definition: PopulationDefinition,
  strata: readonly PopulationStratum[],
  projection: Projection,
  digest: string,
) {
  for (const group of strata) {
    const plans = pathPlans(definition.asOf, group, projection, digest);
    if (
      projection !== "accounts" &&
      projection !== "all" &&
      !plans.credentials.length &&
      !plans.methods.length &&
      !plans.sessions.length
    )
      continue;
    yield {
      group,
      rows: groupRecords(definition, group, plans, projection),
    };
  }
}

function* groupRecords(
  definition: PopulationDefinition,
  group: PopulationStratum,
  plans: PathPlans,
  projection: Projection,
) {
  const { rp } = definition;
  if (definition.identity === "decimal-ordinal") {
    for (const account of decimalAliases(group.count))
      yield accountRecords({ rp, account }, group, plans, projection);
    return;
  }
  const prefix = `a${String(group.id.length).padStart(2, "0")}-${group.id}-`;
  for (let i = 0; i < group.count; i++) {
    const account = `${prefix}${String(i).padStart(7, "0")}`;
    yield accountRecords({ rp, account }, group, plans, projection);
  }
}

// Visit decimal prefixes in byte order without staging or sorting account IDs.
function* decimalAliases(count: number) {
  if (count > 0) yield "0";
  let ordinal = 1;
  while (ordinal < count) {
    yield String(ordinal);
    if (ordinal * 10 < count) ordinal *= 10;
    else {
      while (ordinal > 0 && (ordinal % 10 === 9 || ordinal + 1 >= count))
        ordinal = Math.floor(ordinal / 10);
      if (ordinal === 0) return;
      ordinal++;
    }
  }
}

function checkPopulation(definition: PopulationDefinition, digest: string) {
  populationSize(definition);
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new TypeError("Expected the normalized synthetic population digest");
  }
}

export function generatePopulation(
  definition: PopulationDefinition,
  populationDigest: string,
): IterableIterator<PopulationBundle> {
  checkPopulation(definition, populationDigest);
  const strata = stratumOrder(definition);
  return bundles();

  function* bundles() {
    for (const { group, rows } of groups(
      definition,
      strata,
      "all",
      populationDigest,
    )) {
      for (const accountRows of rows) {
        const first = accountRows.next();
        if (first.done || first.value.table !== "accounts") {
          throw new Error("Missing synthetic account row");
        }
        const bundle: PopulationBundle = {
          account: first.value.row,
          credentials: [],
          methods: [],
          evidence: [],
          sessions: [],
          sessionsKnown: group.sessions !== undefined,
          operationalGroup: group.operationalGroup ?? null,
        };
        for (const record of accountRows) {
          if (record.table === "credentials") {
            bundle.credentials.push(record.row);
          } else if (record.table === "methods")
            bundle.methods.push(record.row);
          else if (record.table === "evidence")
            bundle.evidence.push(record.row);
          else if (record.table === "sessions")
            bundle.sessions.push(record.row);
        }
        yield bundle;
      }
    }
  }
}

export function populationRecords(
  definition: PopulationDefinition,
  populationDigest: string,
): IterableIterator<PopulationRecord> {
  checkPopulation(definition, populationDigest);
  const strata = stratumOrder(definition);
  return records();

  function* records() {
    for (const table of [
      "accounts",
      "credentials",
      "methods",
      "evidence",
      "sessions",
    ] as const) {
      for (const { rows } of groups(
        definition,
        strata,
        table,
        populationDigest,
      ))
        for (const accountRows of rows) yield* accountRows;
    }
  }
}
