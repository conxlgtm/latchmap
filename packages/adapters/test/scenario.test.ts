import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { payloadDigest } from "../src/contracts/canonical.ts";
import { decodeDocument } from "../src/contracts/read.ts";
import { decodeScenarioYaml, scenario } from "../src/contracts/scenario.ts";

const json = readFileSync(
  new URL("../../../examples/scenario-small.json", import.meta.url),
  "utf8",
);
const yaml = readFileSync(
  new URL("../../../examples/scenario-small.yaml", import.meta.url),
  "utf8",
);
const jsonBytes = (input: unknown) => Buffer.from(JSON.stringify(input));
const decodeYaml = (input: string) => decodeScenarioYaml(Buffer.from(input));
const fresh = () => scenario.parse(JSON.parse(json));

function rejectJson(input: unknown, path: string, code = "INVALID_DOCUMENT") {
  expect(() => decodeDocument(jsonBytes(input))).toThrowError(
    expect.objectContaining({ code, path }),
  );
}

test("normalizes both example formats to the same scenario and digest", () => {
  const fromJson = decodeDocument(Buffer.from(json));
  const fromYaml = decodeYaml(yaml);
  expect(fromYaml).toEqual(fromJson);
  expect(fromYaml.observe).toEqual(["2027-02-01T00:00:00.000Z"]);
  expect(payloadDigest("scenario", fromYaml)).toBe(
    payloadDigest("scenario", fromJson),
  );
});

test("the bundled scenario pins the exact synthetic population, cutoff, and capability artifacts", () => {
  const doc = fresh();
  for (const [kind, file] of [
    ["population", "population-small.json"],
    ["policy", "cutoff.json"],
    ["capabilities", "simulation-capabilities.json"],
  ] as const) {
    const artifact = decodeDocument(
      readFileSync(new URL(`../../../examples/${file}`, import.meta.url)),
    );
    expect(artifact.kind).toBe(kind);
    expect(doc[kind]).toMatchObject({
      file,
      digest: payloadDigest(kind, artifact),
    });
    if (artifact.kind === "population") {
      expect(doc.snapshot).toBe(artifact.asOf);
      expect(doc.scope).toEqual([artifact.rp]);
    }
  }
});

test.each(["capabilityChanges", "granularity"] as const)(
  "requires an explicit %s in both scenario formats",
  (field) => {
    rejectJson({ ...fresh(), [field]: undefined }, `/${field}`);
    const input = yaml.replace(new RegExp(`^${field}: .*\\n`, "mu"), "");
    expect(() => decodeYaml(input)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT", path: `/${field}` }),
    );
  },
);

test("validates an explicit daily schedule and a shared outage during a wave hold", () => {
  const doc = fresh();
  const endExclusive = "2027-01-22T00:00:00Z";
  const activity = {
    kind: "perDay",
    start: "2027-01-15T00:00:00Z",
    endExclusive,
    dailyReturnBps: 250,
  };
  const phased = {
    ...doc,
    strategy: { kind: "phased", campaign: "small-planned" },
    rollout: [
      {
        action: "expand",
        stratum: "baseline",
        at: doc.start,
        basisPoints: 2500,
      },
      {
        action: "hold",
        stratum: "baseline",
        at: activity.start,
        pausePrompts: true,
      },
      {
        action: "resume",
        stratum: "baseline",
        at: endExclusive,
        basisPoints: 5000,
        continuation: { kind: "reviewed-schedule", review: "wave-review" },
      },
    ],
    defaultProfile: {
      ...doc.defaultProfile,
      profile: { ...doc.defaultProfile.profile, activity },
    },
    outages: [
      {
        id: "shared",
        kind: "sharedInterval",
        affected: "opportunity",
        strata: ["dormant", "baseline"],
        start: activity.start,
        endExclusive,
      },
    ],
    granularity: { kind: "fixedBins", seconds: 86400 },
  };
  expect(decodeDocument(jsonBytes(phased))).toMatchObject({
    rollout: [
      { basisPoints: 2500 },
      { pausePrompts: true },
      {
        at: "2027-01-22T00:00:00.000Z",
        basisPoints: 5000,
        continuation: { kind: "reviewed-schedule", review: "wave-review" },
      },
    ],
    outages: [{ strata: ["baseline", "dormant"] }],
  });
  rejectJson(
    {
      ...phased,
      defaultProfile: {
        ...phased.defaultProfile,
        profile: {
          ...phased.defaultProfile.profile,
          activity: { ...activity, endExclusive: "2027-01-22T00:00:01Z" },
        },
      },
    },
    "/defaultProfile/profile/activity/endExclusive",
    "INVALID_CHRONOLOGY",
  );
});

