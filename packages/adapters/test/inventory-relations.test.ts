import { expect, test } from "vitest";
import { inventory, type InventoryData } from "../src/contracts/inventory.ts";

const rp = "r";
const account = "01";
const first = "2024-02-29T01:00:00Z";
const later = "2024-02-29T01:00:00.001Z";
const asOf = "2026-07-01T00:00:00Z";
const future = "2026-07-01T00:00:00.001Z";
const owner = { rp, account };
const person: InventoryData["accounts"][number] = {
  ...owner,
  assurance: "profile",
  coverage: "inherit",
};
const credential: InventoryData["credentials"][number] = {
  ...owner,
  credential: "key",
  alg: -2147483648,
  state: "active",
  persisted: null,
  usable: "unknown",
  lastAssertion: null,
  evidence: [],
  curve: null,
  createdAt: first,
};
const method: InventoryData["methods"][number] = {
  ...owner,
  method: "desk",
  kind: "recovery",
  status: "unknown",
  assurance: null,
  independent: "unknown",
  evidence: [],
};
const session: InventoryData["sessions"][number] = {
  ...owner,
  authority: null,
  count: 1,
  since: first,
  until: future,
  incidentExposure: "unknown",
  evidence: [],
};
const proof: InventoryData["evidence"][number] = {
  id: "e",
  claim: "assert",
  subject: "key",
  source: "lab",
  class: "imported-account-fact",
  subtype: null,
  at: later,
  expiresAt: "2025-01-01T00:00:00Z",
  outcome: "positive",
  scope: { rp, alg: credential.alg, environment: "lab" },
  confidence: "low",
  rationale: "Historical assertion in the lab.",
  artifactDigest: null,
};
const asserted = {
  ...credential,
  lastAssertion: later,
  environment: "lab",
  evidence: [proof.id],
};
const approval = {
  ...proof,
  id: "approval",
  claim: "approve-method",
  subject: method.method,
};
const approved = {
  ...method,
  status: "approved",
  evidence: [approval.id],
} as const;
const snapshot: InventoryData["snapshot"] = {
  asOf,
  scope: [rp, "R"],
  sourceClass: "synthetic",
  accountUniverse: null,
  coverage: {
    accounts: "partial",
    credentials: "partial",
    methods: "unknown",
    evidence: "unknown",
    sessions: "unknown",
  },
  mappingRevision: "test",
  aliasNamespace: "synthetic",
};
const base = {
  kind: "inventory",
  schemaVersion: "1.0",
  snapshot,
  accounts: [person],
  credentials: [],
  methods: [],
  evidence: [],
  sessions: [],
} satisfies InventoryData;

function rejects(
  changes: Partial<InventoryData>,
  message: string,
  ...path: (string | number)[]
) {
  const result = inventory.safeParse({ ...base, ...changes });
  expect(result.error?.issues).toContainEqual(
    expect.objectContaining({ message, path }),
  );
}

test("similar accounts and credentials stay distinct across scopes", () => {
  const parsed = inventory.parse({
    ...base,
    snapshot: { ...snapshot, accountUniverse: 6 },
    accounts: [person, { ...person, rp: "R" }, { ...person, account: "1" }],
    credentials: [
      credential,
      { ...credential, rp: "R", alg: null },
      { ...credential, credential: "KEY" },
    ],
    methods: [method, { ...method, account: "1" }],
  });
  expect(parsed.accounts.map((row) => [row.rp, row.account])).toEqual([
    [rp, "01"],
    ["R", "01"],
    [rp, "1"],
  ]);
  expect(
    parsed.credentials.map((row) => [
      row.rp,
      row.credential,
      row.alg,
      row.curve,
    ]),
  ).toEqual([
    [rp, "key", -2147483648, null],
    ["R", "key", null, null],
    [rp, "KEY", -2147483648, null],
  ]);
  expect(parsed.snapshot.accountUniverse).toBe(6);
});

