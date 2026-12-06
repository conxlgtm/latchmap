import type { CapabilityEntry, CapabilityScope, Lane } from "./capabilities.ts";
import type {
  CompiledPolicy,
  HistoryAnchor,
  PolicyAssurance,
  PolicyBinding,
  PolicyKey,
  PolicyLineage,
  PolicyPath,
  PolicySubject,
} from "./policy-types.ts";

export type Availability = "yes" | "no" | "unknown";

export interface DeviceContext {
  readonly lane: Lane;
  readonly scope: CapabilityScope;
  readonly failureDomain: string | null;
}

export interface ReplacementCredential extends PolicyPath {
  /** Opaque verifier reference, never a raw credential ID or key bytes. */
  readonly keyIdentity: string | null;
  readonly persistedAt: string | null;
  readonly usable: Availability;
  readonly contexts: readonly string[] | null;
  readonly device: DeviceContext | null;
  readonly enrollment?: Enrollment;
  readonly lossAt?: string;
}

export interface Candidate extends PolicySubject {
  readonly key: PolicyKey;
  readonly device: DeviceContext;
}

/** Provenance for a replacement enrolled by this reducer. */
export interface Enrollment {
  readonly op: string;
  readonly transaction: string;
}

/** The atomic writer must enforce this decision before it can report a commit. */
export interface StorageGrant {
  readonly decidedAt: string;
  readonly binding: PolicyBinding;
}

export type StorageReceipt =
  | { readonly outcome: "confirmed"; readonly committedAt: string }
  | { readonly outcome: "failed" }
  | { readonly outcome: "unknown" };
export type StorageOutcome = StorageReceipt["outcome"];

export interface Ceremony {
  readonly challenge: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly uvRequired: boolean | null;
  readonly binding: PolicyBinding;
}

export interface RegistrationProof {
  readonly assurance: PolicyAssurance;
  readonly key: PolicyKey;
  readonly keyIdentity: string;
  readonly createdAt: string;
}

type CheckedRegistration = {
  readonly ceremony: Ceremony;
  readonly registration: RegistrationProof;
  readonly transaction: string;
};
type CheckedProof = {
  readonly ceremony: Ceremony;
  readonly assurance: PolicyAssurance & { readonly at: string };
  readonly authorizer: string;
  readonly keyIdentity: string;
  readonly environment: string;
  readonly transaction: string;
};
type StopReason = "deferred" | "cancelled" | "superseded";

export type CredentialIdentity = Pick<
  ReplacementCredential,
  "keyIdentity" | "key" | "enrollment" | "persistedAt"
>;

type RetirementIdentity = CredentialIdentity & {
  readonly keyIdentity: string;
  readonly persistedAt: string;
};
export type CredentialRecoveryPath = PolicyPath & CredentialIdentity;

type ClosedAttempt = {
  readonly kind: "closed";
  readonly deviceCopy: "none" | "possible" | "recorded";
  readonly ceremony?: Ceremony;
} & (
  | { readonly cause: StopReason | "failed" }
  | {
      readonly cause: "retired";
      readonly deviceCopy: "recorded";
      readonly sourceIdentity: RetirementIdentity;
      readonly committedAt: string;
    }
);

export type AttemptStage =
  | { readonly kind: "offered" }
  | { readonly kind: "create-issued"; readonly ceremony: Ceremony }
  | {
      readonly kind: "device-created";
      readonly ceremony: Ceremony;
      readonly createdAt: string;
    }
  | ({ readonly kind: "registration-verified" } & CheckedRegistration)
  | ({
      readonly kind:
        | "registration-writing"
        | "registration-unresolved"
        | "registration-committed";
      readonly grant: StorageGrant;
      readonly stopped?: StopReason;
    } & CheckedRegistration)
  | { readonly kind: "pending-proof" }
  | {
      readonly kind: "proof-issued";
      readonly ceremony: Ceremony;
      readonly authorizer: string;
    }
  | ({ readonly kind: "proof-verified" } & CheckedProof)
  | ({
      readonly kind: "proof-writing" | "proof-unresolved" | "proof-committed";
      readonly grant: StorageGrant;
    } & CheckedProof)
  | { readonly kind: "proved" }
  | {
      readonly kind: "retirement-writing" | "retirement-unresolved";
      readonly source: string;
      readonly sourceIdentity: RetirementIdentity;
      readonly authorizer: string;
      readonly transaction: string;
      readonly grant: StorageGrant;
    }
  | ClosedAttempt;

export interface ReplacementAttempt {
  readonly id: string;
  readonly source: string;
  readonly authorizer: string;
  readonly candidate: Candidate;
  readonly stage: AttemptStage;
  readonly enrollment?: Enrollment & {
    readonly keyIdentity: string;
    readonly authority: PolicyLineage;
  };
  readonly deviceLoss?: {
    readonly at: string;
    readonly usable: "no" | "unknown";
  };
}

