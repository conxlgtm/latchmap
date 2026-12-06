import {
  credentialPolicyKey,
  type AccountBundle,
  type Credential,
  type Evidence,
  type Method,
} from "@latchmap/auditor/account-view";
import {
  sameCapabilityClaim,
  sameCapabilityScope,
  type CapabilityEntry,
  type CapabilityKey,
  type CapabilityPeer,
} from "@latchmap/core/capabilities";
import type {
  PolicyAssurance,
  PolicyLineage,
  PolicyKey,
  PolicySubject,
} from "@latchmap/core/policy-types";
import type {
  Candidate,
  DeviceContext,
  ReplacementCredential,
  ReplacementState,
} from "@latchmap/core/replacement-types";
import type { PopulationBundle } from "./generate.ts";
import { childBudget } from "./simulation-plan.ts";

type Profile = PopulationBundle["account"];
type Scope = Evidence["scope"];
const curveIds: Readonly<Partial<Record<string, number>>> = {
  "P-256": 1,
  "P-384": 2,
  "P-521": 3,
  Ed25519: 6,
  Ed448: 7,
};

function keyFromCapability(alg: number, key: CapabilityKey): PolicyKey | null {
  if (key.type === "other") return null;
  if (key.type === "RSA")
    return {
      alg,
      type: key.type,
      curve: null,
      modulusBits: key.modulusBits,
      exponent: key.exponent,
    };
  return {
    alg,
    type: key.type,
    curve: key.curve,
    modulusBits: null,
    exponent: null,
  };
}

function isProfile(path: CapabilityPeer, account: Profile): boolean {
  const { scope, lane } = path;
  return (
    lane !== "server-only" &&
    lane !== "storage-only" &&
    account.environment !== null &&
    scope.environment === account.environment &&
    account.deviceProfile !== null &&
    scope.authenticator === account.deviceProfile &&
    scope.assertionMode === "allowlisted"
  );
}

function active(
  entry: CapabilityEntry,
  at: string,
  rows: readonly CapabilityEntry[],
): boolean {
  return (
    entry.at <= at &&
    (entry.expiresAt === null || entry.expiresAt > at) &&
    !rows.some(
      (other) =>
        other.supersedes?.id === entry.id &&
        other.at > entry.at &&
        other.at <= at &&
        sameCapabilityClaim(entry, other),
    )
  );
}

function availableTemplate(
  entry: CapabilityEntry,
  at: string,
  rows: readonly CapabilityEntry[],
): boolean {
  return (
    entry.outcome === "positive" &&
    active(entry, at, rows) &&
    !rows.some(
      (other) =>
        other.outcome === "negative" &&
        sameCapabilityClaim(entry, other) &&
        active(other, at, rows),
    )
  );
}

function exactCapabilityKey(key: PolicyKey, path: CapabilityPeer): boolean {
  const template = path.key;
  return (
    path.alg === key.alg &&
    template !== null &&
    template.type === key.type &&
    (template.type === "RSA"
      ? template.modulusBits === key.modulusBits &&
        template.exponent === key.exponent
      : template.type !== "other" && template.curve === key.curve)
  );
}

function* knownPaths(
  rows: readonly CapabilityEntry[],
  account: Profile,
  key: PolicyKey | null,
  at: string,
) {
  if (key?.alg == null) return;
  for (const row of rows) {
    const primary = exactCapabilityKey(key, row) && isProfile(row, account);
    const peer =
      row.peer !== null &&
      exactCapabilityKey(key, row.peer) &&
      isProfile(row.peer, account)
        ? row.peer
        : null;
    if ((!primary && peer === null) || !availableTemplate(row, at, rows))
      continue;
    if (primary) yield row;
    if (peer !== null) yield peer;
  }
}

function device(path: CapabilityPeer, profile: Profile): DeviceContext {
  return {
    lane: path.lane,
    scope: path.scope,
    failureDomain: profile.deviceProfile,
  };
}