test("accepts stage outages across the cutoff and sorts their references", () => {
  const doc = fresh();
  const start = "2027-01-31T00:00:00.000Z";
  const cutoff = "2027-02-01T00:00:00.000Z";
  const stages = [
    "commit",
    "consent",
    "create",
    "offer",
    "proof",
    "recovery-complete",
    "recovery-contact",
    "retirement",
  ];
  const outages = stages.map((affected) => ({
    id: affected,
    kind: "sharedInterval",
    affected,
    strata: ["baseline", "dormant"],
    start,
    endExclusive: doc.endExclusive,
  }));
  const input = {
    ...doc,
    strategy: {
      kind: "deadline-driven",
      campaign: "demo",
      cutoff,
      lateEnrollment: "disabled",
    },
    outages: outages
      .map((outage) => ({ ...outage, strata: ["dormant", "baseline"] }))
      .reverse(),
  };
  expect(decodeDocument(jsonBytes(input))).toMatchObject({ outages });
  rejectJson(
    { ...input, outages: [{ ...outages[0], affected: "prove" }] },
    "/outages/0/affected",
  );
});

test("requires every enabled event distribution and rejects out-of-range rates", () => {
  const doc = fresh();
  const profile = doc.defaultProfile.profile;
  if (
    profile.enrollment.mode !== "enabled" ||
    profile.activity.kind !== "oneOpportunity"
  )
    throw new Error("Expected the one-opportunity example");
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...profile,
          activity: { ...profile.activity, returnBps: 10001 },
        },
      },
    },
    "/defaultProfile/profile/activity/returnBps",
  );
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...profile,
          enrollment: { ...profile.enrollment, proveBps: undefined },
        },
      },
    },
    "/defaultProfile/profile/enrollment/proveBps",
  );
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...profile,
          recovery: { mode: "enabled", eligibleBps: 10000 },
        },
      },
    },
    "/defaultProfile/profile/recovery/contactBps",
  );
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...profile,
          enrollment: { ...profile.enrollment, proofDelaySeconds: -1 },
        },
      },
    },
    "/defaultProfile/profile/enrollment/proofDelaySeconds",
  );
});

test("preserves optional enrollment controls and checks their bounds", () => {
  const doc = fresh();
  const profile = doc.defaultProfile.profile;
  const withEnrollment = (fields: Record<string, unknown>) => ({
    ...doc,
    defaultProfile: {
      ...doc.defaultProfile,
      profile: {
        ...profile,
        enrollment: { ...profile.enrollment, ...fields },
      },
    },
  });
  const controls = {
    abandonBps: 0,
    commitDelaySeconds: 0,
    secondaryDeviceAvailabilityBps: 10_000,
    unsafeCounterfactual: { localOverwriteBps: 10_000 },
  };
  expect(decodeDocument(jsonBytes(withEnrollment(controls)))).toMatchObject({
    defaultProfile: { profile: { enrollment: controls } },
  });
  for (const key of Object.keys(controls))
    expect(profile.enrollment).not.toHaveProperty(key);
  for (const [fields, path] of [
    [{ abandonBps: 10_001 }, "abandonBps"],
    [{ commitDelaySeconds: -1 }, "commitDelaySeconds"],
    [{ commitDelaySeconds: 730 * 86_400 + 1 }, "commitDelaySeconds"],
    [{ secondaryDeviceAvailabilityBps: -1 }, "secondaryDeviceAvailabilityBps"],
    [
      { unsafeCounterfactual: { localOverwriteBps: 10_001 } },
      "unsafeCounterfactual/localOverwriteBps",
    ],
    [
      { unsafeCounterfactual: { localOverwriteBps: 0, extra: true } },
      "unsafeCounterfactual",
    ],
  ] as const) {
    rejectJson(
      withEnrollment(fields),
      `/defaultProfile/profile/enrollment/${path}`,
    );
  }
});

test("requires explicit retry, denominator, profile and dependence", () => {
  const doc = fresh();
  rejectJson({ ...doc, retry: undefined }, "/retry");
  rejectJson(
    { ...doc, goal: { ...doc.goal, denominator: undefined } },
    "/goal/denominator",
  );
  rejectJson({ ...doc, defaultProfile: undefined }, "/defaultProfile");
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...doc.defaultProfile.profile,
          dependence: undefined,
        },
      },
    },
    "/defaultProfile/profile/dependence",
  );
  rejectJson(
    {
      ...doc,
      retry: {
        ...doc.retry,
        enrollment: { mode: "bounded", maxAttempts: 21, cooldownSeconds: 60 },
      },
    },
    "/retry/enrollment/maxAttempts",
  );
});