test("complete account coverage accounts for the entire declared universe", () => {
  const complete = {
    ...snapshot,
    coverage: { ...snapshot.coverage, accounts: "complete" },
  } as const;
  rejects(
    { snapshot: { ...complete, accountUniverse: 2 } },
    "INCOMPLETE_ACCOUNT_UNIVERSE",
    "snapshot",
    "accountUniverse",
  );
  for (const accountUniverse of [null, 1]) {
    expect(
      inventory.parse({ ...base, snapshot: { ...complete, accountUniverse } })
        .snapshot.accountUniverse,
    ).toBe(accountUniverse);
  }
  expect(
    inventory.parse({
      ...base,
      snapshot: {
        ...snapshot,
        accountUniverse: 2,
        coverage: { ...snapshot.coverage, accounts: "unknown" },
      },
    }).snapshot.accountUniverse,
  ).toBe(2);
});

test("a repeated ID cannot replace a row or transfer its owner", () => {
  const accounts = [person, { ...person, account: "1" }];
  rejects(
    { accounts: [...accounts, person] },
    "DUPLICATE_ACCOUNT",
    "accounts",
    2,
    "account",
  );
  rejects(
    { accounts, credentials: [credential, { ...credential, account: "1" }] },
    "DUPLICATE_CREDENTIAL",
    "credentials",
    1,
    "credential",
  );
  rejects(
    { methods: [method, method] },
    "DUPLICATE_METHOD",
    "methods",
    1,
    "method",
  );
  rejects(
    { evidence: [proof, { ...proof, outcome: "negative" }] },
    "DUPLICATE_EVIDENCE",
    "evidence",
    1,
    "id",
  );
  rejects(
    { accounts, snapshot: { ...snapshot, accountUniverse: 1 } },
    "ACCOUNT_UNIVERSE_TOO_SMALL",
    "snapshot",
    "accountUniverse",
  );
});

test("RP membership does not establish account ownership", () => {
  rejects(
    { accounts: [{ ...person, rp: "x" }] },
    "UNDECLARED_RP",
    "accounts",
    0,
    "rp",
  );
  rejects(
    { credentials: [{ ...credential, rp: "R" }] },
    "UNKNOWN_ACCOUNT",
    "credentials",
    0,
    "account",
  );
  rejects(
    { methods: [{ ...method, account: "1" }] },
    "UNKNOWN_ACCOUNT",
    "methods",
    0,
    "account",
  );
  rejects(
    { sessions: [{ ...session, rp: "R" }] },
    "UNKNOWN_ACCOUNT",
    "sessions",
    0,
    "account",
  );
  rejects(
    { evidence: [{ ...proof, scope: { ...proof.scope, rp: "x" } }] },
    "UNDECLARED_RP",
    "evidence",
    0,
    "scope",
    "rp",
  );
  rejects(
    { evidence: [{ ...proof, account: "1" }] },
    "UNKNOWN_ACCOUNT",
    "evidence",
    0,
    "account",
  );
  rejects(
    { evidence: [{ ...proof, account, scope: { ...proof.scope, rp: null } }] },
    "EVIDENCE_SCOPE_MISMATCH",
    "evidence",
    0,
    "scope",
    "rp",
  );
});

test("every explicit evidence ID resolves, including IDs on unverified paths", () => {
  rejects(
    { credentials: [{ ...credential, evidence: ["absent"] }] },
    "UNKNOWN_EVIDENCE",
    "credentials",
    0,
    "evidence",
  );
  rejects(
    { methods: [{ ...method, evidence: ["absent"] }] },
    "UNKNOWN_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  rejects(
    { sessions: [{ ...session, evidence: ["absent"] }] },
    "UNKNOWN_EVIDENCE",
    "sessions",
    0,
    "evidence",
  );
});