export function deviceFor(
  rows: readonly CapabilityEntry[],
  account: Profile,
  key: PolicyKey,
  at: string,
): DeviceContext | null {
  for (const path of knownPaths(rows, account, key, at))
    return device(path, account);
  return null;
}

export function authorityPresent(
  rows: readonly CapabilityEntry[],
  account: Profile,
  row: ReplacementCredential,
  at: string,
): boolean {
  if (!row.device) return false;
  for (const path of knownPaths(rows, account, row.key, at)) {
    if (
      path.lane === row.device.lane &&
      sameCapabilityScope(path.scope, row.device.scope)
    )
      return true;
  }
  return false;
}

export function* candidateKeys(
  rows: readonly CapabilityEntry[],
  account: Profile,
  alg: number,
  at: string,
) {
  for (const row of rows) {
    if (
      row.alg !== alg ||
      row.key === null ||
      !isProfile(row, account) ||
      !availableTemplate(row, at, rows)
    )
      continue;
    const key = keyFromCapability(alg, row.key);
    if (key !== null) yield { key, device: device(row, account) };
  }
}

export function candidatePresent(
  rows: readonly CapabilityEntry[],
  account: Profile,
  candidate: Candidate,
  at: string,
) {
  if (candidate.key.alg === null) return false;
  for (const { key, device } of candidateKeys(
    rows,
    account,
    candidate.key.alg,
    at,
  )) {
    const expected = candidate.key;
    if (
      key.type === expected.type &&
      key.curve === expected.curve &&
      key.modulusBits === expected.modulusBits &&
      key.exponent === expected.exponent &&
      device.lane === candidate.device.lane &&
      sameCapabilityScope(device.scope, candidate.device.scope)
    )
      return true;
  }
  return false;
}

function lineageFor(
  row: Credential,
  credentials: readonly Credential[],
  evidence: ReadonlyMap<string, Evidence>,
): PolicyLineage {
  const scope = { rp: row.rp, account: row.account, subject: row.credential };
  const links: PolicyLineage["links"][number][] = [];
  let current = row;
  while (current.authority?.kind === "credential") {
    const origin = current.authority;
    if (
      origin.rp !== row.rp ||
      origin.account !== row.account ||
      origin.credential === row.credential ||
      links.some((link) => link.subject === origin.credential)
    )
      return { ...scope, complete: false, links };
    const ancestor = credentials.find(
      (candidate) =>
        candidate.credential === origin.credential &&
        candidate.rp === row.rp &&
        candidate.account === row.account,
    );
    links.push({
      ...scope,
      subject: origin.credential,
      key: ancestor ? credentialPolicyKey(ancestor) : null,
      at: origin.at,
    });
    if (!ancestor) return { ...scope, complete: false, links };
    current = ancestor;
  }
  const origin = current.authority;
  const proof =
    origin?.kind === "independent" ? evidence.get(origin.evidence) : undefined;
  const complete =
    origin?.kind === "independent" &&
    proof?.claim === "independent-authority" &&
    (proof.class === "observed" || proof.class === "imported-account-fact") &&
    proof.outcome === "positive" &&
    proof.subject === current.credential &&
    proof.account === row.account &&
    proof.scope.rp === row.rp &&
    typeof current.environment === "string" &&
    proof.scope.environment === current.environment &&
    current.alg !== null &&
    proof.scope.alg === current.alg &&
    proof.at === origin.at;
  return { ...scope, complete, links };
}

