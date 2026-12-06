import type {
  CapabilityEntry,
  CapabilityScope,
  Lane,
} from "@latchmap/core/capabilities";
import type {
  PolicyAssurance,
  PolicyDocument,
  PolicyKey,
  PolicyRevision,
} from "@latchmap/core/policy-types";
import type {
  Candidate,
  CompletionEvent,
  CreationEvent,
  ReplacementContext,
  ReplacementCredential,
  ReplacementEvent,
  ReplacementState,
  StorageReceipt,
} from "@latchmap/core/replacement-types";
import { policyDigests } from "../../adapters/src/contracts/policy.ts";
import { compilePolicy } from "../src/compile.ts";

const epoch = Date.UTC(2027, 0, 1);
export const replacementAt = (ms: number) => new Date(epoch + ms).toISOString();
export const replacementScope = {
  rp: "sample-rp",
  account: "sample-account",
} as const;
export const replacementSubjects = {
  source: "legacy",
  fallback: "independent",
  candidate: "target",
} as const;
export const replacementKeys = {
  source: {
    alg: -7,
    type: "EC2",
    curve: "P-256",
    modulusBits: null,
    exponent: null,
  },
  target: {
    alg: -257,
    type: "RSA",
    curve: null,
    modulusBits: 2048,
    exponent: 65537,
  },
} as const satisfies Record<string, PolicyKey>;

export function replacementAssurance(
  subject: string,
  ms: number,
): PolicyAssurance {
  return {
    ...replacementScope,
    subject,
    at: replacementAt(ms),
    uv: true,
    phishingResistant: true,
    approved: true,
    independent: true,
  };
}

const initial: PolicyRevision = {
  id: "initial",
  effective: replacementAt(0),
  mode: "ordinary",
  register: [-257],
  authenticate: [-7, -257],
  deprecatedForRegistration: [-7],
  distrust: [],
  eligibleCohorts: ["pilot"],
  restrictions: [],
  retirement: "after-proof",
};

const scope = {
  environment: "fixture",
  browser: "synthetic-browser",
  browserBuild: "1",
  os: "synthetic-os",
  osBuild: "1",
  provider: "synthetic-provider",
  authenticator: "shared-device",
  firmware: "1",
  transport: "internal",
  uv: "required",
  discoverability: "required",
  assertionMode: "allowlisted",
  backupRequirement: "not-required",
  verifier: "simplewebauthn",
  verifierBuild: "14.1.0",
} as const satisfies CapabilityScope;

export interface ReplacementFixture {
  readonly state: ReplacementState;
  readonly context: ReplacementContext;
  readonly candidate: Candidate;
  readonly source: ReplacementCredential;
  readonly fallback: ReplacementCredential;
  readonly authorizer: string;
}

export function makeReplacementFixture({
  lastPath = false,
  policyRevision,
  lane = "virtual-browser",
  mode = "execute",
  requireUV = true,
}: {
  readonly lastPath?: boolean;
  readonly policyRevision?: PolicyRevision;
  readonly lane?: Lane;
  readonly mode?: ReplacementState["mode"];
  readonly requireUV?: boolean;
} = {}): ReplacementFixture {
  const requirement = {
    requireUV,
    requirePhishingResistance: true,
    maxAgeMs: 10_000,
  };
  const document: PolicyDocument = {
    kind: "policy",
    schemaVersion: "1.0",
    rp: replacementScope.rp,
    sources: [-7],
    targets: [-257],
    profiles: [
      {
        id: "staff",
        requirements: {
          register: requirement,
          authenticate: requirement,
          proof: requirement,
          "enroll-authority": requirement,
          "sensitive-session": requirement,
          retire: requirement,
          recover: requirement,
        },
      },
    ],
    revisions:
      policyRevision === undefined ? [initial] : [initial, policyRevision],
    incidents: [],
  };
  const anchor = {
    rp: document.rp,
    head: null,
    policyDigest: policyDigests.policy(document),
  };
  const targetDevice = { lane, scope, failureDomain: "shared-device" };
  const capability = {
    alg: -257,
    lane,
    key: { type: "RSA", modulusBits: 2048, exponent: 65537 },
    peer: null,
    class: "observed",
    subtype: lane,
    source: "synthetic observation",
    at: replacementAt(0),
    expiresAt: null,
    confidence: "high",
    rationale: "Synthetic capability evidence.",
    outcome: "positive",
    reason: "completed",
    supersedes: null,
  } as const;
  const registrationScope = {
    ...scope,
    assertionMode: { state: "not-applicable" },
  } as const;
  const capabilities: readonly CapabilityEntry[] = [
    {
      ...capability,
      id: "create",
      scope: registrationScope,
      operation: "create",
      steps: ["created"],
    },
    {
      ...capability,
      id: "registration",
      scope: registrationScope,
      operation: "verify-registration",
      steps: ["verified-registration"],
    },
    {
      ...capability,
      id: "assert",
      scope,
      operation: "assert",
      steps: ["fresh-assertion"],
    },
    {
      ...capability,
      id: "assertion",
      scope,
      operation: "verify-assertion",
      steps: ["fresh-assertion", "verified-signature"],
    },
  ];
  const context: ReplacementContext = {
    policy: compilePolicy(document, policyDigests, anchor),
    currentAnchor: anchor,
    capabilities,
    maxCapabilityAgeMs: 10_000,
    verifier: "simplewebauthn-14.1.0",
  };
  function path(
    subject: string,
    key: PolicyKey,
    failureDomain: string,
  ): ReplacementCredential {
    const identity = { ...replacementScope, subject };
    return {
      ...identity,
      key,
      keyIdentity: `initial-${subject}-key`,
      lifecycle: "active",
      assurance: replacementAssurance(subject, 0),
      authority: { ...identity, complete: true, links: [] },
      persistedAt: replacementAt(-1),
      usable: "yes",
      contexts: [scope.environment],
      device: {
        lane,
        scope: { ...scope, authenticator: failureDomain },
        failureDomain,
      },
    };
  }
  const source = path(
    replacementSubjects.source,
    replacementKeys.source,
    "shared-device",
  );
  const fallback = path(
    replacementSubjects.fallback,
    replacementKeys.target,
    "separate-device",
  );
  const state: ReplacementState = {
    ...replacementScope,
    profile: "staff",
    cohort: "pilot",
    mode,
    asOf: replacementAt(0),
    version: 0,
    requiredContexts: [scope.environment],
    credentials: lastPath ? [source] : [source, fallback],
    attempts: [],
    receipts: [],
    usedTokens: [],
  };
  const candidate: Candidate = {
    ...replacementScope,
    subject: replacementSubjects.candidate,
    key: replacementKeys.target,
    device: targetDevice,
  };
  return {
    state,
    context,
    candidate,
    source,
    fallback,
    authorizer: lastPath ? source.subject : fallback.subject,
  };
}