test("rejects impossible times, including the exclusive endpoint", () => {
  const doc = fresh();
  rejectJson(
    { ...doc, endExclusive: doc.start },
    "/endExclusive",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    { ...doc, start: "2026-12-31T00:00:00Z" },
    "/start",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    { ...doc, endExclusive: "2029-01-01T00:00:01Z" },
    "/endExclusive",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    { ...doc, start: "2027-01-02T00:00:00Z" },
    "/preWindow",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    { ...doc, observe: [doc.endExclusive] },
    "/observe/0",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    { ...doc, observe: [doc.observe[0], doc.start] },
    "/observe/1",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    {
      ...doc,
      capabilityChanges: [
        { at: doc.endExclusive, capabilities: doc.capabilities },
      ],
    },
    "/capabilityChanges/0/at",
    "INVALID_CHRONOLOGY",
  );
  rejectJson(
    {
      ...doc,
      defaultProfile: {
        ...doc.defaultProfile,
        profile: {
          ...doc.defaultProfile.profile,
          activity: {
            kind: "schedule",
            opportunities: [doc.endExclusive],
            returnBps: 1,
          },
        },
      },
    },
    "/defaultProfile/profile/activity/opportunities/0",
    "INVALID_CHRONOLOGY",
  );
});

test.each([
  ["deadline-driven", "cutoff", "lateEnrollment"],
  ["emergency", "incidentAt", "replacement"],
] as const)(
  "requires the %s boundary within the scenario window",
  (kind, time, mode) => {
    const doc = fresh();
    const atStart = {
      kind,
      campaign: "demo",
      [time]: doc.start.replace(".000Z", "Z"),
      [mode]: "disabled",
    };
    expect(
      decodeDocument(jsonBytes({ ...doc, strategy: atStart })),
    ).toMatchObject({ strategy: { [time]: doc.start } });
    for (const at of [
      new Date(Date.parse(doc.start) - 1).toISOString(),
      doc.endExclusive,
    ]) {
      rejectJson(
        { ...doc, strategy: { ...atStart, [time]: at } },
        `/strategy/${time}`,
        "INVALID_CHRONOLOGY",
      );
    }
  },
);

test("permits equal priorities only where higher-priority selectors fully cover the overlap", () => {
  const doc = fresh();
  const profile = doc.defaultProfile.profile;
  const staff = {
    id: "staff",
    priority: 1,
    selector: { cohort: "staff" },
    profile,
  };
  const high = {
    id: "high",
    priority: 1,
    selector: { criticality: "high" },
    profile,
  };
  const intersection = { cohort: "staff", criticality: "high" };
  const higher = {
    id: "staff-high",
    priority: 2,
    selector: intersection,
    profile,
  };
  const scope = ["demo", "other"];
  const scenario = { ...doc, scope, strata: [staff, high, higher] };
  expect(decodeDocument(jsonBytes(scenario))).toMatchObject({
    strata: [{ id: "staff-high" }, { id: "high" }, { id: "staff" }],
  });
  const first = {
    ...higher,
    id: "demo-high",
    selector: { ...intersection, rp: "demo" },
  };
  const second = {
    ...higher,
    id: "other-high",
    selector: { ...intersection, rp: "other" },
  };
  expect(
    decodeDocument(
      jsonBytes({ ...scenario, strata: [staff, high, first, second] }),
    ),
  ).toMatchObject({
    strata: [
      { id: "demo-high" },
      { id: "other-high" },
      { id: "high" },
      { id: "staff" },
    ],
  });
  rejectJson(
    { ...scenario, strata: [staff, high, first] },
    "/strata/1/priority",
  );
  rejectJson(
    {
      ...scenario,
      strata: [
        staff,
        high,
        { ...higher, selector: { ...intersection, operationalGroup: "ops" } },
      ],
    },
    "/strata/1/priority",
  );
});

