import type { CapabilityEntry, CapabilityScope, Lane } from "./capabilities.ts";
import type {
  CompiledPolicy,
  HistoryAnchor,
  PolicyAssurance,
  PolicyBinding,
  PolicyKey,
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
  readonly persistedAt: string | null;
  readonly usable: Availability;
  readonly contexts: readonly string[] | null;
  readonly device: DeviceContext | null;
  readonly enrollment?: { readonly op: string; readonly transaction: string };
  readonly lossAt?: string;
}

export interface Candidate extends PolicySubject {
  readonly key: PolicyKey;
  readonly device: DeviceContext;
}

export type StorageOutcome = "confirmed" | "failed" | "unknown";

export interface Ceremony {
  readonly challenge: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly binding: PolicyBinding;
}

export interface RegistrationProof {
  readonly assurance: PolicyAssurance;
  readonly key: PolicyKey;
  readonly createdAt: string;
}

type CheckedRegistration = {
  readonly ceremony: Ceremony;
  readonly registration: RegistrationProof;
  readonly transaction: string;
};
type CheckedProof = {
  readonly ceremony: Ceremony;
  readonly assurance: PolicyAssurance;
  readonly transaction: string;
};

export type AttemptStage =
  | { readonly kind: "offered" }
  | { readonly kind: "create-issued"; readonly ceremony: Ceremony }
  | {
      readonly kind: "device-created";
      readonly ceremony: Ceremony;
      readonly createdAt: string;
    }
  | ({
      readonly kind: "registration-verified" | "registration-unresolved";
    } & CheckedRegistration)
  | { readonly kind: "pending-proof" }
  | { readonly kind: "proof-issued"; readonly ceremony: Ceremony }
  | ({ readonly kind: "proof-verified" | "proof-unresolved" } & CheckedProof)
  | { readonly kind: "proved" }
  | {
      readonly kind: "retirement-unresolved";
      readonly source: string;
      readonly authorizer: string;
      readonly transaction: string;
      readonly binding: PolicyBinding;
    }
  | {
      readonly kind: "closed";
      readonly cause:
        "deferred" | "cancelled" | "superseded" | "failed" | "retired";
      readonly deviceCopy: "none" | "possible" | "recorded";
      readonly ceremony?: Ceremony;
    };

export interface ReplacementAttempt {
  readonly id: string;
  readonly source: string;
  readonly authorizer: string;
  readonly candidate: Candidate;
  readonly stage: AttemptStage;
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
      readonly assurance: PolicyAssurance;
      readonly transaction: string;
      readonly device: DeviceContext;
    }
  | {
      readonly kind: "registration-storage";
      readonly op: string;
      readonly transaction: string;
      readonly outcome: StorageOutcome;
      readonly ownership:
        "unowned" | "same-operation" | "other-owner" | "unknown";
    };

export type CompletionEvent =
  | {
      readonly kind: "issue-proof";
      readonly op: string;
      readonly challenge: string;
      readonly expiresAt: string;
    }
  | {
      readonly kind: "verify-proof";
      readonly op: string;
      readonly challenge: string;
      readonly key: PolicyKey;
      readonly assurance: PolicyAssurance;
      readonly transaction: string;
      readonly device: DeviceContext;
    }
  | {
      readonly kind: "proof-storage";
      readonly op: string;
      readonly transaction: string;
      readonly outcome: StorageOutcome;
    }
  | {
      readonly kind: "retire";
      readonly op: string;
      readonly source: string;
      readonly authorizer: string;
      readonly consented: boolean;
      readonly transaction: string;
      readonly outcome: StorageOutcome;
    }
  | {
      readonly kind: "record-loss";
      readonly subject: string;
      readonly usable: "no" | "unknown";
    }
  | {
      readonly kind: "review-recovery";
      readonly path: PolicyPath;
      readonly method: "noncredential" | "credential";
    };

export type ReplacementEvent = EventScope & (CreationEvent | CompletionEvent);

export interface ReplacementContext {
  readonly policy: CompiledPolicy;
  readonly currentAnchor: HistoryAnchor | null;
  readonly capabilities: readonly CapabilityEntry[];
  readonly maxCapabilityAgeMs: number;
  readonly verifier: "simplewebauthn-14.1.0" | null;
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
      readonly kind:
        "reconcile-registration" | "reconcile-proof" | "reconcile-retirement";
      readonly op: string;
      readonly subject: string;
    }
  | {
      readonly kind: "stored-pending" | "activated" | "retired";
      readonly op: string;
      readonly subject: string;
    }
  | { readonly kind: "loss-recorded"; readonly subject: string }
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