test("observed times cannot follow the snapshot or reverse known event order", () => {
  rejects(
    { accounts: [{ ...person, lastActivity: future }] },
    "INVALID_CHRONOLOGY",
    "accounts",
    0,
    "lastActivity",
  );
  rejects(
    { credentials: [{ ...credential, createdAt: future }] },
    "INVALID_CHRONOLOGY",
    "credentials",
    0,
    "createdAt",
  );
  rejects(
    { credentials: [{ ...asserted, lastAssertion: future }] },
    "INVALID_CHRONOLOGY",
    "credentials",
    0,
    "lastAssertion",
  );
  for (const lastAssertion of [
    "2024-02-29T00:59:59.999Z",
    "2024-02-29T01:00:00.0Z",
  ]) {
    rejects(
      {
        credentials: [{ ...asserted, lastAssertion }],
        evidence: [{ ...proof, at: lastAssertion }],
      },
      "INVALID_CHRONOLOGY",
      "credentials",
      0,
      "lastAssertion",
    );
  }
  rejects(
    { evidence: [{ ...proof, at: future, expiresAt: null }] },
    "INVALID_CHRONOLOGY",
    "evidence",
    0,
    "at",
  );
  rejects(
    { methods: [{ ...method, lastVerified: future }] },
    "INVALID_CHRONOLOGY",
    "methods",
    0,
    "lastVerified",
  );
  rejects(
    { methods: [{ ...method, lastVerified: later, expiresAt: later }] },
    "INVALID_CHRONOLOGY",
    "methods",
    0,
    "expiresAt",
  );
  rejects(
    { sessions: [{ ...session, since: future, until: null }] },
    "INVALID_CHRONOLOGY",
    "sessions",
    0,
    "since",
  );
  rejects(
    { sessions: [{ ...session, until: first }] },
    "INVALID_CHRONOLOGY",
    "sessions",
    0,
    "until",
  );
  expect(
    inventory.parse({ ...base, sessions: [{ ...session, since: asOf }] })
      .sessions[0]?.until,
  ).toBe(future);
});

test("a stale success and an independent failure remain two dated records", () => {
  const observation = {
    ...proof,
    class: "observed",
    subtype: "virtual-browser",
  } as const;
  const parsed = inventory.parse({
    ...base,
    credentials: [{ ...asserted, evidence: ["e", "f"] }],
    evidence: [observation, { ...proof, id: "f", outcome: "negative" }],
  });
  expect(parsed.credentials[0]?.lastAssertion).toBe(later);
  expect(parsed.evidence.map(({ id, outcome }) => [id, outcome])).toEqual([
    ["e", "positive"],
    ["f", "negative"],
  ]);
});

test("lastAssertion reconciles the latest qualifying cited success", () => {
  const newer = { ...proof, id: "a-new", at: "2024-02-29T01:00:00.002Z" };
  const cited = { ...asserted, evidence: [newer.id, proof.id] };
  const evidence = [newer, proof];
  rejects(
    { credentials: [cited], evidence },
    "INVALID_PROOF_STATE",
    "credentials",
    0,
    "lastAssertion",
  );
  rejects(
    {
      credentials: [{ ...cited, state: "pendingProof", lastAssertion: null }],
      evidence,
    },
    "INVALID_PROOF_STATE",
    "credentials",
    0,
    "lastAssertion",
  );
  expect(
    inventory.parse({
      ...base,
      credentials: [{ ...cited, lastAssertion: newer.at }],
      evidence,
    }).credentials[0]?.lastAssertion,
  ).toBe(newer.at);
  for (const laterRecord of [
    { ...newer, outcome: "negative" } as const,
    { ...newer, outcome: "inconclusive" } as const,
    { ...newer, class: "assumption" } as const,
    { ...newer, scope: { ...newer.scope, environment: "other" } },
  ]) {
    expect(
      inventory.parse({
        ...base,
        credentials: [cited],
        evidence: [laterRecord, proof],
      }).credentials[0]?.lastAssertion,
    ).toBe(later);
  }
  expect(
    inventory.parse({ ...base, credentials: [asserted], evidence })
      .credentials[0]?.lastAssertion,
  ).toBe(later);
  expect(
    inventory.parse({ ...base, credentials: [credential], evidence })
      .credentials[0]?.lastAssertion,
  ).toBeNull();
});

