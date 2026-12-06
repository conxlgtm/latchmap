import { expect, it } from "vitest";
import {
  resolveCapability,
  resolveSimulationCapability,
  scopeFields,
  type CapabilityEntry,
  type CapabilityRequest,
  type CapabilityScope,
  type Lane,
  type Operation,
  type Step,
} from "../src/capabilities.ts";

const na = { state: "not-applicable" } as const;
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
  discoverability: "not-required",
  backupRequirement: "not-required",
  verifier: "test-rp",
  verifierBuild: "1.3",
} satisfies CapabilityScope;
const request: CapabilityRequest = {
  alg: -7,
  operation: "create",
  lane: "physical",
  scope,
  required: "observed",
  asOf: "2027-01-01T00:00:01.000Z",
  maxAgeMs: 1001,
};
const entry: CapabilityEntry = {
  alg: -7,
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
    [
      "coexist",
      ["old-retested", "new-retested", "fresh-assertion", "verified-signature"],
    ],
    [
      "sync",
      [
        "replica-retested",
        "source-retested",
        "fresh-assertion",
        "verified-signature",
      ],
    ],
  ];
  for (const [operation, completed] of cases) {
    const tested = { ...entry, operation, steps: completed };
    const query = { ...request, operation };
    expect(resolveCapability([tested], query)).toMatchObject({
      state: "supported",
      basis: "observed",
    });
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
    const different = { ...scope, [field]: `${scope[field]}-other` };
    expect(
      resolveCapability([entry, { ...negative, scope: different }], request),
    ).toEqual({
      state: "supported",
      basis: "observed",
      reasons: [
        { id: "first", code: "OBSERVED_POSITIVE" },
        { id: "other", code: "SCOPE_MISMATCH" },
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
    (f) => f !== "verifier" && f !== "verifierBuild",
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
    reasons: [{ id: "vendor", code: "DOCUMENTED_ONLY" }],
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
    state: "unsupported",
    basis: "observed",
  });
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
