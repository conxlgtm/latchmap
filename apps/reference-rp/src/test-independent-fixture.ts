import { randomBytes, randomUUID } from "node:crypto";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import {
  decideAuthority,
  isEffective,
  lockAccount,
  lockPolicy,
} from "./authority-scope.ts";
import { authorityLifetime, newToken, tokenDigest } from "./authority-token.ts";
import {
  readKey,
  recordAssertion,
  transitionCeremony,
} from "./credential-store.ts";
import { initialEpoch } from "./initial-policy.ts";
import { LabFault, rpId } from "./lab-boundary.ts";
import type { StorageAccess } from "./transaction.ts";
import {
  makeAssertionOptions,
  makeRegistrationOptions,
  readAssertion,
  readRegistration,
  verifyAssertion,
  verifyRegistration,
} from "./webauthn.ts";

export interface FixtureAuthenticator {
  readonly create: (options: PublicKeyCredentialCreationOptionsJSON) => unknown;
  readonly get: (options: PublicKeyCredentialRequestOptionsJSON) => unknown;
}

export interface IndependentFixture {
  readonly original: FixtureAuthenticator;
  readonly independent: FixtureAuthenticator;
}

function notEnrolled(): never {
  throw new LabFault("LAB_INDEPENDENT_FIXTURE_NOT_ENROLLED", 3);
}

// Start with a new account. This test setup cannot enroll into an existing account or grant a session.
export async function prepareIndependentFixture(
  access: StorageAccess,
  origin: string,
  now: () => Date,
  tick: () => void,
  input: IndependentFixture,
): Promise<{ sourceId: string; independentId: string }> {
  const account = randomUUID();
  const userHandle = randomBytes(32);
  const registered = await decideAuthority(access, async (client) => {
    const epoch = await lockPolicy(client);
    const at = now();
    if (epoch !== initialEpoch || !(await isEffective(client, epoch, at)))
      return false;
    await client.query(
      `INSERT INTO latchmap_rp.accounts (rp_id,account_id,user_handle,assurance,lifecycle,created_at)
       VALUES ($1,$2,$3,'none','active',$4)`,
      [rpId, account, userHandle, at],
    );
    return true;
  });
  if (registered !== true) notEnrolled();

  async function enroll(
    device: FixtureAuthenticator,
    algorithm: -7 | -257,
    excluded: readonly Buffer[],
  ): Promise<Buffer> {
    const nonce = newToken();
    const response = readRegistration(
      await device.create(
        await makeRegistrationOptions(userHandle, nonce, [algorithm], excluded),
      ),
    );
    if (response?.nonce !== nonce) notEnrolled();
    const registration = await verifyRegistration(response, origin, [
      algorithm,
    ]);
    if (
      registration?.algorithm !== algorithm ||
      excluded.some((id) => id.equals(registration.credentialId))
    )
      notEnrolled();
    const operation = randomUUID();
    const reference = randomUUID();
    const challenge = randomUUID();
    const proofNonce = newToken();
    const issued = await decideAuthority(access, async (client) => {
      const scope = await lockAccount(client, account, now);
      if (scope?.epoch !== initialEpoch) return false;
      const expires = new Date(
        scope.at.getTime() + authorityLifetime.challenge,
      );
      await client.query(
        `WITH saved AS (
           INSERT INTO latchmap_rp.operations
             (rp_id, account_id, operation_id, purpose, request_digest, idempotency_key, policy_epoch,
              created_at, updated_at, expires_at, origin)
           VALUES ($1,$2,$3,'first_enrollment',$4,$3,$5,$6,$6,$7,$8) RETURNING operation_id
         ) INSERT INTO latchmap_rp.events (rp_id, account_id, operation_id, policy_epoch, at, next_state, reason)
         SELECT $1,$2,operation_id,$5,$6,'open','OPERATION_OPENED' FROM saved`,
        [
          rpId,
          account,
          operation,
          tokenDigest(nonce),
          scope.epoch,
          scope.at,
          expires,
          origin,
        ],
      );
      await client.query(
        `INSERT INTO latchmap_rp.credentials
           (rp_id,account_id,credential_ref,credential_id,public_key,cose_algorithm,key_parameters,signature_counter,
            transports,backup_eligible,backup_state,lifecycle,created_at,enrollment_operation)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12,$13)`,
        [
          rpId,
          account,
          reference,
          registration.credentialId,
          registration.publicKey,
          registration.algorithm,
          registration.keyParameters,
          registration.counter,
          registration.transports,
          registration.backupEligible,
          registration.backupState,
          scope.at,
          operation,
        ],
      );
      await transitionCeremony(
        client,
        scope,
        operation,
        "open",
        "pending_proof",
        reference,
      );
      await client.query(
        `INSERT INTO latchmap_rp.challenges (rp_id,account_id,challenge_id,operation_id,challenge_digest,purpose,issued_at,expires_at,origin)
         VALUES ($1,$2,$3,$4,$5,'proof',$6,$7,$8)`,
        [
          rpId,
          account,
          challenge,
          operation,
          tokenDigest(proofNonce),
          scope.at,
          expires,
          origin,
        ],
      );
      await client.query(
        `INSERT INTO latchmap_rp.challenge_credentials (rp_id,account_id,challenge_id,credential_ref) VALUES ($1,$2,$3,$4)`,
        [rpId, account, challenge, reference],
      );
      return true;
    });
    if (issued !== true) notEnrolled();

    tick();
    const assertion = readAssertion(
      await device.get(
        await makeAssertionOptions(proofNonce, [registration.credentialId]),
      ),
    );
    if (
      assertion?.nonce !== proofNonce ||
      assertion.userHandle?.equals(userHandle) !== true
    )
      notEnrolled();
    const pending = await access((client) =>
      readKey(client, registration.credentialId, "pending", account),
    );
    if (pending === undefined) notEnrolled();
    const proof = await verifyAssertion(assertion, origin, pending);
    if (proof === undefined) notEnrolled();
    const proved = await decideAuthority(access, async (client) => {
      const scope = await lockAccount(client, account, now);
      if (scope?.epoch !== initialEpoch) return false;
      const bound = [rpId, account, challenge, scope.at];
      const claim = await client.query(
        `UPDATE latchmap_rp.challenges SET state = 'claimed', claimed_at = $4, claim_id = gen_random_uuid(), claimed_credential = $5
         WHERE rp_id = $1 AND account_id = $2 AND challenge_id = $3 AND state = 'issued'
           AND issued_at < $4 AND expires_at > $4`,
        [...bound, pending.reference],
      );
      if (claim.rowCount !== 1) return false;
      await client.query(
        `UPDATE latchmap_rp.challenges SET state = 'consumed', consumed_at = $4
         WHERE rp_id = $1 AND account_id = $2 AND challenge_id = $3`,
        bound,
      );
      if (
        !(await recordAssertion(
          client,
          pending,
          proof,
          scope.at,
          "proof",
          challenge,
        ))
      )
        notEnrolled();
      await transitionCeremony(
        client,
        scope,
        operation,
        "pending_proof",
        "proved",
      );
      await transitionCeremony(client, scope, operation, "proved", "completed");
      return true;
    });
    if (proved !== true) notEnrolled();
    return registration.credentialId;
  }

  const source = await enroll(input.original, -7, []);
  const independent = await enroll(input.independent, -257, [source]);
  return {
    sourceId: source.toString("base64url"),
    independentId: independent.toString("base64url"),
  };
}
