import type { Client } from "pg";
import type {
  PolicyContext,
  PolicyKey,
  PolicyPath,
} from "../../../packages/core/src/policy-types.ts";
import {
  decidePolicy,
  registrationPreferences,
} from "../../../packages/policy/src/actions.ts";
import type { ActiveSession } from "./authority-sessions.ts";
import { authorityLifetime } from "./authority-token.ts";
import { routineEpoch, routinePolicy } from "./initial-policy.ts";
import { rpId } from "./lab-boundary.ts";

export interface CoexistenceObservation {
  readonly account: string;
  readonly source: string;
  readonly origin: string;
  readonly epoch: number;
  readonly target: number;
  readonly observedAt: number;
}

export type ReadCoexistence = () => CoexistenceObservation | undefined;

export interface RoutineKey {
  readonly reference: string;
  readonly key: PolicyKey;
  readonly lifecycle: "pending" | "active" | "quarantined" | "retired";
  readonly createdAt: Date;
  readonly provedAt: Date | null;
  readonly proofReceipt: string | null;
  readonly credentialId: Buffer;
  readonly root: boolean;
}

const candidateKey: PolicyKey = {
  alg: -257,
  type: "RSA",
  curve: null,
  modulusBits: 2048,
  exponent: 65537,
};

export function scopedKey(
  algorithm: number,
  parameters: unknown,
): PolicyKey | undefined {
  if (
    typeof parameters !== "object" ||
    parameters === null ||
    !("kty" in parameters)
  )
    return undefined;
  if (
    algorithm === -7 &&
    parameters.kty === "EC2" &&
    "curve" in parameters &&
    parameters.curve === "P-256"
  )
    return {
      alg: -7,
      type: "EC2",
      curve: "P-256",
      modulusBits: null,
      exponent: null,
    };
  if (
    algorithm === candidateKey.alg &&
    parameters.kty === "RSA" &&
    "modulusBits" in parameters &&
    parameters.modulusBits === candidateKey.modulusBits &&
    "exponent" in parameters &&
    parameters.exponent === candidateKey.exponent
  )
    return candidateKey;
  return undefined;
}

export async function routineKey(
  client: Client,
  account: string,
  reference: string,
): Promise<RoutineKey | undefined> {
  const {
    rows: [row],
  } = await client.query<{
    algorithm: number;
    parameters: unknown;
    lifecycle: RoutineKey["lifecycle"];
    created_at: Date;
    proved_at: Date | null;
    proof_receipt: string | null;
    credential_id: Buffer;
    root: boolean;
  }>(
    `SELECT k.cose_algorithm AS algorithm, k.key_parameters AS parameters, k.lifecycle, k.created_at,
            k.proved_at, k.proof_receipt, k.credential_id, (o.purpose = 'first_enrollment' AND o.state = 'completed') IS TRUE AS root
     FROM latchmap_rp.credentials k
     LEFT JOIN latchmap_rp.operations o ON (o.rp_id,o.account_id,o.operation_id) = (k.rp_id,k.account_id,k.enrollment_operation)
     WHERE k.rp_id = $1 AND k.account_id = $2 AND k.credential_ref = $3`,
    [rpId, account, reference],
  );
  if (row === undefined) return undefined;
  const key = scopedKey(row.algorithm, row.parameters);
  if (key === undefined) return undefined;
  return {
    reference,
    key,
    lifecycle: row.lifecycle,
    createdAt: row.created_at,
    provedAt: row.proved_at,
    proofReceipt: row.proof_receipt,
    credentialId: row.credential_id,
    root: row.root,
  };
}

export function freshRoutineSession(session: ActiveSession): boolean {
  return (
    session.epoch === routineEpoch &&
    session.authority === "credential" &&
    session.assurance === "uv" &&
    session.at.getTime() - session.authenticated_at.getTime() <
      authorityLifetime.stepUp
  );
}

export function separateFixture(
  session: ActiveSession,
  source: string,
  origin: string,
  read: ReadCoexistence | undefined,
): boolean {
  const witness = read?.();
  const at = session.at.getTime();
  return (
    witness !== undefined &&
    witness.account === session.account &&
    witness.source === source &&
    witness.origin === origin &&
    witness.epoch === session.epoch &&
    witness.target === candidateKey.alg &&
    witness.observedAt <= at &&
    at - witness.observedAt < authorityLifetime.idle
  );
}

function path(
  session: ActiveSession,
  subject: string,
  key: PolicyKey,
  at: Date | null,
  lifecycle: PolicyPath["lifecycle"],
): PolicyPath {
  const identity = { rp: rpId, account: session.account, subject };
  return {
    ...identity,
    key,
    lifecycle,
    assurance: {
      ...identity,
      at: at?.toISOString() ?? null,
      uv: at !== null,
      phishingResistant: at !== null,
      approved: null,
      independent: null,
    },
    authority: { ...identity, complete: true, links: [] },
  };
}

