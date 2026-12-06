import { readFileSync } from "node:fs";
import type {
  AuditEnvironment,
  AuditFact,
  AuditRoundTrip,
  AuditSizeLimit,
  AuditSizeObservation,
} from "@latchmap/core/audit-input";
import type { CompiledPolicy } from "@latchmap/core/policy-types";
import { compilePolicy } from "@latchmap/policy/compile";
import { expect, test } from "vitest";
import {
  decodeDocument,
  policyDigests,
} from "../../adapters/src/contracts/index.ts";
import { sizeAuditRule } from "../src/audit-size.ts";

const asOf = "2027-01-31T23:59:59.000Z";
const component = {
  id: "boundary",
  kind: "storage",
  version: "fixture-1",
  coverage: "complete",
  operations: ["persistence", "registration", "authentication"],
} as const satisfies AuditEnvironment["components"][number];
const provenance = {
  source: "fixture",
  at: asOf,
  kind: "observed",
  version: "fixture-1",
  artifactDigest: null,
} as const;
const scope = {
  component: "boundary",
  operation: "persistence",
  representation: "stored-value",
  field: "record",
  encoding: "binary",
  unit: "bytes",
  coverage: "complete",
  provenance,
} as const;

function capacity(
  limit: number | null,
  overrides: Partial<AuditSizeLimit> = {},
): AuditSizeLimit {
  return {
    ...scope,
    id: "limit",
    kind: "schema-limit",
    boundary: "inclusive",
    limit,
    ...overrides,
  };
}

function measured(
  length: number | null,
  overrides: Partial<AuditSizeObservation> = {},
): AuditSizeObservation {
  return {
    ...scope,
    id: "measurement",
    kind: "size-observation",
    alg: null,
    length,
    bound: "measured",
    ...overrides,
  };
}

function check(
  facts: readonly AuditFact[],
  policy?: CompiledPolicy,
  definition: AuditEnvironment["components"][number] = component,
) {
  const environment: AuditEnvironment = {
    kind: "environment",
    schemaVersion: "1.0",
    id: "synthetic-sizes",
    rp: "demo",
    asOf,
    components: [definition],
    facts,
    sources: [],
  };
  return sizeAuditRule.evaluate({
    input: {
      environment,
      gateAt: asOf,
      ...(policy === undefined ? {} : { policy }),
    },
    at: Date.parse(asOf),
    configExclusions: new Set(),
  }).checks;
}

function stored(facts: readonly AuditFact[]) {
  return check(facts).find(
    ({ condition }) =>
      condition === "capacity-persistence_stored-value_bytes_binary_record",
  );
}

test.each([
  [9, "pass", "confirmed-finding"],
  [10, "pass", "pass"],
  [11, "confirmed-finding", "confirmed-finding"],
] as const)(
  "an exact length of %i respects inclusive maxima and exact widths",
  (length, maximum, fixed) => {
    expect(stored([capacity(10), measured(length)])?.status).toBe(maximum);
    expect(
      stored([capacity(10, { constraint: "fixed-width" }), measured(length)])
        ?.status,
    ).toBe(fixed);
  },
);

test("a lower bound can prove incompatibility but cannot prove fit at or below equality", () => {
  for (const n of [9, 10])
    expect(
      stored([capacity(10), measured(n, { bound: "lower-bound" })]),
    ).toMatchObject({
      status: "not-evaluated",
      missingReasons: ["size-lower-bound-only"],
    });
  expect(
    stored([capacity(10), measured(11, { bound: "lower-bound" })])?.status,
  ).toBe("confirmed-finding");
  expect(
    stored([capacity(10, { boundary: "unknown" }), measured(10)]),
  ).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["size-boundary-unknown"],
  });
  expect(stored([capacity(null), measured(1)])?.missingReasons).toEqual([
    "size-limit-unknown",
  ]);
});

test.each(["maximum", "fixed-width"] as const)(
  "a partial envelope cannot establish fit or exact undersize for %s",
  (constraint) => {
    const fields = {
      operation: "registration",
      representation: "registration-envelope",
      encoding: "json",
    } as const;
    const limit = capacity(1000, { ...fields, constraint });
    const partial = measured(900, { ...fields, coverage: "partial" });
    const boundary = (sample: AuditSizeObservation) =>
      check([limit, sample]).find(({ condition }) =>
        condition.includes("registration-envelope"),
      );
    expect(boundary(partial)).toMatchObject({
      status: "not-evaluated",
      missingReasons: ["size-lower-bound-only"],
    });
    expect(boundary({ ...partial, length: 1001 })?.status).toBe(
      "confirmed-finding",
    );
  },
);

test("unknown records cannot mask a conflict between known limits at the same time", () => {
  for (const id of ["a-unknown", "z-unknown"]) {
    expect(
      stored([
        capacity(10),
        capacity(12, { id: "competing-limit" }),
        capacity(null, { id }),
        measured(11),
      ]),
    ).toMatchObject({
      status: "potential-finding",
      missingReasons: ["size-limit-conflict"],
    });
  }
});