function baselineRow(
  data: PopulationBundle,
  row: Credential,
  evidence: ReadonlyMap<string, Evidence>,
  rows: readonly CapabilityEntry[],
  at: string,
): ReplacementCredential {
  const scope = { rp: row.rp, account: row.account, subject: row.credential };
  function find(claim: string, match: (record: Evidence) => boolean) {
    for (const id of row.evidence) {
      const record = evidence.get(id);
      if (
        record?.claim === claim &&
        record.subject === row.credential &&
        record.account === row.account &&
        record.scope.rp === row.rp &&
        record.scope.alg === row.alg &&
        record.scope.environment === (row.environment ?? null) &&
        match(record)
      )
        return record;
    }
    return undefined;
  }
  const persistedAt =
    find("persist-credential", (record) => record.outcome === "positive")?.at ??
    null;
  const witness = find(
    "assert",
    (record) =>
      record.outcome === "positive" && record.at === row.lastAssertion,
  );
  function companion(claim: string) {
    if (!witness) return null;
    const record = find(
      claim,
      (item) =>
        item.at === witness.at &&
        item.artifactDigest === witness.artifactDigest,
    );
    return record?.outcome === "positive"
      ? true
      : record?.outcome === "negative"
        ? false
        : null;
  }
  const independent =
    row.authority?.kind === "credential"
      ? null
      : companion("independent-authority");
  const key = credentialPolicyKey(row);
  const environment = row.environment ?? null;
  return {
    ...scope,
    key,
    keyIdentity: persistedAt === null ? null : row.credential,
    persistedAt,
    lifecycle: row.state === "quarantined" ? "unknown" : row.state,
    usable: row.usable,
    contexts: environment === null ? null : [environment],
    device: deviceFor(rows, data.account, key, at),
    assurance: {
      ...scope,
      at: witness?.at ?? null,
      uv: companion("user-verification"),
      phishingResistant: companion("phishing-resistance"),
      approved: null,
      independent,
    },
    authority: lineageFor(row, data.credentials, evidence),
  };
}

