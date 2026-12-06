import { expect, it } from "vitest";
import {
  resolveCapability,
  resolveSimulationCapability,
  scopeFields,
  type CapabilityEntry,
  type CapabilityKey,
  type CapabilityPeer,
  type CapabilityRequest,
  type CapabilityScope,
  type Lane,
  type Operation,
  type Step,
} from "../src/capabilities.ts";

const na = { state: "not-applicable" } as const;
const ec = { type: "EC2", curve: "P-256" } as const;
const scope = {
  environment: "lab-a",
  browser: "test-client",
  browserBuild: "1.2.3",
  os: "test-os",
  osBuild: "1.0",
  provider: "lab-provider",
  authenticator: "lab-model",
  firmware: "2.0",
  transport: "internal",
  uv: "required",
  assertionMode: na,
  discoverability: "not-required",
  backupRequirement: "not-required",
  verifier: "test-rp",
  verifierBuild: "1.3",
} satisfies CapabilityScope;
const assertionScope = { ...scope, assertionMode: "allowlisted" } as const;
const replica: CapabilityPeer = {
  alg: -7,
  lane: "physical",
  key: ec,
  scope: { ...assertionScope, environment: "lab-b" },
};
const request: CapabilityRequest = {
  alg: -7,
  key: ec,
  peer: null,
  operation: "create",
  lane: "physical",
  scope,
  required: "observed",
  asOf: "2027-01-01T00:00:01.000Z",
  maxAgeMs: 1001,
};
const entry: CapabilityEntry = {
  alg: -7,
  key: ec,
  peer: null,
  operation: "create",
  lane: "physical",
  scope,
  id: "first",
  class: "observed",
  subtype: "physical",
  source: "fixture",
  at: "2027-01-01T00:00:00.000Z",
  expiresAt: null,
  confidence: "low",
  rationale: "Synthetic example for one cohort.",
  outcome: "positive",
  reason: "completed",
  steps: ["created"],
  supersedes: null,
};
const negative: CapabilityEntry = {
  ...entry,
  id: "other",
  outcome: "negative",
  reason: "definitive-unsupported",
  steps: [],
};
const documented: CapabilityEntry = {
  ...entry,
  id: "vendor",
  class: "vendor-documentation",
  subtype: null,
  steps: [],
};

it("distinguishes a definitive failed test from no test or an inconclusive attempt", () => {
  expect(resolveCapability([negative], request)).toEqual({
    state: "unsupported",
    basis: "observed",
    reasons: [{ id: "other", code: "OBSERVED_NEGATIVE" }],
  });
  expect(resolveCapability([], request)).toEqual({
    state: "unknown",
    basis: "none",
    reasons: [],
  });
  for (const reason of ["timeout", "cancelled", "incomplete-setup"] as const) {
    for (const outcome of ["negative", "inconclusive"] as const) {
      expect(
        resolveCapability([{ ...negative, outcome, reason }], request),
      ).toEqual({
        state: "unknown",
        basis: "none",
        reasons: [{ id: "other", code: "INCONCLUSIVE" }],
      });
    }
  }
  expect(
    resolveCapability([{ ...negative, steps: ["created"] }], request),
  ).toMatchObject({
    state: "unknown",
    reasons: [{ code: "CONTRADICTORY_STEPS" }],
  });
});

it("requires the actual completed steps, not a success label or a neighboring operation", () => {
  const cases: readonly [Operation, readonly Step[]][] = [
    ["create", ["created"]],
    ["verify-registration", ["verified-registration"]],
    ["assert", ["fresh-assertion"]],
    ["verify-assertion", ["verified-signature", "fresh-assertion"]],
    ["coexist", ["old-retested", "new-retested"]],
    ["sync", ["replica-retested", "source-retested"]],
  ];
  for (const [operation, completed] of cases) {
    const cohort =
      operation === "create" || operation === "verify-registration"
        ? scope
        : assertionScope;
    const peer =
      operation === "coexist" || operation === "sync" ? replica : null;
    const tested = {
      ...entry,
      operation,
      scope: cohort,
      peer,
      steps: completed,
    };
    const query = { ...request, operation, scope: cohort, peer };
    expect(resolveCapability([tested], query)).toMatchObject({
      state: "supported",
      basis: "observed",
    });
    if (peer !== null) {
      for (const [outcome, reason] of [
        ["negative", "definitive-unsupported"],
        ["inconclusive", "incomplete-setup"],
      ] as const) {
        expect(
          resolveCapability([{ ...tested, outcome, reason }], query),
        ).toMatchObject({
          state: "unknown",
          reasons: [{ code: "CONTRADICTORY_STEPS" }],
        });
      }
    }
    for (const step of completed) {
      const partial = { ...tested, steps: completed.filter((s) => s !== step) };
      expect(resolveCapability([partial], query)).toMatchObject({
        state: "unknown",
        reasons: [{ code: "INCOMPLETE_STEPS" }],
      });
    }
    const unrelated = operation === "create" ? "verify-registration" : "create";
    expect(
      resolveCapability([tested], { ...query, operation: unrelated }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "OPERATION_MISMATCH" }],
    });
  }
});

