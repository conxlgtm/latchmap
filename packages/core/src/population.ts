import type { accountActivities, Coverage } from "./vocabulary.ts";

export const maxPopulationAccounts = 2_000_000;
export const maxPopulationRows = 10_000_000;
export const maxPopulationChildren = 4_096;
export const maxPopulationTemplateAliasLength = 64;
export const maxPopulationSessionCount = 1_000_000;

type Truth = "yes" | "no" | "unknown";
type KeyParameter = number | null | { readonly state: "not-applicable" };

export interface PopulationCredential {
  readonly id: string;
  readonly alg: number | null;
  readonly keyType: KeyParameter;
  readonly curve: KeyParameter;
  readonly state:
    "active" | "pendingProof" | "retired" | "revoked" | "quarantined";
  readonly persistedAt: string | null;
  readonly persisted: boolean | null;
  readonly usable: Truth;
  readonly createdAt: string | null;
  readonly userVerified: boolean | null;
  readonly phishingResistant: boolean | null;
  readonly independentAuthority?: boolean | null | undefined;
  readonly authority?:
    | {
        readonly kind: "credential";
        readonly credential: string;
        readonly at: string;
      }
    | { readonly kind: "independent"; readonly at: string }
    | undefined;
  readonly lastAssertion: string | null;
  readonly assurance: string | null;
}

export interface PopulationMethod {
  readonly id: string;
  readonly kind: "direct" | "recovery";
  readonly status: "approved" | "unavailable" | "revoked" | "unknown";
  readonly assurance: string | null;
  readonly independent: Truth;
  readonly available: Truth;
  readonly userVerified: boolean | null;
  readonly phishingResistant: boolean | null;
  readonly lastVerified: string | null;
  readonly expiresAt: string | null;
  readonly dependencyGroup: string | null;
  readonly algorithms: readonly number[] | null;
  readonly factors: readonly string[] | null;
}

export interface PopulationSession {
  readonly id: string;
  readonly authority: string | null;
  readonly count: number;
  readonly since: string | null;
  readonly until: string | null;
}

export interface PopulationStratum {
  readonly id: string;
  readonly count: number;
  readonly activity: (typeof accountActivities)[number];
  readonly lastActivity: string | null;
  readonly device: string | null;
  readonly environment: string | null;
  readonly assurance: string;
  readonly criticality?: string | null | undefined;
  readonly operationalGroup?: string | null | undefined;
  readonly coverage: {
    readonly credentials: Coverage;
    readonly alternatives: Coverage;
    readonly recovery: Coverage;
  };
  readonly credentials: readonly PopulationCredential[];
  readonly methods: readonly PopulationMethod[];
  readonly sessions?: readonly PopulationSession[] | undefined;
}

export interface PopulationDefinition {
  readonly kind: "population";
  readonly schemaVersion: "1.0";
  readonly sourceClass: "synthetic";
  readonly rp: string;
  readonly aliasNamespace: string;
  readonly asOf: string;
  readonly accountTotal: number;
  readonly strata: readonly PopulationStratum[];
}

export class PopulationSizeError extends RangeError {
  readonly code: "POPULATION_RESOURCE_LIMIT" | "POPULATION_TOTAL_MISMATCH";
  readonly path: readonly (string | number)[];

  constructor(
    code: PopulationSizeError["code"],
    path: PopulationSizeError["path"],
  ) {
    super(code);
    this.name = "PopulationSizeError";
    this.code = code;
    this.path = path;
  }
}

export function populationSize(definition: PopulationDefinition) {
  function limit(...path: (string | number)[]): never {
    throw new PopulationSizeError("POPULATION_RESOURCE_LIMIT", path);
  }

  if (definition.accountTotal > maxPopulationAccounts) limit("accountTotal");
  let accounts = 0;
  let credentials = 0;
  let methods = 0;
  let sessions = 0;
  let evidence = 0;
  let rows = 0;
  for (const [i, stratum] of definition.strata.entries()) {
    const { count } = stratum;
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new PopulationSizeError("POPULATION_TOTAL_MISMATCH", [
        "strata",
        i,
        "count",
      ]);
    }
    if (count > maxPopulationAccounts - accounts) limit("strata", i, "count");
    let witnesses = 0;
    const sessionRows = stratum.sessions?.length ?? 0;
    let children =
      stratum.credentials.length + stratum.methods.length + sessionRows;
    if (children > maxPopulationChildren) limit("strata", i);
    for (const credential of stratum.credentials) {
      witnesses += Number(credential.persisted === true);
      witnesses += Number(credential.usable === "yes");
      witnesses += Number(credential.lastAssertion !== null);
      witnesses += Number(credential.userVerified !== null);
      witnesses += Number(credential.phishingResistant !== null);
      witnesses += Number(credential.independentAuthority != null);
      witnesses += Number(credential.authority?.kind === "independent");
    }
    for (const method of stratum.methods) {
      witnesses += Number(method.status === "approved");
      witnesses += Number(method.independent === "yes");
      witnesses += Number(method.available === "yes");
      witnesses += Number(method.lastVerified !== null);
      witnesses += Number(method.userVerified !== null);
      witnesses += Number(method.phishingResistant !== null);
    }
    children += witnesses;
    if (children > maxPopulationChildren) limit("strata", i);
    // Check before multiplication so even an untrusted count cannot overflow.
    if (count > Math.floor((maxPopulationRows - rows) / (1 + children))) {
      limit("strata", i, "count");
    }
    accounts += count;
    credentials += count * stratum.credentials.length;
    methods += count * stratum.methods.length;
    sessions += count * sessionRows;
    evidence += count * witnesses;
    rows += count * (1 + children);
  }
  if (accounts !== definition.accountTotal) {
    throw new PopulationSizeError("POPULATION_TOTAL_MISMATCH", [
      "accountTotal",
    ]);
  }
  return { accounts, credentials, methods, sessions, evidence, rows };
}