test("rejects unknown scopes, ambiguous selector priorities and invalid wave transitions", () => {
  const doc = fresh();
  const stratum = {
    id: "priority",
    priority: 1,
    selector: { rp: "demo" },
    profile: doc.defaultProfile.profile,
  };
  rejectJson(
    { ...doc, strata: [{ ...stratum, selector: { rp: "not-declared" } }] },
    "/strata/0/selector/rp",
    "UNDECLARED_RP",
  );
  const overlap = {
    ...stratum,
    id: "operations",
    selector: { operationalGroup: "ops" },
  };
  rejectJson({ ...doc, strata: [stratum, overlap] }, "/strata/1/priority");
  const distinct = [stratum, { ...overlap, priority: 2 }];
  expect(decodeDocument(jsonBytes({ ...doc, strata: distinct }))).toMatchObject(
    {
      strata: [{ id: "operations" }, { id: "priority" }],
    },
  );
  rejectJson(
    {
      ...doc,
      strategy: { kind: "phased", campaign: "demo" },
      rollout: [
        {
          action: "resume",
          stratum: doc.defaultProfile.id,
          at: doc.start,
          basisPoints: 10000,
          continuation: { kind: "counterfactual" },
        },
      ],
    },
    "/rollout/0/action",
  );
  rejectJson(
    {
      ...doc,
      outages: [
        {
          id: "outage",
          kind: "sharedInterval",
          affected: "enrollment",
          strata: ["unlisted"],
          start: doc.start,
          endExclusive: doc.endExclusive,
        },
      ],
    },
    "/outages/0/strata/0",
  );
});

test("requires an explicit, monotone continuation to leave a wave hold", () => {
  const doc = fresh();
  const stratum = doc.defaultProfile.id;
  const held = {
    ...doc,
    strategy: { kind: "phased", campaign: "demo" },
    rollout: [
      { action: "expand", at: doc.start, stratum, basisPoints: 2500 },
      {
        action: "hold",
        at: "2027-01-10T00:00:00Z",
        stratum,
        pausePrompts: false,
      },
    ],
  };
  const next = {
    action: "resume",
    at: "2027-01-15T00:00:00Z",
    stratum,
    basisPoints: 5000,
  };
  const withNext = (step: unknown) => ({
    ...held,
    rollout: [...held.rollout, step],
  });
  rejectJson(withNext({ ...next, action: "expand" }), "/rollout/2/action");
  rejectJson(withNext(next), "/rollout/2/continuation");
  rejectJson(
    withNext({ ...next, continuation: { kind: "reviewed-schedule" } }),
    "/rollout/2/continuation/review",
  );
  const continuation = { kind: "counterfactual" };
  rejectJson(
    withNext({ ...next, continuation: { ...continuation, review: "review" } }),
    "/rollout/2/continuation",
  );
  rejectJson(
    withNext({ ...next, continuation, basisPoints: 2499 }),
    "/rollout/2/basisPoints",
  );

  const encoded = JSON.stringify(withNext({ ...next, continuation }));
  for (const decode of [
    (input: string) => decodeDocument(Buffer.from(input)),
    decodeYaml,
  ]) {
    expect(
      decode(encoded.replace('"basisPoints":5000', '"basisPoints":50.00e2')),
    ).toMatchObject({
      rollout: [
        { action: "expand" },
        { action: "hold" },
        { action: "resume", basisPoints: 5000, continuation },
      ],
    });
    expect(() =>
      decode(
        encoded.replace(
          '"basisPoints":5000',
          '"basisPoints":5000.00000000000001',
        ),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "INVALID_NUMBER",
        path: "/rollout/2/basisPoints",
      }),
    );
  }
});

test("rejects unsafe artifacts and unbounded aliases", () => {
  const doc = fresh();
  for (const file of [
    "../r.json",
    "/r.json",
    "https://example.invalid/r.json",
    "nested/r.json",
    "r.yaml",
    "%2e%2e.json",
    "NUL.json",
  ])
    rejectJson(
      { ...doc, population: { ...doc.population, file } },
      "/population/file",
    );
  rejectJson(
    { ...doc, policy: { ...doc.policy, digest: "f".repeat(63) } },
    "/policy/digest",
  );
  rejectJson({ ...doc, seed: "s".repeat(97) }, "/seed");
  rejectJson(
    { ...doc, limits: { ...doc.limits, maxExecutedEvents: 250000001 } },
    "/limits/maxExecutedEvents",
  );
});

