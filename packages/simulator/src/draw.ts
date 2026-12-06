import { hash } from "node:crypto";
import {
  aliasPattern,
  drawRevision,
  maxAliasLength,
} from "@latchmap/core/vocabulary";

const drawDomain = `pml-draw-v${drawRevision}`;
const missingSubject = ":";
const drawRange = 1n << 64n;

export interface DrawAccount {
  readonly seed: string;
  readonly replicate: number;
  readonly rp: string;
  readonly account: string;
}

interface Attempt {
  readonly opportunityIndex: number;
  readonly attemptIndex: number;
}

export type DrawDecision =
  | { readonly kind: "return"; readonly opportunityIndex: number }
  | { readonly kind: "alternative" }
  | {
      readonly kind: "compatible" | "secondary-device-available";
      readonly device: string | null;
    }
  | { readonly kind: "rollout"; readonly campaign: string }
  | (Attempt & {
      readonly kind:
        | "consent"
        | "abandon"
        | "create"
        | "local-overwrite"
        | "commit"
        | "prove"
        | "retirement-consent";
      readonly device: string | null;
    })
  | { readonly kind: "recovery-eligible"; readonly method: string | null }
  | (Attempt & {
      readonly kind: "recovery-contact" | "recovery-complete";
      readonly method: string | null;
    });

function validAlias(value: string) {
  return (
    typeof value === "string" &&
    value.length <= maxAliasLength &&
    aliasPattern.test(value)
  );
}

function validIndex(index: number) {
  return Number.isSafeInteger(index) && index >= 0;
}

export function indexedDraw(
  account: DrawAccount,
  subject: string | null,
  eventKind: string,
  opportunityIndex: number,
  attemptIndex: number,
): bigint {
  const { seed, replicate, rp, account: alias } = account;
  if (
    !validAlias(seed) ||
    !validAlias(rp) ||
    !validAlias(alias) ||
    !validAlias(eventKind) ||
    (subject !== null && !validAlias(subject))
  )
    throw new RangeError("Expected bounded draw aliases");
  if (
    !validIndex(replicate) ||
    !validIndex(opportunityIndex) ||
    !validIndex(attemptIndex)
  )
    throw new RangeError("Expected nonnegative safe draw indices");

  // RFC 8785 uses ECMAScript serialization for these primitives and arrays.
  const bytes = JSON.stringify([
    drawDomain,
    seed,
    replicate,
    rp,
    alias,
    subject ?? missingSubject,
    eventKind,
    opportunityIndex,
    attemptIndex,
  ]);
  return hash("sha256", bytes, "buffer").readBigUInt64BE();
}

export function decisionDraw(
  account: DrawAccount,
  decision: DrawDecision,
): bigint {
  switch (decision.kind) {
    case "return":
      return indexedDraw(
        account,
        "account",
        decision.kind,
        decision.opportunityIndex,
        0,
      );
    case "alternative":
      return indexedDraw(account, "account", decision.kind, 0, 0);
    case "compatible":
    case "secondary-device-available":
      return indexedDraw(account, decision.device, decision.kind, 0, 0);
    case "rollout":
      return indexedDraw(account, decision.campaign, decision.kind, 0, 0);
    case "recovery-eligible":
      return indexedDraw(account, decision.method, decision.kind, 0, 0);
    case "consent":
    case "abandon":
    case "create":
    case "local-overwrite":
    case "commit":
    case "prove":
    case "retirement-consent":
      return indexedDraw(
        account,
        decision.device,
        decision.kind,
        decision.opportunityIndex,
        decision.attemptIndex,
      );
    case "recovery-contact":
    case "recovery-complete":
      return indexedDraw(
        account,
        decision.method,
        decision.kind,
        decision.opportunityIndex,
        decision.attemptIndex,
      );
  }
}

export function succeedsAt(draw: bigint, basisPoints: number): boolean {
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000)
    throw new RangeError("Expected 0 to 10000 basis points");
  if (draw < 0n || draw >= drawRange)
    throw new RangeError("Expected an unsigned 64-bit draw");
  return draw * 10_000n < BigInt(basisPoints) * drawRange;
}

export function winsDecision(
  account: DrawAccount,
  decision: DrawDecision,
  rate: number,
): boolean {
  return (
    rate === 10_000 ||
    (rate > 0 && succeedsAt(decisionDraw(account, decision), rate))
  );
}
