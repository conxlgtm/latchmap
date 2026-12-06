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
type Dimension = string | null | { readonly state: "not-applicable" };
export type CapabilityScope = Readonly<Record<ScopeField, Dimension>>;

interface Claim {
  readonly alg: number;
  readonly operation: Operation;
  readonly lane: Lane;
  readonly scope: CapabilityScope;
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
  coexist: [
    "fresh-assertion",
    "verified-signature",
    "old-retested",
    "new-retested",
  ],
  sync: [
    "fresh-assertion",
    "verified-signature",
    "source-retested",
    "replica-retested",
  ],
};

export function hasOperationSteps(
  operation: Operation,
  completed: readonly Step[],
): boolean {
  return requiredSteps[operation].every((step) => completed.includes(step));
}

function sameScope(a: CapabilityScope, b: CapabilityScope): boolean {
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

// Null equals null for history identity only. It cannot establish a match.
export function sameCapabilityClaim(
  a: CapabilityEntry,
  b: CapabilityEntry,
): boolean {
  return (
    a.alg === b.alg &&
    a.operation === b.operation &&
    a.lane === b.lane &&
    a.class === b.class &&
    a.subtype === b.subtype &&
    sameScope(a.scope, b.scope)
  );
}

function laneCanTest(operation: Operation, lane: Lane): boolean {
  return (
    lane !== "storage-only" &&
    (lane !== "server-only" ||
      operation === "verify-registration" ||
      operation === "verify-assertion")
  );
}

function completeScope({ scope, operation, lane }: Claim): boolean {
  if (scopeFields.some((field) => scope[field] === null)) return false;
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

type ReasonCode =
  | "ALGORITHM_MISMATCH"
  | "OPERATION_MISMATCH"
  | "LANE_MISMATCH"
  | "LANE_CANNOT_TEST"
  | "INCOMPLETE_SCOPE"
  | "SCOPE_MISMATCH"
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
  }[];
}

function classify(
  entry: CapabilityEntry,
  request: CapabilityRequest,
  now: number,
  scopeComplete: boolean,
  replacement: CapabilityEntry | undefined,
): ReasonCode {
  if (entry.alg !== request.alg) return "ALGORITHM_MISMATCH";
  if (entry.operation !== request.operation) return "OPERATION_MISMATCH";
  if (entry.lane !== request.lane) return "LANE_MISMATCH";
  if (!laneCanTest(request.operation, request.lane)) return "LANE_CANNOT_TEST";
  if (!scopeComplete) return "INCOMPLETE_SCOPE";
  if (!sameScope(entry.scope, request.scope)) return "SCOPE_MISMATCH";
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
  if (!(age < request.maxAgeMs)) return "STALE_EVIDENCE";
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
  if (
    (entry.outcome !== "positive" || entry.reason !== "completed") &&
    (entry.outcome !== "negative" || entry.reason !== "definitive-unsupported")
  )
    return "INCONCLUSIVE";
  if (entry.class === "vendor-documentation") {
    if (request.required === "observed") return "DOCUMENTED_ONLY";
    return entry.outcome === "positive"
      ? "DOCUMENTED_POSITIVE"
      : "DOCUMENTED_NEGATIVE";
  }
  const completed = hasOperationSteps(entry.operation, entry.steps);
  if (entry.outcome === "negative")
    return completed ? "CONTRADICTORY_STEPS" : "OBSERVED_NEGATIVE";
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
  const scopeComplete = completeScope(request);
  const replacements = new Map<string, CapabilityEntry>();
  for (const entry of entries) {
    // After a correction takes effect, its expiry must not revive the old claim.
    if (entry.supersedes?.rationale.trim() && Date.parse(entry.at) <= now)
      replacements.set(entry.supersedes.id, entry);
  }
  let positive: Basis = "none";
  let negative: Basis = "none";
  const reasons: { id: string; code: ReasonCode }[] = [];
  for (const entry of entries) {
    const code = classify(
      entry,
      request,
      now,
      scopeComplete,
      replacements.get(entry.id),
    );
    switch (code) {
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
    reasons.push({ id: entry.id, code });
  }
  reasons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
  if (!completeScope(request) || !laneCanTest(request.operation, request.lane))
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
