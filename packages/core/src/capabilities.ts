import {
  observationTypes,
  type confidenceLevels,
  type EvidenceClass,
  type supportStates,
} from "./vocabulary.ts";

export const scopeFields = [
  "environment",
  "browser",
  "browserBuild",
  "os",
  "osBuild",
  "provider",
  "authenticator",
  "firmware",
  "transport",
  "uv",
  "discoverability",
  "assertionMode",
  "backupRequirement",
  "verifier",
  "verifierBuild",
] as const;
export const operations = [
  "create",
  "verify-registration",
  "assert",
  "verify-assertion",
  "coexist",
  "sync",
] as const;
export const lanes = observationTypes;
export const steps = [
  "created",
  "verified-registration",
  "fresh-assertion",
  "verified-signature",
  "old-retested",
  "new-retested",
  "replica-retested",
  "source-retested",
] as const;

export type Operation = (typeof operations)[number];
export type Lane = (typeof lanes)[number];
export type Step = (typeof steps)[number];
type ScopeField = (typeof scopeFields)[number];
type Missing = null | { readonly state: "not-applicable" };
export type CapabilityScope = Readonly<
  Record<Exclude<ScopeField, "assertionMode">, string | Missing>
> & {
  readonly assertionMode: "allowlisted" | "discoverable" | Missing;
};

export type CapabilityKey =
  | { readonly type: "EC2" | "OKP"; readonly curve: string }
  | {
      readonly type: "RSA";
      readonly modulusBits: number;
      readonly exponent: number;
    }
  | {
      readonly type: "other";
      readonly family: string;
      readonly parameterSet: string;
    };

interface KeyRule {
  readonly type: CapabilityKey["type"];
  readonly curve?: string;
  readonly minBits?: number;
  readonly family?: string;
  readonly parameterSet?: string;
}

// These are key-format constraints from the curated registry, not RP policy.
export const knownKeyRules: Readonly<Record<number, KeyRule>> = Object.freeze({
  [-257]: Object.freeze({ type: "RSA", minBits: 2048 }),
  [-48]: Object.freeze({
    type: "other",
    family: "AKP",
    parameterSet: "ML-DSA-44",
  }),
  [-9]: Object.freeze({ type: "EC2", curve: "P-256" }),
  [-7]: Object.freeze({ type: "EC2" }),
});

export function incompatibleCapabilityKey(
  alg: number,
  key: CapabilityKey | null,
): boolean {
  const rule = knownKeyRules[alg];
  if (!rule || !key) return false;
  if (key.type !== rule.type) return true;
  switch (key.type) {
    case "RSA":
      return rule.minBits !== undefined && key.modulusBits < rule.minBits;
    case "EC2":
    case "OKP":
      return rule.curve !== undefined && rule.curve !== key.curve;
    case "other":
      return (
        rule.family !== key.family || rule.parameterSet !== key.parameterSet
      );
  }
}

export interface CapabilityPeer {
  readonly alg: number;
  readonly lane: Lane;
  readonly scope: CapabilityScope;
  readonly key: CapabilityKey | null;
}

interface Claim extends CapabilityPeer {
  readonly operation: Operation;
  readonly peer: CapabilityPeer | null;
}
export interface CapabilityEntry extends Claim {
  readonly id: string;
  readonly class: EvidenceClass;
  readonly subtype: Lane | null;
  readonly source: string;
  readonly at: string;
  readonly expiresAt: string | null;
  readonly confidence: (typeof confidenceLevels)[number];
  readonly rationale: string;
  readonly outcome: "positive" | "negative" | "inconclusive";
  readonly reason:
    | "completed"
    | "definitive-unsupported"
    | "timeout"
    | "cancelled"
    | "incomplete-setup";
  readonly steps: readonly Step[];
  readonly supersedes: {
    readonly id: string;
    readonly rationale: string;
  } | null;
}
export interface CapabilityRequest extends Claim {
  readonly asOf: string;
  readonly maxAgeMs: number;
  readonly required: "observed" | "documented";
}

// Each named retest means a fresh, verified assertion on that specific path.
export const requiredSteps: Readonly<Record<Operation, readonly Step[]>> = {
  create: ["created"],
  "verify-registration": ["verified-registration"],
  assert: ["fresh-assertion"],
  "verify-assertion": ["fresh-assertion", "verified-signature"],
  coexist: ["old-retested", "new-retested"],
  sync: ["source-retested", "replica-retested"],
};