it("matches every named cohort dimension, including policy settings and exact builds", () => {
  for (const field of scopeFields) {
    if (field === "assertionMode") continue;
    const different = { ...scope, [field]: `${scope[field]}-other` };
    expect(
      resolveCapability([entry, { ...negative, scope: different }], request),
    ).toEqual({
      state: "supported",
      basis: "observed",
      reasons: [
        { id: "first", code: "OBSERVED_POSITIVE" },
        { id: "other", code: "SCOPE_MISMATCH", localCode: "OBSERVED_NEGATIVE" },
      ],
    });
    const incomplete = { ...scope, [field]: null };
    expect(
      resolveCapability([entry, { ...negative, scope: incomplete }], {
        ...request,
        scope: incomplete,
      }),
    ).toMatchObject({ state: "unknown", basis: "none" });
    expect(
      resolveCapability([{ ...entry, scope: incomplete }], request).state,
    ).toBe("unknown");
  }
  for (const alg of [-9, -257, 99])
    expect(resolveCapability([entry], { ...request, alg }).state).toBe(
      "unknown",
    );
});

it("permits N/A only where the exact test can omit that dimension", () => {
  for (const field of scopeFields.filter(
    (f) => f !== "verifier" && f !== "verifierBuild" && f !== "assertionMode",
  )) {
    const incomplete = { ...scope, [field]: na };
    expect(
      resolveCapability([{ ...entry, scope: incomplete }], {
        ...request,
        scope: incomplete,
      }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "INCOMPLETE_SCOPE" }],
    });
  }
  const virtual = { ...scope, firmware: na };
  const software = { ...virtual, transport: na, browser: na, browserBuild: na };
  const pairs: readonly [Lane, CapabilityScope][] = [
    ["virtual-browser", virtual],
    ["software-protocol", software],
  ];
  for (const [lane, cohort] of pairs) {
    const tested = { ...entry, lane, subtype: lane, scope: cohort };
    expect(
      resolveCapability([tested], {
        ...request,
        lane,
        scope: structuredClone(cohort),
      }).state,
    ).toBe("supported");
    expect(resolveCapability([tested], request)).toMatchObject({
      state: "unknown",
      reasons: [{ code: "LANE_MISMATCH" }],
    });
  }
});

it("keeps verifier and storage results out of device operations", () => {
  const verified = {
    ...entry,
    lane: "server-only",
    subtype: "server-only",
    operation: "verify-registration",
    steps: ["verified-registration"],
  } as const;
  expect(
    resolveCapability([verified], {
      ...request,
      lane: "server-only",
      operation: "verify-registration",
    }).state,
  ).toBe("supported");
  for (const lane of ["server-only", "storage-only"] as const) {
    for (const operation of ["create", "assert", "sync", "coexist"] as const) {
      const tested = { ...entry, operation, lane, subtype: lane };
      expect(
        resolveCapability([tested], { ...request, operation, lane }),
      ).toMatchObject({
        state: "unknown",
        reasons: [{ code: "LANE_CANNOT_TEST" }],
      });
      expect(resolveCapability([tested], { ...request, operation }).state).toBe(
        "unknown",
      );
    }
  }
  expect(
    resolveCapability(
      [{ ...verified, lane: "storage-only", subtype: "storage-only" }],
      { ...request, lane: "storage-only", operation: "verify-registration" },
    ).state,
  ).toBe("unknown");
  expect(
    resolveCapability([{ ...entry, subtype: "virtual-browser" }], request),
  ).toMatchObject({
    state: "unknown",
    reasons: [{ code: "SUBTYPE_MISMATCH" }],
  });
});