test.each([
  [`${yaml}\nid: duplicate\n`, "DUPLICATE_KEY"],
  [yaml.replace("kind: scenario", "kind: &item scenario"), "NON_JSON_VALUE"],
  [`${yaml}\nextra: *item\n`, "NON_JSON_VALUE"],
  [yaml.replace("kind: scenario", "kind: !!str scenario"), "NON_JSON_VALUE"],
  [yaml.replace("kind: scenario", "kind: ! scenario"), "NON_JSON_VALUE"],
  [`%YAML 1.1\n---\n${yaml}`, "NON_JSON_VALUE"],
  [`${yaml}\n<<: {}\n`, "NON_JSON_VALUE"],
  [`${yaml}\n---\nother: value\n`, "NON_JSON_VALUE"],
  [`${yaml}\nextra: .nan\n`, "NON_JSON_VALUE"],
  [`${yaml}\nextra: 0x1\n`, "NON_JSON_VALUE"],
  [`${yaml}\nday: 2027-01-01\n`, "NON_JSON_VALUE"],
  [`${yaml}\nvalue:\n`, "NON_JSON_VALUE"],
  [`${yaml}\n? [complex, key]\n: 4\n`, "NON_JSON_VALUE"],
  [`\uFEFF${yaml}`, "NON_JSON_VALUE"],
  ["bad: [1, 2", "INVALID_YAML"],
] as const)(
  "rejects YAML outside the scenario subset (case %#)",
  (input, code) => {
    expect(() => decodeYaml(input)).toThrowError(
      expect.objectContaining({ code, path: "" }),
    );
  },
);

test.each(["8500.00000000000001", "1e-400", "9007199254740992"])(
  "rejects unsafe or falsely precise rates in both formats (case %#)",
  (literal) => {
    const expected = {
      code: "INVALID_NUMBER",
      path: "/defaultProfile/profile/activity/returnBps",
    };
    expect(() =>
      decodeYaml(yaml.replace("returnBps: 8500", `returnBps: ${literal}`)),
    ).toThrowError(expect.objectContaining(expected));
    expect(() =>
      decodeDocument(
        Buffer.from(
          json.replace('"returnBps": 8500', `"returnBps": ${literal}`),
        ),
      ),
    ).toThrowError(expect.objectContaining(expected));
  },
);

test.each([
  ["abandonBps", "abandonBps: 1e-400", '"abandonBps": 1e-400'],
  [
    "commitDelaySeconds",
    "commitDelaySeconds: 1e-400",
    '"commitDelaySeconds": 1e-400',
  ],
  [
    "secondaryDeviceAvailabilityBps",
    "secondaryDeviceAvailabilityBps: 1e-400",
    '"secondaryDeviceAvailabilityBps": 1e-400',
  ],
  [
    "unsafeCounterfactual/localOverwriteBps",
    "unsafeCounterfactual: { localOverwriteBps: 1e-400 }",
    '"unsafeCounterfactual": { "localOverwriteBps": 1e-400 }',
  ],
])(
  "rejects falsely precise enrollment control %s in both formats",
  (path, yamlField, jsonField) => {
    const expected = {
      code: "INVALID_NUMBER",
      path: `/defaultProfile/profile/enrollment/${path}`,
    };
    expect(() =>
      decodeYaml(
        yaml.replace(
          "commitBps: 10000",
          `commitBps: 10000\n      ${yamlField}`,
        ),
      ),
    ).toThrowError(expect.objectContaining(expected));
    expect(() =>
      decodeDocument(
        Buffer.from(
          json.replace(
            '"commitBps": 10000',
            `"commitBps": 10000, ${jsonField}`,
          ),
        ),
      ),
    ).toThrowError(expect.objectContaining(expected));
  },
);

test("accepts exact integral decimals, and keeps undeclared names out of diagnostics", () => {
  expect(
    decodeYaml(yaml.replace("returnBps: 8500", "returnBps: 85.00e2")),
  ).toEqual(fresh());
  expect(() =>
    decodeYaml(`${yaml}\nprivate-input-key: 1.0000000000000001\n`),
  ).toThrowError(expect.objectContaining({ code: "INVALID_NUMBER", path: "" }));
});

test("checks UTF-8 and depth before validating scenario data", () => {
  expect(() => decodeScenarioYaml(Uint8Array.of(0xff))).toThrowError(
    expect.objectContaining({ code: "INVALID_UNICODE", path: "" }),
  );
  expect(() =>
    decodeScenarioYaml(Buffer.from(yaml), { maxBytes: 1 }),
  ).toThrowError(
    expect.objectContaining({ code: "INPUT_TOO_LARGE", path: "" }),
  );
  expect(() =>
    decodeScenarioYaml(Buffer.from("nested: [[[[0]]]]"), { maxDepth: 3 }),
  ).toThrowError(expect.objectContaining({ code: "MAX_DEPTH", path: "" }));
});