export function hasOperationSteps(
  operation: Operation,
  completed: readonly Step[],
): boolean {
  return requiredSteps[operation].every((step) => completed.includes(step));
}

export function isPairOperation(
  operation: Operation,
): operation is "coexist" | "sync" {
  return operation === "coexist" || operation === "sync";
}

export function isRegistrationOperation(
  operation: Operation,
): operation is "create" | "verify-registration" {
  return operation === "create" || operation === "verify-registration";
}

export function isVerificationOperation(
  operation: Operation,
): operation is "verify-registration" | "verify-assertion" {
  return (
    operation === "verify-registration" || operation === "verify-assertion"
  );
}

export function sameCapabilityScope(
  a: CapabilityScope,
  b: CapabilityScope,
): boolean {
  return scopeFields.every((field) => {
    const left = a[field];
    const right = b[field];
    return (
      left === right ||
      (left !== null &&
        typeof left === "object" &&
        right !== null &&
        typeof right === "object" &&
        left.state === right.state)
    );
  });
}

export function sameCapabilityKey(
  a: CapabilityKey | null,
  b: CapabilityKey | null,
): boolean {
  switch (a?.type) {
    case "EC2":
    case "OKP":
      return a.type === b?.type && a.curve === b.curve;
    case "RSA":
      return (
        b?.type === "RSA" &&
        a.modulusBits === b.modulusBits &&
        a.exponent === b.exponent
      );
    case "other":
      return (
        b?.type === "other" &&
        a.family === b.family &&
        a.parameterSet === b.parameterSet
      );
    case undefined:
      return false;
  }
}

function samePeer(a: CapabilityPeer | null, b: CapabilityPeer | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.alg === b.alg &&
    a.lane === b.lane &&
    sameCapabilityKey(a.key, b.key) &&
    sameCapabilityScope(a.scope, b.scope)
  );
}

// A correction must identify both sides of the original claim.
export function sameCapabilityClaim(
  a: CapabilityEntry,
  b: CapabilityEntry,
): boolean {
  return (
    claimGap(a) === null &&
    a.alg === b.alg &&
    a.operation === b.operation &&
    a.lane === b.lane &&
    a.class === b.class &&
    a.subtype === b.subtype &&
    sameCapabilityKey(a.key, b.key) &&
    sameCapabilityScope(a.scope, b.scope) &&
    samePeer(a.peer, b.peer)
  );
}

function laneCanTest(operation: Operation, lane: Lane): boolean {
  return (
    lane !== "storage-only" &&
    (lane !== "server-only" || isVerificationOperation(operation))
  );
}

function completePath(
  { scope, lane, key }: CapabilityPeer,
  operation: Operation,
): boolean {
  if (!key || scopeFields.some((field) => scope[field] === null)) return false;
  const mode = scope.assertionMode;
  if (isRegistrationOperation(operation)) {
    if (
      mode === null ||
      typeof mode !== "object" ||
      mode.state !== "not-applicable"
    )
      return false;
  } else if (mode !== "allowlisted" && mode !== "discoverable") return false;
  const named = (field: ScopeField) => typeof scope[field] === "string";
  if (!named("environment") || !named("os") || !named("osBuild")) return false;
  if (
    named("browser") !== named("browserBuild") ||
    named("verifier") !== named("verifierBuild")
  )
    return false;
  if (operation !== "create" && operation !== "assert" && !named("verifier"))
    return false;
  if (lane === "server-only") return true;
  if (
    !named("provider") ||
    !named("authenticator") ||
    !named("uv") ||
    !named("discoverability") ||
    !named("backupRequirement")
  )
    return false;
  if (lane === "software-protocol") return true;
  return (
    named("browser") &&
    named("transport") &&
    (lane !== "physical" || named("firmware"))
  );
}

type ClaimGap = "LANE_CANNOT_TEST" | "INCOMPLETE_SCOPE";

function contradictsPositiveKey(entry: CapabilityEntry): boolean {
  return (
    entry.outcome === "positive" &&
    (incompatibleCapabilityKey(entry.alg, entry.key) ||
      (entry.peer !== null &&
        incompatibleCapabilityKey(entry.peer.alg, entry.peer.key)))
  );
}