it("shows documentary support without counting it as an observation", () => {
  expect(resolveCapability([documented], request)).toEqual({
    state: "unknown",
    basis: "none",
    reasons: [
      {
        id: "vendor",
        code: "DOCUMENTED_ONLY",
        localCode: "DOCUMENTED_POSITIVE",
      },
    ],
  });
  const query = { ...request, required: "documented" } as const;
  expect(resolveCapability([documented], query)).toMatchObject({
    state: "supported",
    basis: "documented",
  });
  expect(resolveCapability([entry, documented], query)).toMatchObject({
    state: "supported",
    basis: "observed",
  });
  expect(resolveCapability([negative, documented], query)).toMatchObject({
    state: "conflict",
    basis: "documented",
  });
  expect(resolveCapability([negative, documented], request)).toMatchObject({
    state: "conflict",
    basis: "documented",
  });
  const denial = {
    ...documented,
    id: "bulletin",
    outcome: "negative",
    reason: "definitive-unsupported",
  } as const;
  expect(resolveCapability([denial], request)).toEqual({
    state: "unknown",
    basis: "none",
    reasons: [
      {
        id: "bulletin",
        code: "DOCUMENTED_ONLY",
        localCode: "DOCUMENTED_NEGATIVE",
      },
    ],
  });
  for (const q of [request, query]) {
    expect(resolveCapability([denial, entry], q).state).toBe("conflict");
    expect(
      resolveCapability([entry, { ...denial, expiresAt: request.asOf }], q)
        .state,
    ).toBe("supported");
    expect(
      resolveCapability(
        [entry, { ...denial, at: "2026-12-31T23:59:59.999Z" }],
        q,
      ).state,
    ).toBe("supported");
    expect(
      resolveCapability(
        [entry, { ...denial, scope: { ...scope, osBuild: "another" } }],
        q,
      ).state,
    ).toBe("supported");
  }
  expect(resolveCapability([denial, documented], request).state).toBe(
    "unknown",
  );
  for (const evidenceClass of [
    "standard",
    "experimental",
    "imported-account-fact",
    "modeled-outcome",
    "assumption",
  ] as const) {
    const other = {
      ...documented,
      class: evidenceClass,
      confidence: "high",
    } as const;
    expect(resolveCapability([other], query)).toMatchObject({
      state: "unknown",
      basis: "none",
    });
    expect(resolveCapability([other], request)).toMatchObject({
      state: "unknown",
      basis: "none",
    });
  }
});

it("ties key parameters and assertion mode to the recorded operation", () => {
  const assertion = {
    ...entry,
    operation: "assert",
    scope: assertionScope,
    steps: ["fresh-assertion"],
  } as const;
  const q = { ...request, operation: "assert", scope: assertionScope } as const;
  for (const mode of ["allowlisted", "discoverable"] as const) {
    const recorded = { ...assertionScope, assertionMode: mode };
    expect(
      resolveCapability([{ ...assertion, scope: recorded }], q).state,
    ).toBe(mode === "allowlisted" ? "supported" : "unknown");
  }
  for (const mode of [null, na] as const) {
    const incomplete = { ...assertionScope, assertionMode: mode };
    expect(
      resolveCapability([{ ...assertion, scope: incomplete }], {
        ...q,
        scope: incomplete,
      }).state,
    ).toBe("unknown");
  }
  expect(
    resolveCapability([{ ...entry, scope: assertionScope }], {
      ...request,
      scope: assertionScope,
    }).state,
  ).toBe("unknown");
  const keys: readonly CapabilityKey[] = [
    ec,
    { type: "EC2", curve: "P-384" },
    { type: "OKP", curve: "Ed25519" },
    { type: "RSA", modulusBits: 2048, exponent: 65537 },
    { type: "RSA", modulusBits: 2048, exponent: 3 },
    { type: "RSA", modulusBits: 3072, exponent: 65537 },
    { type: "other", family: "lab", parameterSet: "small" },
    { type: "other", family: "lab", parameterSet: "large" },
    { type: "other", family: "lab-b", parameterSet: "small" },
  ];
  for (const key of keys) {
    const test = { ...entry, alg: -65537, key };
    for (const requested of keys) {
      expect(
        resolveCapability([test], {
          ...request,
          alg: -65537,
          key: structuredClone(requested),
        }).state,
      ).toBe(key === requested ? "supported" : "unknown");
    }
  }
  for (const row of [entry, negative]) {
    expect(
      resolveCapability([{ ...row, key: null }], { ...request, key: null })
        .state,
    ).toBe("unknown");
    expect(resolveCapability([{ ...row, key: null }], request).reasons).toEqual(
      [{ id: row.id, code: "KEY_MISMATCH", localCode: "INCOMPLETE_SCOPE" }],
    );
  }
});