test("a known passing field does not clear partial component coverage", () => {
  const checks = check([capacity(10), measured(10)], undefined, {
    ...component,
    coverage: "partial",
    operations: ["persistence"],
  });
  expect(
    checks.find(({ condition }) => condition.startsWith("capacity"))?.status,
  ).toBe("pass");
  expect(
    checks.find(({ condition }) => condition === "size-scope"),
  ).toMatchObject({
    status: "not-evaluated",
    applicability: "unknown",
    missingReasons: ["operations-unknown"],
  });
});

test("a static limit can flag a potential shortage but cannot clear deployed capacity", () => {
  const fromSource = capacity(10, {
    provenance: { ...provenance, kind: "static-source" },
  });
  expect(stored([fromSource, measured(11)])).toMatchObject({
    status: "potential-finding",
    missingReasons: ["static-limit-not-observed"],
  });
  expect(stored([fromSource, measured(10)])).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["static-limit-not-observed"],
  });
  const earlierObservation = capacity(9, {
    id: "observed-limit",
    provenance: { ...provenance, at: "2027-01-30T00:00:00.000Z" },
  });
  const result = stored([fromSource, earlierObservation, measured(10)]);
  expect(result?.status).toBe("confirmed-finding");
  expect(result?.evidence.map(({ id }) => id)).toContain("observed-limit");
});

test("does not turn foreign-build, incomparable, or conflicting evidence into a pass", () => {
  expect(
    stored([
      capacity(10),
      measured(1, { provenance: { ...provenance, version: "other" } }),
    ]),
  ).toMatchObject({
    status: "not-evaluated",
    missingReasons: ["size-scope-version-unknown"],
  });
  expect(
    stored([
      capacity(10),
      capacity(12, { id: "competing-limit" }),
      measured(11),
    ]),
  ).toMatchObject({
    status: "potential-finding",
    missingReasons: ["size-limit-conflict"],
  });
  expect(
    check([
      capacity(10, { unit: "unknown" }),
      measured(1, { unit: "unknown" }),
    ]).find(({ condition }) => condition.startsWith("capacity"))
      ?.missingReasons,
  ).toEqual(["size-encoding-or-unit-unknown"]);
  const wrongUnit = check([
    capacity(10, { encoding: "utf8", unit: "characters" }),
    measured(Buffer.byteLength("é".repeat(8)), { encoding: "utf8" }),
  ]);
  expect(
    wrongUnit.find(({ condition }) => condition.includes("characters"))
      ?.missingReasons,
  ).toEqual(["size-observation-absent"]);
  expect(
    wrongUnit.find(({ condition }) => condition.includes("bytes"))
      ?.missingReasons,
  ).toEqual(["size-limit-absent"]);
});

function target(alg: number) {
  const policy = decodeDocument(
    readFileSync(new URL("../../../examples/cutoff.json", import.meta.url)),
  );
  if (policy.kind !== "policy") throw new Error("Expected synthetic policy");
  return compilePolicy(
    {
      ...policy,
      targets: [alg],
      revisions: policy.revisions.map((revision) => ({
        ...revision,
        register: [alg],
        authenticate: [
          ...revision.authenticate.filter((id) => !policy.targets.includes(id)),
          alg,
        ],
      })),
    },
    policyDigests,
  );
}

test.each([
  [-48, "raw-public-key", 1312, 1750],
  [-48, "signature", 2420, 3227],
  [-49, "raw-public-key", 1952, 2603],
  [-49, "signature", 3309, 4412],
  [-50, "raw-public-key", 2592, 3456],
  [-50, "signature", 4627, 6170],
] as const)(
  "RFC 9964 %i %s matches independent binary and unpadded fixture lengths",
  (alg, representation, raw, encoded) => {
    const specimen = Buffer.alloc(raw, 9);
    const text = specimen.toString("base64url");
    expect(text.length).toBe(encoded);
    expect(Buffer.from(text, "base64url")).toEqual(specimen);
    const policy = target(alg);
    for (const [encoding, unit, exact] of [
      ["binary", "bytes", raw],
      ["base64url", "characters", encoded],
    ] as const) {
      const fields = { representation, encoding, unit };
      const near = check([capacity(exact - 1, fields)], policy).find(
        ({ condition }) => condition.startsWith("capacity"),
      );
      expect(near?.status).toBe("confirmed-finding");
      expect(
        near?.evidence.find(({ kind }) => kind === "published-size"),
      ).toEqual({
        kind: "published-size",
        id: "RFC9964",
        alg,
        ...fields,
        length: exact,
      });
      expect(
        check([capacity(exact, fields)], policy).find(({ condition }) =>
          condition.startsWith("capacity"),
        )?.status,
      ).toBe("pass");
    }
  },
);