function claimGap(claim: Claim): ClaimGap | null {
  if (!laneCanTest(claim.operation, claim.lane)) return "LANE_CANNOT_TEST";
  if (!completePath(claim, claim.operation)) return "INCOMPLETE_SCOPE";
  if (!isPairOperation(claim.operation))
    return claim.peer === null ? null : "INCOMPLETE_SCOPE";
  const peer = claim.peer;
  if (!peer || !completePath(peer, claim.operation)) return "INCOMPLETE_SCOPE";
  if (!laneCanTest(claim.operation, peer.lane)) return "LANE_CANNOT_TEST";
  if (
    claim.operation === "sync" &&
    (claim.scope.environment === peer.scope.environment ||
      claim.alg !== peer.alg ||
      !sameCapabilityKey(claim.key, peer.key))
  )
    return "INCOMPLETE_SCOPE";
  return null;
}

type ReasonCode =
  | "ALGORITHM_MISMATCH"
  | "OPERATION_MISMATCH"
  | "LANE_MISMATCH"
  | "LANE_CANNOT_TEST"
  | "INCOMPLETE_SCOPE"
  | "INCOMPATIBLE_KEY_PARAMETERS"
  | "SCOPE_MISMATCH"
  | "KEY_MISMATCH"
  | "PEER_MISMATCH"
  | "FUTURE_EVIDENCE"
  | "SUPERSEDED"
  | "EXPIRED_EVIDENCE"
  | "STALE_EVIDENCE"
  | "SUBTYPE_MISMATCH"
  | "STANDARD_ONLY"
  | "EXPERIMENTAL_ONLY"
  | "ASSUMPTION_ONLY"
  | "IMPORTED_FACT"
  | "MODELED_ONLY"
  | "INCONCLUSIVE"
  | "INCOMPLETE_STEPS"
  | "CONTRADICTORY_STEPS"
  | "DOCUMENTED_ONLY"
  | "DOCUMENTED_POSITIVE"
  | "DOCUMENTED_NEGATIVE"
  | "OBSERVED_POSITIVE"
  | "OBSERVED_NEGATIVE";

type Basis = CapabilityRequest["required"] | "none";
export interface CapabilityResult {
  readonly state: (typeof supportStates)[number];
  readonly basis: Basis;
  readonly reasons: readonly {
    readonly id: string;
    readonly code: ReasonCode;
    readonly localCode?: ReasonCode;
  }[];
}

function mismatch(
  entry: CapabilityEntry,
  request: CapabilityRequest,
  requestGap: ClaimGap | null,
): ReasonCode | null {
  if (entry.alg !== request.alg) return "ALGORITHM_MISMATCH";
  if (entry.operation !== request.operation) return "OPERATION_MISMATCH";
  if (entry.lane !== request.lane) return "LANE_MISMATCH";
  if (requestGap !== null) return requestGap;
  if (!sameCapabilityKey(entry.key, request.key)) return "KEY_MISMATCH";
  if (!samePeer(entry.peer, request.peer)) return "PEER_MISMATCH";
  if (!sameCapabilityScope(entry.scope, request.scope)) return "SCOPE_MISMATCH";
  return null;
}

function qualify(
  entry: CapabilityEntry,
  now: number,
  maxAgeMs: number,
  replacement: CapabilityEntry | undefined,
): ReasonCode {
  const age = now - Date.parse(entry.at);
  if (age < 0) return "FUTURE_EVIDENCE";
  if (
    replacement &&
    replacement.at > entry.at &&
    sameCapabilityClaim(entry, replacement)
  )
    return "SUPERSEDED";
  if (entry.expiresAt !== null && now >= Date.parse(entry.expiresAt))
    return "EXPIRED_EVIDENCE";
  if (!(age < maxAgeMs)) return "STALE_EVIDENCE";
  if (entry.subtype !== (entry.class === "observed" ? entry.lane : null))
    return "SUBTYPE_MISMATCH";
  switch (entry.class) {
    case "standard":
      return "STANDARD_ONLY";
    case "experimental":
      return "EXPERIMENTAL_ONLY";
    case "assumption":
      return "ASSUMPTION_ONLY";
    case "imported-account-fact":
      return "IMPORTED_FACT";
    case "modeled-outcome":
      return "MODELED_ONLY";
    case "vendor-documentation":
    case "observed":
      break;
  }
  const completed =
    entry.class === "observed" &&
    hasOperationSteps(entry.operation, entry.steps);
  if (entry.outcome !== "positive" && completed) return "CONTRADICTORY_STEPS";
  if (
    (entry.outcome !== "positive" || entry.reason !== "completed") &&
    (entry.outcome !== "negative" || entry.reason !== "definitive-unsupported")
  )
    return "INCONCLUSIVE";
  if (contradictsPositiveKey(entry)) return "INCOMPATIBLE_KEY_PARAMETERS";
  if (entry.class === "vendor-documentation") {
    return entry.outcome === "positive"
      ? "DOCUMENTED_POSITIVE"
      : "DOCUMENTED_NEGATIVE";
  }
  if (entry.outcome === "negative") return "OBSERVED_NEGATIVE";
  return completed ? "OBSERVED_POSITIVE" : "INCOMPLETE_STEPS";
}