export function makeAccount(
  data: PopulationBundle,
  rows: readonly CapabilityEntry[],
  asOf: string,
  scenarioDigest: string,
) {
  const { account } = data;
  const credentials: Credential[] = data.credentials.slice();
  const methods: Method[] = data.methods.slice();
  const evidence = new Map<string, Evidence>(
    data.evidence.map((row) => [row.id, row]),
  );
  const bundle: AccountBundle = {
    account,
    credentials,
    methods,
    sessions: [],
    coverage: account.coverage,
  };
  let state: ReplacementState = {
    rp: account.rp,
    account: account.account,
    profile: account.assurance,
    cohort: account.cohort,
    mode: "model",
    asOf,
    version: 0,
    requiredContexts: account.environment === null ? [] : [account.environment],
    credentials: credentials.map((row) =>
      baselineRow(data, row, evidence, rows, asOf),
    ),
    attempts: [],
    receipts: [],
    usedTokens: [],
  };
  let nextWitness = 0;
  function record(
    subject: string,
    scope: Scope,
    at: string,
    claim: string,
    positive = true,
  ): string {
    childBudget(credentials.length + methods.length + evidence.size + 1);
    let id: string;
    do id = `sim-e-${nextWitness++}`;
    while (evidence.has(id));
    evidence.set(id, {
      id,
      claim,
      subject,
      at,
      scope,
      source: "synthetic-scenario",
      account: account.account,
      class: "modeled-outcome",
      subtype: null,
      expiresAt: null,
      outcome: positive ? "positive" : "negative",
      artifactDigest: scenarioDigest,
    });
    return id;
  }
  function assertion(ids: string[], scope: Scope, fact: PolicyAssurance) {
    if (fact.at === null) throw new TypeError("SIMULATION_PROOF_TIME_MISSING");
    ids.push(record(fact.subject, scope, fact.at, "assert"));
    if (fact.uv !== null)
      ids.push(
        record(fact.subject, scope, fact.at, "user-verification", fact.uv),
      );
    if (fact.phishingResistant !== null)
      ids.push(
        record(
          fact.subject,
          scope,
          fact.at,
          "phishing-resistance",
          fact.phishingResistant,
        ),
      );
  }
  function patchCredential(
    subject: string,
    update: (old: Credential) => Credential,
  ) {
    const index = credentials.findIndex((row) => row.credential === subject);
    const row = credentials[index];
    if (row === undefined) throw new TypeError("SIMULATION_CREDENTIAL_MISSING");
    credentials[index] = update(row);
  }
  function storePending(
    candidate: Candidate,
    committedAt: string,
    source: PolicySubject,
  ) {
    const environment = account.environment;
    const alg = candidate.key.alg;
    const proofScope = { rp: account.rp, environment, alg };
    childBudget(credentials.length + methods.length + evidence.size + 2);
    credentials.push({
      rp: account.rp,
      account: account.account,
      credential: candidate.subject,
      alg,
      environment,
      keyType:
        candidate.key.type === "RSA" ? 3 : candidate.key.type === "OKP" ? 1 : 2,
      curve:
        candidate.key.curve === null
          ? { state: "not-applicable" }
          : (curveIds[candidate.key.curve] ?? null),
      state: "pendingProof",
      persisted: true,
      usable: "unknown",
      createdAt: committedAt,
      lastAssertion: null,
      evidence: [
        record(
          candidate.subject,
          proofScope,
          committedAt,
          "persist-credential",
        ),
      ],
      authority: {
        kind: "credential",
        rp: source.rp,
        account: source.account,
        credential: source.subject,
        at: committedAt,
      },
    });
  }
  function activate(fact: PolicyAssurance) {
    patchCredential(fact.subject, (row) => {
      const scope = {
        rp: row.rp,
        alg: row.alg,
        environment: row.environment ?? null,
      };
      const ids = row.evidence.slice();
      assertion(ids, scope, fact);
      if (fact.at === null)
        throw new TypeError("SIMULATION_PROOF_TIME_MISSING");
      ids.push(record(fact.subject, scope, fact.at, "reachable-credential"));
      return {
        ...row,
        state: "active",
        usable: "yes",
        lastAssertion: fact.at,
        evidence: ids,
      };
    });
  }
  function refresh(
    source: ReplacementCredential,
    at: string,
    activeCapabilities: readonly CapabilityEntry[],
  ) {
    const assurance = { ...source.assurance, at };
    const row = {
      ...source,
      assurance,
      device:
        source.key === null
          ? null
          : deviceFor(activeCapabilities, account, source.key, at),
    };
    state = {
      ...state,
      asOf: at,
      credentials: state.credentials.map((entry) =>
        entry.subject === row.subject ? row : entry,
      ),
    };
    patchCredential(row.subject, (old) => {
      const ids = old.evidence.slice();
      assertion(
        ids,
        { rp: old.rp, alg: old.alg, environment: old.environment ?? null },
        assurance,
      );
      return { ...old, lastAssertion: at, evidence: ids };
    });
    return row;
  }
  function addDirectAlternative() {
    if (account.environment === null) return;
    const scope: Scope = {
      rp: account.rp,
      environment: account.environment,
      alg: { state: "not-applicable" },
    };
    const subject = "sim-direct";
    childBudget(credentials.length + methods.length + evidence.size + 7);
    const ids = [
      "approve-method",
      "independent-method",
      "available-method",
      "verify-method",
      "user-verification",
      "phishing-resistance",
    ].map((claim) => record(subject, scope, asOf, claim));
    methods.push({
      rp: account.rp,
      account: account.account,
      method: subject,
      kind: "direct",
      status: "approved",
      independent: "yes",
      assurance: account.assurance,
      lastVerified: asOf,
      available: "yes",
      algorithms: [],
      factors: [],
      evidence: ids,
    } satisfies Method);
  }
  return {
    bundle,
    evidence,
    get state() {
      return state;
    },
    set state(next: ReplacementState) {
      state = next;
    },
    storePending,
    activate,
    refresh,
    addDirectAlternative,
    retire(subject: string) {
      patchCredential(subject, (row) => ({ ...row, state: "retired" }));
    },
    get pendingProof() {
      return credentials.reduce(
        (count, row) => count + Number(row.state === "pendingProof"),
        0,
      );
    },
  };
}

export type ModelAccount = ReturnType<typeof makeAccount>;
