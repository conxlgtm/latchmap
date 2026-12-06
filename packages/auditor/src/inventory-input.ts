import type {
  AccountGraph,
  InventoryTables,
} from "@latchmap/core/inventory-model";
import type {
  Coverage,
  EvidenceClass,
  observationTypes,
} from "@latchmap/core/vocabulary";

type Owner = { readonly rp: string; readonly account: string };
type NotApplicable = { readonly state: "not-applicable" };
type Dimension<T> = T | null | NotApplicable;
type Availability = "yes" | "no" | "unknown";

type Authority =
  | (Owner & {
      readonly kind: "credential";
      readonly credential: string;
      readonly at: string;
    })
  | {
      readonly kind: "independent";
      readonly evidence: string;
      readonly at: string;
    }
  | { readonly kind: "unknown" };

type Claim = {
  readonly id: string;
  readonly claim: string;
  readonly subject: string;
  readonly account?: string | undefined;
  readonly source: string;
  readonly scope: {
    readonly rp: Dimension<string>;
    readonly environment: Dimension<string>;
    readonly alg: Dimension<number>;
  };
  readonly at: string;
  readonly expiresAt: string | null;
  readonly outcome: "positive" | "negative" | "inconclusive";
  readonly artifactDigest: string | null;
} & (
  | {
      readonly class: "observed";
      readonly subtype: (typeof observationTypes)[number];
    }
  | {
      readonly class: Exclude<EvidenceClass, "observed">;
      readonly subtype: null;
    }
);

interface Tables extends InventoryTables {
  readonly snapshot: InventoryTables["snapshot"] & {
    readonly asOf: string;
    readonly scope: readonly string[];
    readonly aliasNamespace: string;
    readonly sourceClass: "synthetic" | "authorized-export";
    readonly mappingRevision: string;
    readonly coverage: InventoryTables["snapshot"]["coverage"] & {
      readonly accounts: Coverage;
      readonly evidence: Coverage;
      readonly sessions: Coverage;
    };
  };
  readonly accounts: readonly (InventoryTables["accounts"][number] & {
    readonly assurance: string;
    readonly cohort?: string | null | undefined;
  })[];
  readonly credentials: readonly (Owner & {
    readonly credential: string;
    readonly alg: number | null;
    readonly state:
      "active" | "pendingProof" | "retired" | "revoked" | "quarantined";
    readonly persisted: boolean | null;
    readonly usable: Availability;
    readonly lastAssertion: string | null;
    readonly evidence: readonly string[];
    readonly keyType?: Dimension<number> | undefined;
    readonly curve?: Dimension<number> | undefined;
    readonly createdAt?: string | null | undefined;
    readonly storage?:
      | {
          readonly lastUsedAt: string | null;
          readonly algorithm:
            "mapped" | "unrecognized-algorithm" | "unreadable-key";
        }
      | undefined;
    readonly environment?: string | null | undefined;
    readonly authority?: Authority | null | undefined;
  })[];
  readonly methods: readonly (Owner & {
    readonly method: string;
    readonly kind: "direct" | "recovery";
    readonly status: "approved" | "unavailable" | "revoked" | "unknown";
    readonly assurance: string | null;
    readonly independent: Availability;
    readonly evidence: readonly string[];
    readonly lastVerified?: string | null | undefined;
    readonly expiresAt?: string | null | undefined;
    readonly available?: Availability | null | undefined;
    readonly dependencyGroup?: string | null | undefined;
    readonly algorithms?: readonly number[] | null | undefined;
    readonly factors?: readonly string[] | null | undefined;
  })[];
  readonly evidence: readonly Claim[];
}

export type AssessmentInventory = AccountGraph<Tables>;
export type AccountBundle = AssessmentInventory["accounts"][number];
export type Evidence = AssessmentInventory["evidence"][number];
export type EvidenceLookup = Pick<ReadonlyMap<string, Evidence>, "get">;
export type Credential = AccountBundle["credentials"][number];
export type Method = AccountBundle["methods"][number];
