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

export const cohortCells = [
  "both",
  "left-only",
  "right-only",
  "neither",
] as const;
export type CohortCell = (typeof cohortCells)[number];

export interface CohortMarginalsDefinition {
  readonly kind: "cohort-marginals";
  readonly schemaVersion: "1.0";
  readonly sourceClass: "synthetic" | "authorized-aggregate";
  readonly rp: string;
  readonly asOf: string;
  readonly population: number;
  readonly marginals: readonly {
    readonly id: string;
    readonly accounts: number;
  }[];
  readonly pairs: readonly {
    readonly left: string;
    readonly right: string;
    readonly relation: "unmeasured" | "declared-disjoint";
  }[];
}

export interface AssumedCohortAllocation {
  readonly kind: "assumed-pair-overlap";
  readonly marginalsDigest: string;
  readonly report: CohortMarginalsDefinition;
  readonly left: string;
  readonly right: string;
  readonly overlap: number;
}

export function cohortOverlapBounds(
  total: number,
  left: number,
  right: number,
) {
  if (
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(left) ||
    !Number.isSafeInteger(right) ||
    total < 0 ||
    total > maxPopulationAccounts ||
    left < 0 ||
    right < 0 ||
    left > total ||
    right > total
  )
    throw new RangeError("INVALID_COHORT_COUNTS");
  return { min: Math.max(0, left + right - total), max: Math.min(left, right) };
}

export function assumedCohortReceipt(allocation: AssumedCohortAllocation) {
  const { report, overlap } = allocation;
  const left = report.marginals.find(({ id }) => id === allocation.left);
  const right = report.marginals.find(({ id }) => id === allocation.right);
  const pair = report.pairs.find(
    (row) => row.left === allocation.left && row.right === allocation.right,
  );
  if (!left || !right || !pair || left.id >= right.id)
    throw new RangeError("INVALID_COHORT_ALLOCATION");
  const { population, sourceClass } = report;
  const bounds = cohortOverlapBounds(population, left.accounts, right.accounts);
  if (
    !Number.isSafeInteger(overlap) ||
    overlap < bounds.min ||
    overlap > bounds.max ||
    (pair.relation === "declared-disjoint" && overlap !== 0)
  )
    throw new RangeError("INVALID_COHORT_ALLOCATION");
  return {
    kind: allocation.kind,
    marginalsDigest: allocation.marginalsDigest,
    reportedSource: sourceClass,
    left,
    right,
    relation: pair.relation,
    bounds,
    overlap,
    counts: {
      both: overlap,
      "left-only": left.accounts - overlap,
      "right-only": right.accounts - overlap,
      neither: population - left.accounts - right.accounts + overlap,
    } satisfies Record<CohortCell, number>,
  } as const;
}

export type CohortAllocationReceipt = ReturnType<typeof assumedCohortReceipt>;

export interface PopulationDefinition {
  readonly kind: "population";
  readonly schemaVersion: "1.0";
  readonly sourceClass: "synthetic";
  readonly rp: string;
  readonly aliasNamespace: string;
  readonly asOf: string;
  readonly accountTotal: number;
  readonly identity?: "decimal-ordinal" | undefined;
  readonly allocation?: AssumedCohortAllocation | undefined;
  readonly strata: readonly PopulationStratum[];
}

export class PopulationSizeError extends RangeError {
  readonly code:
    | "POPULATION_RESOURCE_LIMIT"
    | "POPULATION_TOTAL_MISMATCH"
    | "INVALID_POPULATION_IDENTITY"
    | "INVALID_COHORT_ALLOCATION";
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
  if (
    definition.identity === "decimal-ordinal" &&
    definition.strata.length !== 1
  )
    throw new PopulationSizeError("INVALID_POPULATION_IDENTITY", ["identity"]);
  const { allocation } = definition;
  let allocationReceipt: CohortAllocationReceipt | undefined;
  if (allocation) {
    for (const [field, value] of [
      ["population", definition.accountTotal],
      ["rp", definition.rp],
      ["asOf", definition.asOf],
    ] as const) {
      if (allocation.report[field] !== value)
        throw new PopulationSizeError("INVALID_COHORT_ALLOCATION", [
          "allocation",
          "report",
          field,
        ]);
    }
    try {
      allocationReceipt = assumedCohortReceipt(allocation);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new PopulationSizeError("INVALID_COHORT_ALLOCATION", [
        "allocation",
        "overlap",
      ]);
    }
  }
  const assumed = allocationReceipt?.counts;
  const seenCells = assumed ? new Set<CohortCell>() : undefined;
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
    if (assumed && seenCells) {
      const cell = cohortCells.find((entry) => entry === stratum.id);
      if (cell === undefined || seenCells.has(cell))
        throw new PopulationSizeError("INVALID_COHORT_ALLOCATION", [
          "strata",
          i,
          "id",
        ]);
      if (assumed[cell] !== count)
        throw new PopulationSizeError("INVALID_COHORT_ALLOCATION", [
          "strata",
          i,
          "count",
        ]);
      seenCells.add(cell);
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
  return {
    accounts,
    credentials,
    methods,
    sessions,
    evidence,
    rows,
    allocationReceipt,
  };
}
