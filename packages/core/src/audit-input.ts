import type { CapabilityRequest, Operation } from "./capabilities.ts";
import type { Coverage } from "./vocabulary.ts";

export const auditRuleIds = [
  "DATA-ARTIFACTS",
  "DATA-CONFIG",
  "DATA-ROSTER",
  "DATA-SOURCE",
  "ALG",
  "ALG-INVENTORY",
  "REG",
  "VER",
  "LIFE",
  "LIFE-PROOF",
  "ACCESS",
  "REC",
  "POL",
  "SESSION",
  "CAP",
  "SIZE",
] as const;
export type AuditRuleId = (typeof auditRuleIds)[number];

export const auditComponentKinds = [
  "relying-party",
  "application",
  "storage",
  "transport",
  "queue",
] as const;
export const auditOperations = [
  "registration",
  "authentication",
  "recovery",
  "retirement",
  "persistence",
  "transport",
] as const;
export type AuditOperation = (typeof auditOperations)[number];

export const algorithmConfigurationKeys = [
  "registration-offers",
  "registration-allowlist",
  "assertion-allowlist",
] as const;
export const booleanConfigurationKeys = [
  "separate-proof",
  "retirement-proof-required",
  "independent-recovery-required",
  "lifecycle-tracked",
  "retry-ownership-bound",
  "pending-operations-rechecked",
  "ec2-curve-recorded",
] as const;
export const auditRepresentations = [
  "raw-public-key",
  "cose-public-key",
  "credential-id",
  "signature",
  "attestation",
  "registration-envelope",
  "assertion-envelope",
  "request-body",
  "header",
  "queue-payload",
  "stored-value",
] as const;
export const auditUnits = ["bytes", "characters", "unknown"] as const;
export const auditEncodings = [
  "binary",
  "base64url",
  "json",
  "cbor",
  "utf8",
  "unknown",
] as const;
export const auditSourceLanguages = [
  "typescript",
  "javascript",
  "postgresql",
] as const;
export const auditSourcePatterns = [
  "webauthn-offers",
  "verifier-allowlist",
  "length-guard",
  "postgres-column",
] as const;
export type AuditSourcePattern = (typeof auditSourcePatterns)[number];

export type AuditSourceField = Representation & {
  readonly operation: AuditOperation;
} & (
    | { readonly kind: "identifier"; readonly name: string }
    | {
        readonly kind: "column";
        readonly table: string;
        readonly column: string;
        readonly schema?: string | undefined;
      }
  );

export interface AuditSourceSpan {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface AuditComponent {
  readonly id: string;
  readonly kind: (typeof auditComponentKinds)[number];
  readonly version: string | null;
  readonly coverage: Coverage;
  readonly operations: readonly AuditOperation[];
}

export interface AuditSourceSelection {
  readonly id: string;
  readonly component: string;
  readonly language: (typeof auditSourceLanguages)[number];
  readonly patterns?: readonly AuditSourcePattern[] | undefined;
  readonly fields?: readonly AuditSourceField[] | undefined;
}

export function allowsSourcePattern(
  language: AuditSourceSelection["language"],
  pattern: AuditSourcePattern,
  registration: boolean,
): boolean {
  if (language === "postgresql") return pattern === "postgres-column";
  return (
    pattern === "length-guard" ||
    (registration &&
      (pattern === "webauthn-offers" || pattern === "verifier-allowlist"))
  );
}

export function sourcePatterns(
  source: AuditSourceSelection,
  operations: readonly AuditOperation[],
): readonly AuditSourcePattern[] {
  return (
    source.patterns ??
    auditSourcePatterns.filter(
      (pattern) =>
        allowsSourcePattern(
          source.language,
          pattern,
          operations.includes("registration"),
        ) &&
        (pattern !== "length-guard" || (source.fields?.length ?? 0) > 0),
    )
  );
}

interface AuditEvidenceLocation {
  readonly source: string;
  readonly at: string;
  readonly kind: "declared" | "observed" | "static-source";
  readonly version: string | null;
  readonly artifactDigest: string | null;
  readonly span?: AuditSourceSpan;
}

interface FactScope {
  readonly id: string;
  readonly component: string;
  readonly operation: AuditOperation;
  readonly provenance: AuditEvidenceLocation;
  readonly coverage: Coverage;
}

export type AuditConfigurationFact = FactScope & {
  readonly kind: "configuration";
} & (
    | {
        readonly key: (typeof algorithmConfigurationKeys)[number];
        readonly value: readonly number[] | null;
      }
    | {
        readonly key: (typeof booleanConfigurationKeys)[number];
        readonly value: boolean | null;
      }
  );

interface Representation {
  readonly representation: (typeof auditRepresentations)[number];
  readonly unit: (typeof auditUnits)[number];
  readonly encoding: (typeof auditEncodings)[number];
  readonly field: string;
}

type SizeScope = FactScope & Representation;

export type AuditSizeLimit = SizeScope & {
  readonly kind: "schema-limit";
  readonly limit: number | null;
  readonly boundary: "inclusive" | "unknown";
  readonly constraint?: "maximum" | "fixed-width" | undefined;
};

export type AuditSizeObservation = SizeScope & {
  readonly kind: "size-observation";
  readonly alg: number | null;
  readonly length: number | null;
  readonly bound: "measured" | "lower-bound";
  readonly specimen?: "inert-padding" | undefined;
};

export type AuditRoundTrip = SizeScope & {
  readonly kind: "round-trip-observation";
  readonly before: number | null;
  readonly after: number | null;
  readonly integrity: "identical" | "changed" | "unknown";
  readonly leadingZero: "preserved" | "lost" | "not-tested" | "not-applicable";
  readonly specimen?: "inert-padding" | undefined;
};

export type AuditFact =
  | AuditConfigurationFact
  | AuditSizeLimit
  | AuditSizeObservation
  | AuditRoundTrip;

export interface AuditCompatibilityTarget {
  readonly id: string;
  readonly component: string;
  readonly request: Omit<CapabilityRequest, "asOf">;
}

export const capabilityAuditOperations = {
  create: "registration",
  "verify-registration": "registration",
  assert: "authentication",
  "verify-assertion": "authentication",
  coexist: "retirement",
  sync: "authentication",
} as const satisfies Record<Operation, AuditOperation>;

export interface AuditEnvironment {
  readonly kind: "environment";
  readonly schemaVersion: "1.0";
  readonly id: string;
  readonly rp: string;
  readonly asOf: string;
  readonly components: readonly AuditComponent[];
  readonly facts: readonly AuditFact[];
  readonly compatibility?: readonly AuditCompatibilityTarget[] | undefined;
  readonly sources: readonly AuditSourceSelection[];
}

interface ScopedRule {
  readonly rp: string;
  readonly revision: "1";
}

export interface AuditRuleConfiguration {
  readonly kind: "rule-configuration";
  readonly schemaVersion: "1.0";
  readonly rules: readonly (
    | { readonly id: "DATA-ARTIFACTS" }
    | { readonly id: "DATA-CONFIG"; readonly requireObserved: boolean }
    | { readonly id: "DATA-ROSTER"; readonly maxOmittedAccounts: number }
  )[];
  readonly exclusions: readonly (ScopedRule & {
    readonly rule: "DATA-CONFIG";
    readonly component: string;
    readonly reason: string;
  })[];
  readonly waivers: readonly (ScopedRule & {
    readonly rule: AuditRuleId;
    readonly component: string | null;
    readonly environment: string;
    readonly id: string;
    readonly condition: string;
    readonly owner: string;
    readonly issue: string;
    readonly reason: string;
    readonly expiresAt: string;
  })[];
}