test("richer proof does not fill missing credential fields", () => {
  const unknown = { ...asserted, alg: null, environment: null };
  const parsed = inventory.parse({
    ...base,
    credentials: [unknown],
    evidence: [proof],
  });
  expect(parsed.credentials[0]).toMatchObject({
    lastAssertion: later,
    alg: null,
    environment: null,
  });
  rejects(
    {
      credentials: [unknown],
      evidence: [
        {
          ...proof,
          scope: { ...proof.scope, alg: { state: "not-applicable" } },
        },
      ],
    },
    "MISSING_PATH_EVIDENCE",
    "credentials",
    0,
    "evidence",
  );
  rejects(
    {
      credentials: [unknown],
      evidence: [
        {
          ...proof,
          scope: { ...proof.scope, environment: { state: "not-applicable" } },
        },
      ],
    },
    "MISSING_PATH_EVIDENCE",
    "credentials",
    0,
    "evidence",
  );
});

const falseProofs: [string, InventoryData["evidence"][number]][] = [
  ["registration", { ...proof, claim: "register" }],
  ["wrong date", { ...proof, at: first }],
  ["inconclusive", { ...proof, outcome: "inconclusive" }],
  ["negative", { ...proof, outcome: "negative" }],
  ["unknown RP scope", { ...proof, scope: { ...proof.scope, rp: null } }],
  [
    "inapplicable RP scope",
    { ...proof, scope: { ...proof.scope, rp: { state: "not-applicable" } } },
  ],
  ["another algorithm", { ...proof, scope: { ...proof.scope, alg: -7 } }],
  [
    "unknown evidence algorithm",
    { ...proof, scope: { ...proof.scope, alg: null } },
  ],
  [
    "unknown evidence environment",
    { ...proof, scope: { ...proof.scope, environment: null } },
  ],
  [
    "another environment",
    { ...proof, scope: { ...proof.scope, environment: "elsewhere" } },
  ],
  ["standard", { ...proof, class: "standard" }],
  ["documentation", { ...proof, class: "vendor-documentation" }],
  ["assumption", { ...proof, class: "assumption" }],
  ["modeled outcome", { ...proof, class: "modeled-outcome" }],
  ["storage only", { ...proof, class: "observed", subtype: "storage-only" }],
  ["server only", { ...proof, class: "observed", subtype: "server-only" }],
];
test.each(falseProofs)(
  "%s cannot establish a successful assertion",
  (_, record) => {
    rejects(
      { credentials: [asserted], evidence: [record] },
      "MISSING_PATH_EVIDENCE",
      "credentials",
      0,
      "evidence",
    );
  },
);

test("a valid reference does not excuse another out-of-scope reference", () => {
  const changes = {
    accounts: [person, { ...person, account: "1" }],
    credentials: [{ ...asserted, evidence: ["e", "f"] }],
  };
  for (const other of [
    { ...proof, subject: "another-key" },
    { ...proof, scope: { ...proof.scope, rp: "R" } },
    { ...proof, account: "1" },
  ])
    rejects(
      { ...changes, evidence: [proof, { ...other, id: "f" }] },
      "EVIDENCE_SCOPE_MISMATCH",
      "credentials",
      0,
      "evidence",
    );
});

test("an explicit account on unreferenced credential evidence must match its owner", () => {
  const accounts = [person, { ...person, account: "1" }];
  for (const claim of [
    "register",
    "assert",
    "independent-authority",
    "persist-credential",
    "reachable-credential",
  ]) {
    rejects(
      {
        accounts,
        credentials: [credential],
        evidence: [{ ...proof, claim, account: "1" }],
      },
      "EVIDENCE_SCOPE_MISMATCH",
      "evidence",
      0,
      "account",
    );
  }
  const methodRecord = {
    ...approval,
    account: "1",
    subject: credential.credential,
  };
  const parsed = inventory.parse({
    ...base,
    accounts,
    credentials: [credential],
    methods: [{ ...method, method: credential.credential, account: "1" }],
    evidence: [methodRecord],
  });
  expect(parsed.evidence[0]?.account).toBe("1");
});

