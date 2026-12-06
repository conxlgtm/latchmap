import type { Bucket, Status } from "@latchmap/auditor/public-result";
import type { EventOrder } from "./event-order.ts";
import type { ObservationLabel, ObservationPoint } from "./virtual-clock.ts";

export interface SimulationView {
  readonly at: string;
  readonly evaluatesAt: string;
  readonly phase: ObservationPoint["phase"];
  readonly labels: readonly ObservationLabel[];
  readonly buckets: Readonly<Record<Bucket, number>>;
  readonly direct: Readonly<Record<Status, number>>;
  readonly recovery: Readonly<Record<Status, number>>;
  readonly pendingProof: number;
}

export interface SimulationTraceEvent {
  readonly at: string;
  readonly phase: EventOrder["phase"];
  readonly event: string;
  readonly reason: string;
}

export interface SimulationResult {
  readonly kind: "simulation";
  readonly schemaVersion: "1.0";
  readonly basis: "modeled";
  readonly sourceClass: "synthetic";
  readonly scenario: string;
  readonly scenarioDigest: string;
  readonly strategy: "opportunistic" | "no-change";
  readonly seed: string;
  readonly drawVersion: "1";
  readonly modelVersion: "1";
  readonly accounts: number;
  readonly start: string;
  readonly endExclusive: string;
  readonly replicates: readonly {
    readonly replicate: number;
    readonly views: readonly SimulationView[];
    readonly counts: {
      readonly returns: number;
      readonly offers: number;
      readonly consented: number;
      readonly created: number;
      readonly persisted: number;
      readonly proved: number;
      readonly retired: number;
      readonly censored: number;
    };
    readonly trace?: {
      readonly rp: string;
      readonly account: string;
      readonly events: readonly SimulationTraceEvent[];
    };
  }[];
}