it("binds coexistence and synchronization to the two named paths", () => {
  const oldKey = { type: "RSA", modulusBits: 2048, exponent: 3 } as const;
  const old = { ...replica, alg: -257, key: oldKey, scope: assertionScope };
  const coexist = {
    ...entry,
    operation: "coexist",
    scope: assertionScope,
    peer: old,
    steps: ["old-retested", "new-retested"],
  } as const;
  const q = {
    ...request,
    operation: "coexist",
    scope: assertionScope,
    peer: old,
  } as const;
  expect(resolveCapability([coexist], q).state).toBe("supported");
  const alternatives: readonly CapabilityPeer[] = [
    { ...old, alg: 99 },
    { ...old, key: { ...oldKey, modulusBits: 3072 } },
    { ...old, lane: "virtual-browser" },
    { ...old, scope: { ...assertionScope, environment: "lab-c" } },
    { ...old, scope: { ...assertionScope, assertionMode: "discoverable" } },
  ];
  for (const peer of alternatives) {
    expect(resolveCapability([coexist], { ...q, peer }).reasons).toEqual([
      { id: entry.id, code: "PEER_MISMATCH", localCode: "OBSERVED_POSITIVE" },
    ]);
    const wrongRevision = {
      ...coexist,
      id: "correction",
      at: request.asOf,
      peer,
      supersedes: { id: entry.id, rationale: "Changed cohort." },
    };
    expect(resolveCapability([coexist, wrongRevision], q).state).toBe(
      "supported",
    );
  }
  const reversed = {
    ...q,
    key: oldKey,
    alg: -257,
    peer: { ...old, alg: -7, key: ec },
  };
  expect(resolveCapability([coexist], reversed).state).toBe("unknown");
  const sync = {
    ...coexist,
    operation: "sync",
    peer: replica,
    steps: ["replica-retested", "source-retested"],
  } as const;
  const sq = { ...q, operation: "sync", peer: replica } as const;
  expect(resolveCapability([sync], sq).state).toBe("supported");
  const invalid = [
    null,
    { ...replica, key: null },
    { ...replica, alg: -9 },
    { ...replica, key: oldKey },
    { ...replica, scope: assertionScope },
    { ...replica, scope: { ...replica.scope, osBuild: null } },
    { ...replica, lane: "server-only" },
  ] as const;
  for (const peer of invalid) {
    for (const verdict of [
      sync,
      {
        ...sync,
        outcome: "negative",
        reason: "definitive-unsupported",
        steps: [],
      } as const,
    ]) {
      expect(
        resolveCapability([{ ...verdict, peer }], { ...sq, peer }).state,
      ).toBe("unknown");
    }
  }
  expect(
    resolveCapability([sync], {
      ...sq,
      scope: replica.scope,
      peer: { ...replica, scope: assertionScope },
    }).state,
  ).toBe("unknown");
});

it("reports evidence in its own lane without counting it in the requested lane", () => {
  const elsewhere = { ...request, lane: "virtual-browser" } as const;
  const corrected = {
    ...entry,
    id: "current",
    supersedes: { id: "old", rationale: "Corrected test setup." },
    at: request.asOf,
  };
  const rows: CapabilityEntry[] = [
    corrected,
    { ...entry, id: "old" },
    { ...negative, id: "no" },
    { ...entry, id: "partial", steps: [] },
    { ...entry, id: "stale", at: "2026-12-31T23:59:59.999Z" },
    { ...entry, id: "expired", expiresAt: request.asOf },
    { ...entry, id: "future", at: "2027-01-01T00:00:01.001Z" },
  ];
  expect(resolveCapability(rows, elsewhere)).toEqual({
    state: "unknown",
    basis: "none",
    reasons: [
      { id: "current", code: "LANE_MISMATCH", localCode: "OBSERVED_POSITIVE" },
      { id: "expired", code: "LANE_MISMATCH", localCode: "EXPIRED_EVIDENCE" },
      { id: "future", code: "LANE_MISMATCH", localCode: "FUTURE_EVIDENCE" },
      { id: "no", code: "LANE_MISMATCH", localCode: "OBSERVED_NEGATIVE" },
      { id: "old", code: "LANE_MISMATCH", localCode: "SUPERSEDED" },
      { id: "partial", code: "LANE_MISMATCH", localCode: "INCOMPLETE_STEPS" },
      { id: "stale", code: "LANE_MISMATCH", localCode: "STALE_EVIDENCE" },
    ],
  });
});