test("backup flags, persistence and enrollment do not prove use", () => {
  rejects(
    {
      credentials: [
        { ...credential, backupState: true, backupEligible: false },
      ],
    },
    "INVALID_BACKUP_FLAGS",
    "credentials",
    0,
    "backupState",
  );
  rejects(
    {
      credentials: [{ ...asserted, state: "pendingProof" }],
      evidence: [proof],
    },
    "INVALID_PROOF_STATE",
    "credentials",
    0,
    "lastAssertion",
  );
  rejects(
    {
      credentials: [{ ...asserted, usable: "yes", persisted: false }],
      evidence: [proof],
    },
    "INVALID_PROOF_STATE",
    "credentials",
    0,
    "lastAssertion",
  );
  const parsed = inventory.parse({
    ...base,
    credentials: [
      {
        ...credential,
        state: "pendingProof",
        persisted: true,
        backupState: true,
        backupEligible: null,
        evidence: ["e", "saved"],
      },
    ],
    evidence: [
      { ...proof, claim: "register" },
      { ...proof, claim: "persist-credential", id: "saved" },
    ],
  });
  expect(parsed.credentials[0]).toMatchObject({
    state: "pendingProof",
    persisted: true,
    usable: "unknown",
    lastAssertion: null,
  });
  expect(
    inventory.parse({
      ...base,
      credentials: [{ ...asserted, state: "revoked", persisted: false }],
      evidence: [proof],
    }).credentials[0]?.lastAssertion,
  ).toBe(later);
});

test("persistence and reachability each need their own scoped positive witness", () => {
  const saved = {
    ...proof,
    claim: "persist-credential",
    id: "saved",
    at: first,
  };
  const reachable = {
    ...proof,
    claim: "reachable-credential",
    id: "reachable",
  };
  const evidence = [saved, reachable];
  const row = {
    ...credential,
    environment: "lab",
    persisted: true,
    usable: "yes",
  } as const;
  for (const bad of [
    [{ ...saved, claim: "register" }, reachable],
    [saved, { ...reachable, claim: "register" }],
    [{ ...saved, outcome: "negative" } as const, reachable],
    [saved, { ...reachable, class: "assumption" } as const],
    [{ ...saved, scope: { ...saved.scope, alg: -7 } }, reachable],
    [{ ...saved, at: "2024-02-28T23:59:59Z" }, reachable],
    [saved, { ...reachable, at: "2024-02-28T23:59:59Z" }],
    [saved, { ...reachable, scope: { ...reachable.scope, environment: null } }],
  ]) {
    rejects(
      {
        credentials: [{ ...row, evidence: ["saved", "reachable"] }],
        evidence: bad,
      },
      "MISSING_PATH_EVIDENCE",
      "credentials",
      0,
      "evidence",
    );
  }
  rejects(
    { credentials: [{ ...row, evidence: [] }], evidence },
    "MISSING_PATH_EVIDENCE",
    "credentials",
    0,
    "evidence",
  );
  expect(
    inventory.parse({
      ...base,
      credentials: [{ ...row, evidence: ["saved", "reachable"] }],
      evidence,
    }).credentials[0],
  ).toMatchObject({ persisted: true, usable: "yes", lastAssertion: null });
  expect(
    inventory.parse({
      ...base,
      credentials: [{ ...credential, evidence: ["saved", "reachable"] }],
      evidence,
    }).credentials[0],
  ).toMatchObject({ persisted: null, usable: "unknown" });
});