/** Resolve validated entries with unique IDs and normalized UTC dates. No wall clock is used. */
export function resolveCapability(
  entries: readonly CapabilityEntry[],
  request: CapabilityRequest,
): CapabilityResult {
  const now = Date.parse(request.asOf);
  const instant = request.asOf;
  if (
    !Number.isFinite(now) ||
    !/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(instant) ||
    new Date(now).toISOString() !==
      `${instant.slice(0, 19)}.${instant.slice(20, -1).padEnd(3, "0")}Z` ||
    !Number.isSafeInteger(request.maxAgeMs) ||
    request.maxAgeMs < 0
  )
    throw new RangeError("Invalid capability evidence window");
  const requestGap = claimGap(request);
  const replacements = new Map<string, CapabilityEntry>();
  for (const entry of entries) {
    // After a correction takes effect, its expiry must not revive the old claim.
    if (
      entry.supersedes?.rationale.trim() &&
      Date.parse(entry.at) <= now &&
      !contradictsPositiveKey(entry)
    )
      replacements.set(entry.supersedes.id, entry);
  }
  let positive: Basis = "none";
  let negative: Basis = "none";
  const reasons: CapabilityResult["reasons"][number][] = [];
  for (const entry of entries) {
    const difference = mismatch(entry, request, requestGap);
    const localCode =
      (difference && claimGap(entry)) ??
      qualify(entry, now, request.maxAgeMs, replacements.get(entry.id));
    if (difference !== null) {
      reasons.push({ id: entry.id, code: difference, localCode });
      continue;
    }
    if (
      request.required === "observed" &&
      (localCode === "DOCUMENTED_POSITIVE" ||
        localCode === "DOCUMENTED_NEGATIVE")
    ) {
      reasons.push({ id: entry.id, code: "DOCUMENTED_ONLY", localCode });
    } else {
      reasons.push({ id: entry.id, code: localCode });
    }
    switch (localCode) {
      case "OBSERVED_POSITIVE":
        positive = "observed";
        break;
      case "OBSERVED_NEGATIVE":
        negative = "observed";
        break;
      case "DOCUMENTED_POSITIVE":
        if (positive === "none") positive = "documented";
        break;
      case "DOCUMENTED_NEGATIVE":
        if (negative === "none") negative = "documented";
        break;
    }
  }
  reasons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (
    request.required === "observed" &&
    positive !== "observed" &&
    negative !== "observed"
  )
    return { state: "unknown", basis: "none", reasons };
  if (positive !== "none" && negative !== "none")
    return {
      state: "conflict",
      basis: positive === negative ? positive : "documented",
      reasons,
    };
  if (positive !== "none")
    return { state: "supported", basis: positive, reasons };
  if (negative !== "none")
    return { state: "unsupported", basis: negative, reasons };
  return { state: "unknown", basis: "none", reasons };
}

/** An assumption belongs only to this simulation request, never to the evidence list. */
export function resolveSimulationCapability(
  entries: readonly CapabilityEntry[],
  request: CapabilityRequest,
  override: {
    readonly state: "supported" | "unsupported";
    readonly rationale: string;
  },
) {
  if (!override.rationale.trim())
    throw new RangeError("Simulation assumption needs a rationale");
  if (claimGap(request) !== null)
    throw new RangeError(
      "Simulation assumption needs a complete, applicable scope",
    );
  return {
    request: structuredClone(request),
    baseline: resolveCapability(entries, request),
    modeled: {
      state: override.state,
      basis: "assumption",
      rationale: override.rationale,
    },
  } as const;
}