it("uses half-open age and expiry intervals for both signs of evidence", () => {
  for (const tested of [entry, negative]) {
    const state = tested === entry ? "supported" : "unsupported";
    const sample = { ...tested, expiresAt: "2027-01-01T00:00:01.001Z" };
    expect(resolveCapability([sample], request).state).toBe(state);
    expect(
      resolveCapability([sample], { ...request, asOf: sample.at, maxAgeMs: 1 })
        .state,
    ).toBe(state);
    expect(
      resolveCapability([sample], { ...request, asOf: sample.at, maxAgeMs: 0 }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "STALE_EVIDENCE" }],
    });
    expect(
      resolveCapability([sample], { ...request, maxAgeMs: 1000 }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "STALE_EVIDENCE" }],
    });
    expect(
      resolveCapability([sample], {
        ...request,
        maxAgeMs: 1002,
        asOf: sample.expiresAt,
      }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "EXPIRED_EVIDENCE" }],
    });
    expect(
      resolveCapability([sample], {
        ...request,
        asOf: "2026-12-31T23:59:59.999Z",
      }),
    ).toMatchObject({
      state: "unknown",
      reasons: [{ code: "FUTURE_EVIDENCE" }],
    });
  }
});

it("requires a later explicit correction and keeps history after the correction expires", () => {
  const later = {
    ...negative,
    id: "A",
    at: "2027-01-01T00:00:00.500Z",
    expiresAt: "2027-01-01T00:00:01.001Z",
  };
  const concurrent = resolveCapability([entry, later], request);
  expect(concurrent).toEqual({
    state: "conflict",
    basis: "observed",
    reasons: [
      { id: "A", code: "OBSERVED_NEGATIVE" },
      { id: "first", code: "OBSERVED_POSITIVE" },
    ],
  });
  expect(resolveCapability([later, entry], request)).toEqual(concurrent);
  const correction = {
    ...later,
    supersedes: {
      id: "first",
      rationale: "The original fixture used the wrong setting.",
    },
  };
  expect(
    resolveCapability([correction, entry], {
      ...request,
      asOf: "2027-01-01T00:00:00.499Z",
    }).state,
  ).toBe("supported");
  expect(
    resolveCapability([entry, correction], { ...request, asOf: correction.at }),
  ).toEqual({
    state: "unsupported",
    basis: "observed",
    reasons: [
      { id: "A", code: "OBSERVED_NEGATIVE" },
      { id: "first", code: "SUPERSEDED" },
    ],
  });
  expect(
    resolveCapability([entry, correction], {
      ...request,
      maxAgeMs: 5000,
      asOf: later.expiresAt,
    }),
  ).toEqual({
    state: "unknown",
    basis: "none",
    reasons: [
      { id: "A", code: "EXPIRED_EVIDENCE" },
      { id: "first", code: "SUPERSEDED" },
    ],
  });
  expect(
    resolveCapability([entry, { ...correction, at: entry.at }], request).state,
  ).toBe("conflict");
  expect(
    resolveCapability(
      [
        entry,
        { ...correction, scope: { ...scope, verifierBuild: "old-build" } },
      ],
      request,
    ).state,
  ).toBe("supported");
  expect(
    resolveCapability(
      [entry, { ...correction, class: "assumption", subtype: null }],
      request,
    ).state,
  ).toBe("supported");
});

it("keeps the simulated assumption scoped and the conflicting evidence intact", () => {
  const rows = [entry, negative];
  const input = structuredClone(rows);
  const cohort = { ...scope };
  const query = { ...request, scope: cohort };
  const modeled = resolveSimulationCapability(rows, query, {
    state: "supported",
    rationale: "Model a successful synthetic retry.",
  });
  expect(modeled.modeled).toEqual({
    state: "supported",
    basis: "assumption",
    rationale: "Model a successful synthetic retry.",
  });
  expect(modeled.baseline.state).toBe("conflict");
  expect(() =>
    resolveSimulationCapability(
      rows,
      { ...query, scope: { ...cohort, osBuild: null } },
      { state: "supported", rationale: "No build was recorded." },
    ),
  ).toThrow(RangeError);
  cohort.browserBuild = "changed-build";
  expect(modeled.request.scope.browserBuild).toBe("1.2.3");
  expect(rows).toEqual(input);
  expect(resolveCapability(rows, request)).toEqual(modeled.baseline);
  expect(resolveCapability(rows, query).state).toBe("unknown");
  expect(() =>
    resolveSimulationCapability(rows, request, {
      state: "supported",
      rationale: " ",
    }),
  ).toThrow(RangeError);
});