test("requires adverse facts that supersede a cited credential fact in the same scope", () => {
  const reachable = {
    ...proof,
    claim: "reachable-credential",
    expiresAt: null,
  };
  const adverse = {
    ...reachable,
    id: "unlinked",
    at: asOf,
    outcome: "negative",
  } as const;
  const row = { ...asserted, lastAssertion: null, usable: "yes" } as const;
  for (const record of [
    adverse,
    { ...adverse, account, at: later, outcome: "inconclusive" } as const,
    { ...adverse, at: "2024-02-29T01:00:00.002Z", expiresAt: asOf },
  ]) {
    rejects(
      { credentials: [row], evidence: [reachable, record] },
      "UNLINKED_ADVERSE_EVIDENCE",
      "credentials",
      0,
      "evidence",
    );
  }

  const irrelevant = [
    { ...adverse, id: "older", at: first },
    { ...adverse, id: "expired-tie", at: later, expiresAt: asOf },
    { ...adverse, id: "other-path", subject: "another" },
    {
      ...adverse,
      id: "other-environment",
      scope: { ...proof.scope, environment: "other" },
    },
    { ...adverse, id: "other-algorithm", scope: { ...proof.scope, alg: -7 } },
    { ...adverse, id: "other-rp", scope: { ...proof.scope, rp: "R" } },
    { ...adverse, id: "storage", class: "observed", subtype: "storage-only" },
    { ...adverse, id: "server", class: "observed", subtype: "server-only" },
    { ...adverse, id: "unrelated-positive", outcome: "positive" },
  ];
  expect(
    inventory
      .parse({
        ...base,
        credentials: [row],
        evidence: [reachable, ...irrelevant],
      })
      .evidence.map((record) => record.id),
  ).toEqual([reachable.id, ...irrelevant.map((record) => record.id)]);
  expect(
    inventory.parse({
      ...base,
      credentials: [{ ...row, evidence: [reachable.id, adverse.id] }],
      evidence: [reachable, adverse],
    }).credentials[0]?.evidence,
  ).toContain(adverse.id);
});

test("method approval and method verification have separate evidence", () => {
  const verified = {
    ...approved,
    evidence: [approval.id],
    lastVerified: later,
  };
  const verification = { ...approval, id: "v", claim: "verify-method" };
  rejects(
    { methods: [verified], evidence: [approval] },
    "MISSING_PATH_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  rejects(
    { methods: [{ ...verified, evidence: ["v"] }], evidence: [verification] },
    "MISSING_PATH_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  rejects(
    {
      methods: [{ ...verified, evidence: ["v", approval.id] }],
      evidence: [approval, { ...verification, at: first }],
    },
    "MISSING_PATH_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  rejects(
    {
      methods: [{ ...verified, evidence: ["v", approval.id] }],
      evidence: [
        approval,
        { ...verification, class: "observed", subtype: "storage-only" },
      ],
    },
    "MISSING_PATH_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  const parsed = inventory.parse({
    ...base,
    methods: [{ ...verified, evidence: ["v", approval.id], expiresAt: future }],
    evidence: [approval, verification],
  });
  expect(parsed.methods[0]).toMatchObject({
    lastVerified: later,
    status: "approved",
    kind: "recovery",
    independent: "unknown",
  });
  expect(parsed.sessions).toEqual([]);
});

test("lastVerified cannot omit a later cited verification or treat approval as verification", () => {
  const record = { ...approval, id: "v", claim: "verify-method" };
  const older = { ...record, id: "w", at: first };
  const row = { ...method, evidence: ["v", "w"] };
  for (const lastVerified of [first, null, undefined]) {
    rejects(
      { methods: [{ ...row, lastVerified }], evidence: [record, older] },
      "INVALID_PROOF_STATE",
      "methods",
      0,
      "lastVerified",
    );
  }
  const parsed = inventory.parse({
    ...base,
    methods: [{ ...row, lastVerified: later }],
    evidence: [record, older],
  });
  expect(parsed.methods[0]?.lastVerified).toBe(later);
  expect(
    inventory.parse({ ...base, methods: [method], evidence: [record] })
      .methods[0]?.lastVerified,
  ).toBeUndefined();
});