export function replacementEvent(
  state: ReplacementState,
  payload: CreationEvent | CompletionEvent,
  ms: number,
  id = `event-${ms}`,
): ReplacementEvent {
  const { rp, account, version } = state;
  return { rp, account, id, at: replacementAt(ms), version, ...payload };
}

function receipt(
  outcome: StorageReceipt["outcome"],
  committedMs: number,
): StorageReceipt {
  return outcome === "confirmed"
    ? { outcome, committedAt: replacementAt(committedMs) }
    : { outcome };
}

export function replacementEvents(
  fixture: ReplacementFixture,
  op = "replacement-1",
) {
  const { source, authorizer, candidate } = fixture;
  const create = `${op}-create`;
  const registration = `${op}-registration`;
  const proof = `${op}-proof`;
  const proofWrite = `${op}-proof-write`;
  const keyIdentity = `${op}-key`;
  return {
    offer: { kind: "offer", op, source: source.subject, authorizer, candidate },
    consent: {
      kind: "consent-create",
      op,
      challenge: create,
      expiresAt: replacementAt(1_000),
    },
    created: {
      kind: "device-created",
      op,
      challenge: create,
      subject: candidate.subject,
    },
    registration: (ms: number) =>
      ({
        kind: "verify-registration",
        op,
        challenge: create,
        key: candidate.key,
        device: candidate.device,
        assurance: replacementAssurance(candidate.subject, ms),
        transaction: registration,
        keyIdentity,
      }) as const,
    authorizationRegistration: {
      kind: "authorize-registration-storage",
      op,
      transaction: registration,
    },
    registrationStorage: (
      outcome: StorageReceipt["outcome"] = "confirmed",
      ownership: Extract<
        CreationEvent,
        { kind: "registration-storage" }
      >["ownership"] = "unowned",
      committedMs = 5,
    ) =>
      ({
        kind: "registration-storage",
        op,
        transaction: registration,
        ownership,
        ...receipt(outcome, committedMs),
      }) as const,
    issueProof: (suffix = "", proofAuthorizer?: string) =>
      ({
        kind: "issue-proof",
        op,
        challenge: proof + suffix,
        expiresAt: replacementAt(2_000),
        ...(proofAuthorizer === undefined
          ? {}
          : { authorizer: proofAuthorizer }),
      }) as const,
    verifyProof: (ms: number, suffix = "") =>
      ({
        kind: "verify-proof",
        op,
        challenge: proof + suffix,
        key: candidate.key,
        device: candidate.device,
        assurance: replacementAssurance(candidate.subject, ms),
        transaction: proofWrite + suffix,
        keyIdentity,
      }) as const,
    authorizeProof: (suffix = "") =>
      ({
        kind: "authorize-proof-storage",
        op,
        transaction: proofWrite + suffix,
      }) as const,
    proofStorage: (
      outcome: StorageReceipt["outcome"] = "confirmed",
      suffix = "",
      committedMs = 8,
    ) =>
      ({
        kind: "proof-storage",
        op,
        transaction: proofWrite + suffix,
        ...receipt(outcome, committedMs),
      }) as const,
    retire: (suffix = "") =>
      ({
        kind: "retire",
        op,
        authorizer,
        source: source.subject,
        transaction: `${op}-retire${suffix}`,
        consented: true,
      }) as const,
    retirementStorage: (
      outcome: StorageReceipt["outcome"] = "confirmed",
      suffix = "",
      committedMs = 10,
    ) =>
      ({
        kind: "retirement-storage",
        op,
        transaction: `${op}-retire${suffix}`,
        ...receipt(outcome, committedMs),
      }) as const,
    cancel: { kind: "cancel", op },
    defer: { kind: "defer", op },
    supersede: { kind: "supersede", op },
    loss: { kind: "record-loss", subject: source.subject, usable: "no" },
  } as const;
}
