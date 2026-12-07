import assert from "node:assert/strict";
import type { Client, QueryResultRow } from "pg";

const rp = "storage-constraints-a.invalid";
const otherRp = "storage-constraints-b.invalid";
const uuid = (suffix: number) =>
  `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const account = uuid(1);
const otherAccount = uuid(2);
const credential = uuid(3);
const otherCredential = uuid(4);
const session = uuid(5);
const otherSession = uuid(6);
const otherOperation = uuid(7);
const at = "2026-01-01T00:00:00Z";
const expiry = "2026-01-01T00:05:00Z";
const digest = Buffer.alloc(32, 0xa1);
const otherDigest = Buffer.alloc(32, 0xb2);
const handle = Buffer.alloc(64, 0x81);
handle[0] = 0;
handle[63] = 0xff;
const credentialId = Buffer.alloc(1023, 0x82);
credentialId[0] = 0;
credentialId[1022] = 0xff;
const shortId = Buffer.from([0xff, 0, 0x80]);
const publicKey = Buffer.from([0, 0xff, 0x80, 0, 0x55]);
const maxCounter = "4294967295";

function sqlState(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

async function sql<Row extends QueryResultRow = QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[] = [],
) {
  try {
    return await client.query<Row>(text, values);
  } catch (error) {
    throw new Error(
      `Storage statement failed (${sqlState(error) ?? "unknown SQLSTATE"}): ${text}`,
      { cause: error },
    );
  }
}

async function expectSqlState(
  client: Client,
  expected: string,
  label: string,
  text: string,
  values: unknown[] = [],
) {
  const actual = await client
    .query(text, values)
    .then(() => undefined, sqlState);
  assert.equal(actual, expected, label);
}

async function checkPolicy(owner: Client) {
  await sql(owner, "BEGIN");
  for (const [scope, headDigest] of [
    [rp, digest],
    [otherRp, otherDigest],
  ] as const) {
    await sql(
      owner,
      `INSERT INTO latchmap_rp.policy_state
      (rp_id, epoch, head_revision, head_digest, restore_state)
      VALUES ($1, 1, 'initial', $2, 'verified')`,
      [scope, headDigest],
    );
    await sql(
      owner,
      `INSERT INTO latchmap_rp.policy_history
      (rp_id, epoch, revision, digest, effective_at, kind, document)
      VALUES ($1, 1, 'initial', $2, $3, 'ordinary', '{}'::jsonb)`,
      [scope, headDigest, at],
    );
  }
  await sql(owner, "COMMIT");

  const readHead = `SELECT epoch, head_revision, head_digest FROM latchmap_rp.policy_state WHERE rp_id = $1`;
  const checkHead = async () => {
    const { rows } = await sql<{
      epoch: number;
      head_revision: string;
      head_digest: Buffer;
    }>(owner, readHead, [rp]);
    assert.equal(rows.length, 1);
    assert(rows[0]);
    assert.equal(rows[0].epoch, 1);
    assert.equal(rows[0].head_revision, "initial");
    assert(
      rows[0].head_digest.equals(digest),
      "The committed head digest changed",
    );
  };
  await checkHead();
  for (const [epoch, revision, headDigest] of [
    [2, "initial", digest],
    [1, "different", digest],
    [1, "initial", otherDigest],
  ] as const) {
    await sql(owner, "BEGIN");
    const result = await sql(
      owner,
      `UPDATE latchmap_rp.policy_state
      SET epoch = $2, head_revision = $3, head_digest = $4 WHERE rp_id = $1`,
      [rp, epoch, revision, headDigest],
    );
    assert.equal(result.rowCount, 1);
    await expectSqlState(
      owner,
      "23503",
      "Commit must reject an inconsistent policy head",
      "COMMIT",
    );
    await checkHead();
  }
}

const insertAccount = `INSERT INTO latchmap_rp.accounts
  (rp_id, account_id, user_handle, assurance, lifecycle, created_at)
  VALUES ($1, $2, $3, 'uv', 'active', $4)`;
const insertCredential = `INSERT INTO latchmap_rp.credentials
  (rp_id, account_id, credential_ref, credential_id, public_key, cose_algorithm,
   key_parameters, signature_counter, backup_eligible, backup_state, lifecycle, created_at, proved_at)
  VALUES ($1, $2, $3, $4, $5, -7, '{}'::jsonb, $6, $7, $8, 'active', $9, $9)`;

async function checkIdentity(owner: Client) {
  await sql(owner, insertAccount, [rp, account, handle, at]);
  await expectSqlState(
    owner,
    "23505",
    "An RP cannot reuse a user handle",
    insertAccount,
    [rp, otherAccount, handle, at],
  );
  await sql(owner, insertAccount, [
    rp,
    otherAccount,
    Buffer.alloc(32, 0x83),
    at,
  ]);
  await sql(owner, insertAccount, [otherRp, account, handle, at]);

  await sql(owner, insertCredential, [
    rp,
    account,
    credential,
    credentialId,
    publicKey,
    maxCounter,
    true,
    true,
    at,
  ]);
  await expectSqlState(
    owner,
    "23505",
    "A credential ID cannot have two owners in an RP",
    insertCredential,
    [
      rp,
      otherAccount,
      otherCredential,
      credentialId,
      publicKey,
      "0",
      false,
      false,
      at,
    ],
  );
  await sql(owner, insertCredential, [
    otherRp,
    account,
    credential,
    credentialId,
    publicKey,
    "0",
    false,
    false,
    at,
  ]);
  await sql(owner, insertCredential, [
    rp,
    otherAccount,
    otherCredential,
    shortId,
    publicKey,
    "0",
    false,
    false,
    at,
  ]);
  await sql(
    owner,
    `UPDATE latchmap_rp.credentials SET transports = $4
    WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, otherAccount, otherCredential, ["usb", "internal"]],
  );
  await expectSqlState(
    owner,
    "23514",
    "The trusted counter cannot go backward",
    `UPDATE latchmap_rp.credentials SET signature_counter = 0
     WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential],
  );

  await expectSqlState(
    owner,
    "23514",
    "The unsigned counter rejects one past its maximum",
    `UPDATE latchmap_rp.credentials
    SET signature_counter = $4 WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential, "4294967296"],
  );
  await expectSqlState(
    owner,
    "23514",
    "Backup state requires backup eligibility",
    `UPDATE latchmap_rp.credentials
    SET backup_eligible = $4 WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential, false],
  );
  await expectSqlState(
    owner,
    "23514",
    "A credential ID cannot exceed 1023 bytes",
    `UPDATE latchmap_rp.credentials
    SET credential_id = $4 WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential, Buffer.alloc(1024)],
  );
  await expectSqlState(
    owner,
    "23514",
    "Public key bytes cannot exceed the declared storage limit",
    `UPDATE latchmap_rp.credentials SET public_key = $4
     WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential, Buffer.alloc(65_537)],
  );
  await expectSqlState(
    owner,
    "23514",
    "A user handle cannot exceed 64 bytes",
    insertAccount,
    [rp, uuid(8), Buffer.alloc(65), at],
  );
  await expectSqlState(
    owner,
    "23514",
    "Account assurance must be a known value",
    `UPDATE latchmap_rp.accounts
    SET assurance = $3 WHERE rp_id = $1 AND account_id = $2`,
    [rp, account, "unknown"],
  );

  const lookup = `SELECT a.user_handle, c.credential_id, c.public_key, c.signature_counter, c.transports
    FROM latchmap_rp.accounts AS a JOIN latchmap_rp.credentials AS c USING (rp_id, account_id)
    WHERE a.rp_id = $1 AND a.account_id = $2 AND c.credential_ref = $3`;
  type IdentityRow = {
    user_handle: Buffer;
    credential_id: Buffer;
    public_key: Buffer;
    signature_counter: string;
    transports: string[] | null;
  };
  const { rows } = await sql<IdentityRow>(owner, lookup, [
    rp,
    account,
    credential,
  ]);
  assert.equal(rows.length, 1);
  assert(rows[0]);
  assert(rows[0].user_handle.equals(handle), "User handle bytes changed");
  assert(
    rows[0].credential_id.equals(credentialId),
    "Credential ID bytes changed",
  );
  assert(rows[0].public_key.equals(publicKey), "Public key bytes changed");
  assert.equal(rows[0].signature_counter, maxCounter);
  assert.equal(rows[0].transports, null);
  const { rows: short } = await sql<IdentityRow>(owner, lookup, [
    rp,
    otherAccount,
    otherCredential,
  ]);
  assert.equal(short.length, 1);
  assert(short[0]);
  assert(
    short[0].credential_id.equals(shortId),
    "Short credential ID bytes changed",
  );
  assert.deepEqual(short[0].transports, ["usb", "internal"]);

  await sql(owner, "BEGIN");
  try {
    // Check index eligibility without asserting the production planner's cost estimate.
    await sql(owner, "SET LOCAL enable_seqscan = off");
    const plan = await sql<{ "QUERY PLAN": string }>(
      owner,
      `EXPLAIN (COSTS OFF) SELECT credential_ref FROM latchmap_rp.credentials
       WHERE rp_id = $1 AND credential_id = $2`,
      [rp, credentialId],
    );
    assert(
      plan.rows.some((row) =>
        row["QUERY PLAN"].includes("credentials_rp_id_credential_id_key"),
      ),
      "The scoped binary lookup cannot use the unique credential index",
    );
  } finally {
    await sql(owner, "ROLLBACK");
  }
}

async function checkReferences(owner: Client) {
  const insertSession = `INSERT INTO latchmap_rp.sessions
    (rp_id, account_id, session_id, token_digest, csrf_digest, authenticating_credential,
     assurance, policy_epoch, authenticated_at, last_seen_at, idle_expires_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, 'uv', 1, $7, $7, $8, $8)`;
  const sessionParams = [
    rp,
    account,
    session,
    digest,
    otherDigest,
    credential,
    at,
    expiry,
  ];
  await expectSqlState(
    owner,
    "23503",
    "A session cannot authenticate with another owner's credential",
    insertSession,
    [rp, account, session, digest, otherDigest, otherCredential, at, expiry],
  );
  await sql(owner, insertSession, sessionParams);
  await sql(owner, insertSession, [
    rp,
    otherAccount,
    otherSession,
    otherDigest,
    digest,
    otherCredential,
    at,
    expiry,
  ]);
  const insertOperation = `INSERT INTO latchmap_rp.operations
    (rp_id, account_id, operation_id, purpose, source_credential, authority_session, request_digest,
     idempotency_key, state, policy_epoch, created_at, updated_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', 1, $9, $9, $10)`;
  const operation = uuid(9);
  const idempotency = uuid(10);
  await expectSqlState(
    owner,
    "23503",
    "A migration cannot use another owner's source credential",
    insertOperation,
    [
      rp,
      account,
      operation,
      "migration",
      otherCredential,
      session,
      digest,
      idempotency,
      at,
      expiry,
    ],
  );
  await expectSqlState(
    owner,
    "23503",
    "A migration cannot use another owner's session",
    insertOperation,
    [
      rp,
      account,
      operation,
      "migration",
      credential,
      otherSession,
      digest,
      idempotency,
      at,
      expiry,
    ],
  );
  await sql(owner, insertOperation, [
    rp,
    account,
    operation,
    "migration",
    credential,
    session,
    digest,
    idempotency,
    at,
    expiry,
  ]);
  await sql(owner, insertOperation, [
    rp,
    otherAccount,
    otherOperation,
    "migration",
    otherCredential,
    otherSession,
    digest,
    idempotency,
    at,
    expiry,
  ]);
  await expectSqlState(
    owner,
    "23503",
    "A session cannot use another owner's authority operation",
    `UPDATE latchmap_rp.sessions
    SET authenticating_credential = NULL, authority_operation = $4
    WHERE rp_id = $1 AND account_id = $2 AND session_id = $3`,
    [rp, account, session, otherOperation],
  );
}

async function checkRuntimeGrants(runtime: Client) {
  await expectSqlState(
    runtime,
    "42501",
    "Runtime cannot change credential bytes",
    `UPDATE latchmap_rp.credentials
    SET public_key = $4 WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, account, credential, shortId],
  );
  await expectSqlState(
    runtime,
    "42501",
    "Runtime cannot edit policy history",
    `UPDATE latchmap_rp.policy_history
    SET document = $3 WHERE rp_id = $1 AND epoch = $2`,
    [rp, 1, { changed: true }],
  );

  await sql(runtime, "BEGIN");
  try {
    await expectSqlState(
      runtime,
      "42501",
      "Runtime cannot change the run marker",
      "UPDATE latchmap_lab_meta.run_marker SET run_id = $1",
      ["invalid-storage-constraints-marker"],
    );
  } finally {
    await sql(runtime, "ROLLBACK");
  }
}

async function checkDurableTransitions(owner: Client, runtime: Client) {
  const target = uuid(11);
  const after = "2026-01-01T00:06:00Z";
  await sql(
    owner,
    `INSERT INTO latchmap_rp.credentials
     (rp_id, account_id, credential_ref, credential_id, public_key, cose_algorithm,
      key_parameters, signature_counter, backup_eligible, backup_state, lifecycle, created_at)
     VALUES ($1,$2,$3,$4,$5,-7,'{}',0,false,false,'pending',$6)`,
    [rp, otherAccount, target, Buffer.from([0, 255, 1]), publicKey, at],
  );
  const pending = `UPDATE latchmap_rp.operations
    SET state = 'pending_proof', target_credential = $4, updated_at = $5
    WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3`;
  await expectSqlState(
    runtime,
    "23514",
    "An open reservation cannot accept registration at its expiry",
    pending,
    [rp, otherAccount, otherOperation, target, expiry],
  );
  await sql(runtime, pending, [rp, otherAccount, otherOperation, target, at]);
  await sql(
    runtime,
    `UPDATE latchmap_rp.credentials
    SET lifecycle = 'active', proved_at = $4
    WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [rp, otherAccount, target, after],
  );
  const proof = await sql<{ state: string }>(
    runtime,
    `UPDATE latchmap_rp.operations
    SET state = 'proved', updated_at = $4
    WHERE rp_id = $1 AND account_id = $2 AND operation_id = $3 RETURNING state`,
    [rp, otherAccount, otherOperation, after],
  );
  assert.deepEqual(proof.rows, [{ state: "proved" }]);

  const scope = [rp, account, credential];
  await sql(
    runtime,
    `UPDATE latchmap_rp.credentials SET lifecycle = 'retired', retired_at = $4
    WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    [...scope, expiry],
  );
  await expectSqlState(
    runtime,
    "23514",
    "The runtime cannot restore a retired credential",
    `UPDATE latchmap_rp.credentials SET lifecycle = 'active', retired_at = NULL
     WHERE rp_id = $1 AND account_id = $2 AND credential_ref = $3`,
    scope,
  );
}

export async function checkStorageConstraints(
  owner: Client,
  runtime: Client,
): Promise<void> {
  await checkPolicy(owner);
  await checkIdentity(owner);
  await checkReferences(owner);
  await checkRuntimeGrants(runtime);
  await checkDurableTransitions(owner, runtime);
}