test("method independence and availability cannot borrow approval or another owner's evidence", () => {
  const separate = {
    ...approval,
    id: "i",
    claim: "independent-method",
    account,
  };
  const available = {
    ...approval,
    id: "a",
    claim: "available-method",
    account,
  };
  const row = { ...method, independent: "yes", available: "yes" } as const;
  const accounts = [person, { ...person, account: "1" }];
  const methods = [
    { ...row, evidence: ["a", "i"] },
    { ...method, account: "1" },
  ];
  for (const evidence of [
    [available, { ...separate, claim: "approve-method" }],
    [{ ...available, claim: "approve-method" }, separate],
    [available, { ...separate, account: undefined }],
    [{ ...available, outcome: "inconclusive" } as const, separate],
  ]) {
    rejects(
      { accounts, methods, evidence },
      "MISSING_PATH_EVIDENCE",
      "methods",
      0,
      "evidence",
    );
  }
  rejects(
    { accounts, methods, evidence: [{ ...available, account: "1" }, separate] },
    "EVIDENCE_SCOPE_MISMATCH",
    "methods",
    0,
    "evidence",
  );
  expect(
    inventory.parse({
      ...base,
      accounts,
      methods,
      evidence: [available, separate],
    }).methods[0],
  ).toMatchObject({ independent: "yes", available: "yes", status: "unknown" });
});

test("requires a method's current adverse availability fact only for its bound account", () => {
  const available = {
    ...approval,
    claim: "available-method",
    expiresAt: null,
    account,
    scope: { rp, environment: null, alg: { state: "not-applicable" } },
  } as const;
  const negative = {
    ...available,
    id: "later-unavailable",
    at: asOf,
    outcome: "negative",
  } as const;
  const row: InventoryData["methods"][number] = {
    ...method,
    available: "yes",
    evidence: [available.id],
  };
  const accounts = [person, { ...person, account: "1" }];
  const input = {
    accounts,
    methods: [row, { ...method, account: "1" }],
  };
  rejects(
    { ...input, evidence: [available, negative] },
    "UNLINKED_ADVERSE_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  expect(
    inventory.parse({
      ...base,
      ...input,
      evidence: [
        available,
        { ...negative, account: "1" },
        { ...negative, id: "unbound", account: undefined },
      ],
    }).methods[0]?.available,
  ).toBe("yes");
});

test("an ambiguous method needs account-bound proof even when only one method uses the evidence", () => {
  const changes = {
    accounts: [person, { ...person, account: "1" }],
    methods: [
      { ...approved, evidence: [approval.id] },
      { ...method, account: "1" },
    ],
  };
  rejects(
    { ...changes, evidence: [approval] },
    "MISSING_PATH_EVIDENCE",
    "methods",
    0,
    "evidence",
  );
  rejects(
    { ...changes, evidence: [{ ...approval, account: "1" }] },
    "EVIDENCE_SCOPE_MISMATCH",
    "methods",
    0,
    "evidence",
  );
  expect(
    inventory
      .parse({ ...base, ...changes, evidence: [{ ...approval, account }] })
      .methods.map((row) => row.status),
  ).toEqual(["approved", "unknown"]);
});

const authority = {
  ...owner,
  kind: "credential",
  credential: "parent",
  at: first,
} as const;
const child = { ...credential, authority };
const parent = { ...credential, credential: "parent" };

test("lineage resolves forward references only within the owner's RP and account", () => {
  expect(
    inventory.parse({ ...base, credentials: [child, parent] }).credentials[0]
      ?.authority,
  ).toMatchObject({ credential: "parent" });
  const accounts = [
    person,
    { ...person, rp: "R" },
    { ...person, account: "1" },
  ];
  for (const origin of [
    { ...parent, rp: "R" },
    { ...parent, account: "1" },
  ]) {
    rejects(
      { accounts, credentials: [child, origin] },
      "INVALID_AUTHORITY",
      "credentials",
      0,
      "authority",
      "credential",
    );
    rejects(
      {
        accounts,
        credentials: [
          {
            ...child,
            authority: { ...authority, rp: origin.rp, account: origin.account },
          },
          origin,
        ],
      },
      "INVALID_AUTHORITY",
      "credentials",
      0,
      "authority",
      "credential",
    );
  }
  rejects(
    { credentials: [child, { ...parent, createdAt: later }] },
    "INVALID_CHRONOLOGY",
    "credentials",
    0,
    "authority",
    "at",
  );
  rejects(
    {
      credentials: [
        { ...child, authority: { ...authority, at: later } },
        parent,
      ],
    },
    "INVALID_CHRONOLOGY",
    "credentials",
    0,
    "authority",
    "at",
  );
});