test("a known raw size cannot clear COSE, serialized bodies, or complete envelopes", () => {
  const policy = target(-48);
  const checks = check(
    [
      capacity(4096, {
        id: "key-limit",
        operation: "registration",
        representation: "raw-public-key",
      }),
      capacity(4096, {
        id: "cose-limit",
        operation: "registration",
        representation: "cose-public-key",
        encoding: "cbor",
      }),
      capacity(4096, {
        id: "envelope-limit",
        operation: "registration",
        representation: "registration-envelope",
        encoding: "json",
      }),
    ],
    policy,
  );
  expect(
    checks.find(({ condition }) => condition.includes("raw-public-key"))
      ?.status,
  ).toBe("pass");
  for (const rep of ["cose-public-key", "registration-envelope"]) {
    const gap = checks.find(({ condition }) => condition.includes(rep));
    expect(gap?.status).toBe("not-evaluated");
    expect(gap?.evidence.some(({ kind }) => kind === "published-size")).toBe(
      false,
    );
  }
  expect(
    checks.find(({ condition }) => condition === "envelope-registration")
      ?.missingReasons,
  ).toEqual(["size-envelope-unmeasured"]);
  const payload = Buffer.byteLength(
    JSON.stringify({
      sample: Buffer.alloc(1312).toString("base64url"),
      label: "synthetic",
    }),
  );
  const fields = {
    operation: "registration",
    representation: "registration-envelope",
    encoding: "json",
  } as const;
  const complete = check([
    capacity(payload, fields),
    measured(payload, { ...fields, specimen: "inert-padding" }),
  ]);
  expect(
    complete.find(({ condition }) =>
      condition.includes("registration-envelope"),
    )?.status,
  ).toBe("pass");
  expect(
    complete.some(({ condition }) => condition === "envelope-registration"),
  ).toBe(false);
  expect(
    complete.find(({ condition }) => condition === "envelope-authentication")
      ?.status,
  ).toBe("not-evaluated");
});

test.each([
  ["transport", "request-body"],
  ["queue", "queue-payload"],
] as const)(
  "a raw field size does not clear a complete %s message",
  (kind, message) => {
    const definition = {
      ...component,
      kind,
      operations: ["transport"],
    } as const;
    const field = {
      operation: "transport",
      representation: "raw-public-key",
    } as const;
    const rawLimits = [capacity(10, field), measured(10, field)];
    const before = check(rawLimits, undefined, definition);
    expect(
      before.find(({ condition }) => condition.startsWith("capacity"))?.status,
    ).toBe("pass");
    expect(
      before.find(({ condition }) => condition === "envelope-transport")
        ?.missingReasons,
    ).toEqual(["size-envelope-unmeasured"]);
    const fields = {
      operation: "transport",
      representation: message,
      encoding: "json",
    } as const;
    const bodySize = Buffer.byteLength(
      JSON.stringify({ sample: Buffer.alloc(10).toString("base64url") }),
    );
    const after = check(
      [
        ...rawLimits,
        capacity(bodySize, { ...fields, id: "message-limit" }),
        measured(bodySize, {
          ...fields,
          id: "message-size",
          specimen: "inert-padding",
        }),
      ],
      undefined,
      definition,
    );
    expect(
      after.find(({ condition }) => condition.includes(message))?.status,
    ).toBe("pass");
    expect(
      after.some(({ condition }) => condition === "envelope-transport"),
    ).toBe(false);
  },
);

test("a shorter round trip retains its unknown cause and explicitly observed leading zero loss", () => {
  const original = Buffer.from([0, 0x45, 0x17]);
  const shortened = original.subarray(1);
  const observation: AuditRoundTrip = {
    ...scope,
    kind: "round-trip-observation",
    id: "round-trip",
    specimen: "inert-padding",
    before: original.length,
    after: shortened.length,
    integrity: "unknown",
    leadingZero: "not-tested",
  };
  const roundTrip = (fact: AuditRoundTrip) =>
    check([fact]).find(
      ({ condition }) => condition === "round-trip-round-trip",
    );
  expect(roundTrip(observation)).toMatchObject({
    status: "confirmed-finding",
    missingReasons: ["size-round-trip-unknown"],
  });
  expect(
    roundTrip({
      ...observation,
      integrity: "changed",
      leadingZero:
        original[0] === 0 && shortened[0] !== 0 ? "lost" : "not-tested",
    }),
  ).toMatchObject({ status: "confirmed-finding", missingReasons: [] });
  expect(roundTrip({ ...observation, coverage: "partial" })).toMatchObject({
    status: "potential-finding",
    missingReasons: ["size-round-trip-unknown"],
  });
  expect(roundTrip({ ...observation, after: original.length })).toMatchObject({
    status: "not-evaluated",
  });
  expect(
    roundTrip({
      ...observation,
      after: original.length,
      integrity: "identical",
      leadingZero: "preserved",
    })?.status,
  ).toBe("pass");
});