function originalPath(
  session: ActiveSession,
  original: RoutineKey,
): PolicyPath | undefined {
  if (
    !original.root ||
    original.lifecycle !== "active" ||
    original.provedAt === null ||
    original.provedAt > session.at ||
    original.reference !== session.authenticating_credential ||
    !routinePolicy.policy.document.sources.some(
      (algorithm) => algorithm === original.key.alg,
    )
  )
    return undefined;
  return path(
    session,
    original.reference,
    original.key,
    session.authenticated_at,
    "active",
  );
}

function context(
  session: ActiveSession,
  subject: PolicyPath,
  authorizer: PolicyPath,
  action: PolicyContext["action"],
): PolicyContext {
  return {
    ...subject,
    at: session.at.toISOString(),
    action,
    mode: "execute",
    profile: "lab",
    cohort: null,
    verifier: "simplewebauthn-14.1.0",
    use: { kind: "fresh" },
    authorizer,
    retirement: null,
  };
}

export function replacementChoices(
  session: ActiveSession,
  original: RoutineKey,
): readonly number[] {
  const authorized = originalPath(session, original);
  if (authorized === undefined || !freshRoutineSession(session)) return [];
  const request = context(
    session,
    path(session, "candidate", candidateKey, null, "new"),
    authorized,
    "register",
  );
  return registrationPreferences(
    routinePolicy.policy,
    { ...request, registrationOptions: { uvRequired: true } },
    [candidateKey],
    routinePolicy.anchor,
  );
}

export function allowsReplacementRegistration(
  session: ActiveSession,
  original: RoutineKey,
  candidate: PolicyKey,
  reference: string,
): boolean {
  const authorized = originalPath(session, original);
  if (authorized === undefined || !freshRoutineSession(session)) return false;
  const request = context(
    session,
    path(session, reference, candidate, session.at, "new"),
    authorized,
    "register",
  );
  return (
    decidePolicy(routinePolicy.policy, request, routinePolicy.anchor)
      .verdict === "allow"
  );
}

function replacementPath(
  session: ActiveSession,
  original: PolicyPath,
  target: RoutineKey,
  presentedAt: Date | null = target.provedAt,
): PolicyPath {
  const item = path(
    session,
    target.reference,
    target.key,
    presentedAt,
    target.lifecycle === "pending" ? "pendingProof" : "active",
  );
  return {
    ...item,
    authority: {
      ...item.authority,
      links: [
        {
          rp: original.rp,
          account: original.account,
          subject: original.subject,
          key: original.key,
          at: target.createdAt.toISOString(),
        },
      ],
    },
  };
}

export function allowsReplacementProof(
  session: ActiveSession,
  original: RoutineKey,
  target: RoutineKey,
  mode: "options" | "verified",
): boolean {
  const authorized = originalPath(session, original);
  if (
    authorized === undefined ||
    !freshRoutineSession(session) ||
    (target.lifecycle !== "pending" && target.lifecycle !== "active") ||
    (mode === "verified"
      ? target.createdAt >= session.at
      : target.createdAt > session.at)
  )
    return false;
  const item = replacementPath(session, authorized, target);
  const request = context(session, item, authorized, "proof");
  return (
    decidePolicy(
      routinePolicy.policy,
      mode === "options"
        ? { ...request, proofOptions: { uvRequired: true } }
        : {
            ...request,
            assurance: {
              ...request.assurance,
              at: session.at.toISOString(),
              uv: true,
              phishingResistant: true,
            },
          },
      routinePolicy.anchor,
    ).verdict === "allow"
  );
}

export async function allowsReplacementRetirement(
  client: Client,
  session: ActiveSession,
  original: RoutineKey,
  target: RoutineKey,
  origin: string,
): Promise<boolean> {
  const reference = session.authenticating_credential;
  if (
    !freshRoutineSession(session) ||
    reference !== target.reference ||
    reference === original.reference ||
    !original.root ||
    original.lifecycle !== "active" ||
    target.lifecycle !== "active" ||
    target.provedAt === null ||
    session.authenticated_at < target.provedAt
  )
    return false;
  const {
    rows: [sourceUse],
  } = await client.query<{ signed_at: Date | null }>(
    `SELECT max(authenticated_at) AS signed_at FROM latchmap_rp.sessions
     WHERE rp_id = $1 AND account_id = $2 AND authenticating_credential = $3 AND policy_epoch = $4
       AND origin = $5 AND assurance = 'uv' AND authenticated_at <= $6`,
    [
      rpId,
      session.account,
      original.reference,
      session.epoch,
      origin,
      session.at,
    ],
  );
  if (sourceUse?.signed_at == null) return false;
  const source = path(
    session,
    original.reference,
    original.key,
    sourceUse.signed_at,
    "active",
  );
  const authorizer = replacementPath(
    session,
    source,
    target,
    session.authenticated_at,
  );
  const replacement = replacementPath(session, source, target);
  const request = context(session, source, authorizer, "retire");
  return (
    decidePolicy(
      routinePolicy.policy,
      {
        ...request,
        retirement: {
          consented: true,
          continuity: "confirmed",
          replacement: {
            ...replacement,
            persistedAt: target.createdAt.toISOString(),
            usable: "yes",
          },
        },
      },
      routinePolicy.anchor,
    ).verdict === "allow"
  );
}