test("a predecessor cannot ultimately depend on its descendant", () => {
  rejects(
    { credentials: [{ ...child, credential: "parent" }] },
    "AUTHORITY_CYCLE",
    "credentials",
    0,
    "authority",
    "credential",
  );
  rejects(
    {
      credentials: [
        child,
        { ...parent, authority: { ...authority, credential: "key" } },
      ],
    },
    "AUTHORITY_CYCLE",
    "credentials",
    1,
    "authority",
    "credential",
  );
});

test("independent enrollment authority requires its own dated, scoped evidence", () => {
  const independent = {
    ...credential,
    authority: { kind: "independent", evidence: "grant", at: first },
  } as const;
  const record = {
    ...proof,
    id: "grant",
    claim: "independent-authority",
    at: first,
  };
  rejects(
    { credentials: [independent] },
    "UNKNOWN_EVIDENCE",
    "credentials",
    0,
    "authority",
    "evidence",
  );
  for (const unsupported of [
    { ...record, at: later },
    { ...record, claim: "register" },
    { ...record, outcome: "negative" } as const,
    { ...record, class: "observed", subtype: "storage-only" } as const,
  ]) {
    rejects(
      { credentials: [independent], evidence: [unsupported] },
      "MISSING_PATH_EVIDENCE",
      "credentials",
      0,
      "authority",
      "evidence",
    );
  }
  rejects(
    {
      credentials: [independent],
      evidence: [{ ...record, subject: "parent" }],
    },
    "EVIDENCE_SCOPE_MISMATCH",
    "credentials",
    0,
    "authority",
    "evidence",
  );
  expect(
    inventory.parse({ ...base, credentials: [independent], evidence: [record] })
      .credentials[0],
  ).toMatchObject({
    lastAssertion: null,
    authority: { kind: "independent", evidence: "grant" },
  });
});

test("an unnamed environment is not an inapplicable environment for local reachability", () => {
  const row: InventoryData["credentials"][number] = {
    ...credential,
    alg: null,
    environment: null,
    usable: "yes",
    evidence: ["reach"],
  };
  const witness = { ...proof, id: "reach", claim: "reachable-credential" };
  const na = { state: "not-applicable" } as const;
  for (const scope of [
    { rp, alg: null, environment: na },
    { rp, alg: na, environment: "lab" },
  ]) {
    rejects(
      { credentials: [row], evidence: [{ ...witness, scope }] },
      "MISSING_PATH_EVIDENCE",
      "credentials",
      0,
      "evidence",
    );
  }
  expect(
    inventory.parse({
      ...base,
      credentials: [row],
      evidence: [{ ...witness, scope: { rp, alg: null, environment: null } }],
    }).credentials[0]?.usable,
  ).toBe("yes");
});

test("session windows retain separate exposure and cannot borrow another credential's authority", () => {
  const issued = { ...session, authority: "key" };
  rejects(
    {
      accounts: [person, { ...person, account: "1" }],
      credentials: [{ ...credential, account: "1" }],
      sessions: [issued],
    },
    "INVALID_AUTHORITY",
    "sessions",
    0,
    "authority",
  );
  rejects(
    { credentials: [{ ...credential, createdAt: later }], sessions: [issued] },
    "INVALID_CHRONOLOGY",
    "sessions",
    0,
    "since",
  );
  rejects(
    {
      credentials: [credential],
      sessions: [{ ...issued, since: null, until: first }],
    },
    "INVALID_CHRONOLOGY",
    "sessions",
    0,
    "until",
  );
  const parsed = inventory.parse({
    ...base,
    credentials: [credential],
    sessions: [
      issued,
      { ...issued, since: later, incidentExposure: "known-exposed" },
    ],
  });
  expect(parsed.sessions.map((row) => row.incidentExposure)).toEqual([
    "unknown",
    "known-exposed",
  ]);
  expect(parsed.credentials[0]?.lastAssertion).toBeNull();
});