export interface ReplacementState {
  readonly rp: string;
  readonly account: string;
  readonly profile: string;
  readonly cohort: string | null;
  readonly mode: "model" | "execute";
  readonly asOf: string;
  readonly version: number;
  readonly requiredContexts: readonly string[];
  readonly credentials: readonly ReplacementCredential[];
  readonly attempts: readonly ReplacementAttempt[];
  readonly receipts: readonly {
    readonly event: string;
    readonly shape: string;
  }[];
  readonly usedTokens: readonly string[];
}

interface EventScope {
  readonly rp: string;
  readonly account: string;
  readonly id: string;
  readonly at: string;
  readonly version: number;
}

export type CreationEvent =
  | {
      readonly kind: "offer";
      readonly op: string;
      readonly source: string;
      readonly authorizer: string;
      readonly candidate: Candidate;
    }
  | { readonly kind: "defer" | "cancel" | "supersede"; readonly op: string }
  | {
      readonly kind: "consent-create";
      readonly op: string;
      readonly challenge: string;
      readonly expiresAt: string;
    }
  | {
      readonly kind: "device-created";
      readonly op: string;
      readonly challenge: string;
      readonly subject: string;
    }
  | {
      readonly kind: "verify-registration";
      readonly op: string;
      readonly challenge: string;
      readonly key: PolicyKey;
      readonly keyIdentity: string;
      readonly assurance: PolicyAssurance;
      readonly transaction: string;
      readonly device: DeviceContext;
    }
  | {
      readonly kind: "authorize-registration-storage";
      readonly op: string;
      readonly transaction: string;
    }
  | ({
      readonly kind: "registration-storage";
      readonly op: string;
      readonly transaction: string;
      readonly ownership:
        "unowned" | "same-operation" | "other-owner" | "unknown";
    } & StorageReceipt);

export type CompletionEvent =
  | {
      readonly kind: "issue-proof";
      readonly op: string;
      readonly challenge: string;
      readonly expiresAt: string;
      readonly authorizer?: string;
    }
  | {
      readonly kind: "verify-proof";
      readonly op: string;
      readonly challenge: string;
      readonly key: PolicyKey;
      readonly keyIdentity: string;
      readonly assurance: PolicyAssurance;
      readonly transaction: string;
      readonly device: DeviceContext;
    }
  | {
      readonly kind: "authorize-proof-storage";
      readonly op: string;
      readonly transaction: string;
    }
  | ({
      readonly kind: "proof-storage";
      readonly op: string;
      readonly transaction: string;
    } & StorageReceipt)
  | {
      readonly kind: "retire";
      readonly op: string;
      readonly source: string;
      readonly authorizer: string;
      readonly consented: boolean;
      readonly transaction: string;
    }
  | ({
      readonly kind: "retirement-storage";
      readonly op: string;
      readonly transaction: string;
    } & StorageReceipt)
  | {
      readonly kind: "record-loss";
      readonly subject: string;
      readonly usable: "no" | "unknown";
      readonly op?: string;
    }
  | {
      readonly kind: "review-recovery";
      readonly path: PolicyPath;
      readonly method: "noncredential";
    }
  | {
      readonly kind: "review-recovery";
      readonly path: CredentialRecoveryPath;
      readonly method: "credential";
    };

export type ReplacementEvent = EventScope & (CreationEvent | CompletionEvent);

export interface ReplacementContext {
  readonly policy: CompiledPolicy;
  readonly currentAnchor: HistoryAnchor | null;
  readonly capabilities: readonly CapabilityEntry[];
  readonly maxCapabilityAgeMs: number;
  readonly verifier: "simplewebauthn-14.1.0" | null;
  readonly modeledCoexistence?: "guaranteed";
}

export type Effect =
  | {
      readonly kind: "open-create" | "request-proof";
      readonly op: string;
      readonly subject: string;
      readonly challenge: string;
    }
  | {
      readonly kind: "request-registration-storage" | "request-proof-storage";
      readonly op: string;
      readonly subject: string;
      readonly transaction: string;
    }
  | {
      readonly kind: "write-registration" | "write-proof" | "write-retirement";
      readonly op: string;
      readonly subject: string;
      readonly transaction: string;
      readonly grant: StorageGrant;
    }
  | {
      readonly kind:
        "reconcile-registration" | "reconcile-proof" | "reconcile-retirement";
      readonly op: string;
      readonly subject: string;
      readonly transaction: string;
    }
  | {
      readonly kind: "stored-pending" | "activated" | "retired";
      readonly op: string;
      readonly subject: string;
      readonly committedAt: string;
    }
  | {
      readonly kind: "loss-recorded";
      readonly subject: string;
      readonly op?: string;
    }
  | {
      readonly kind: "recovery-reviewed";
      readonly subject: string;
      readonly eligibility: Availability;
    };

export interface TransitionResult {
  readonly state: ReplacementState;
  readonly result: "applied" | "declined" | "duplicate" | "unknown";
  readonly reason: string;
  readonly effects: readonly (Effect & {
    readonly rp: string;
    readonly account: string;
    readonly basis: ReplacementState["mode"];
  })[];
}
