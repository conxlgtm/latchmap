import type {
  PolicyDocument,
  PolicyIncident,
} from "@latchmap/core/policy-types";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { payloadDigest } from "../src/contracts/canonical.ts";
import {
  incidentDigest,
  policy,
  policyDigest,
} from "../src/contracts/policy.ts";
import { decodeDocument } from "../src/contracts/read.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const portable = new Ajv2020({ strict: true, ownProperties: true }).compile(
  exportSchema("policy"),
);
const requirement = {
  requireUV: true,
  requirePhishingResistance: true,
  maxAgeMs: 60000,
};
const profile = {
  id: "standard",
  requirements: {
    register: requirement,
    authenticate: requirement,
    proof: requirement,
    "enroll-authority": requirement,
    "sensitive-session": requirement,
    retire: requirement,
    recover: requirement,
  },
};
const from = "2027-01-01T00:00:00Z";
const sourceRule = {
  alg: -7,
  actions: ["proof", "authenticate"],
  cohorts: ["z", "a"],
  from,
  until: null,
  requireUV: true,
} as const;
const targetRule = {
  alg: -9,
  actions: ["register"],
  cohorts: null,
  from: null,
  until: null,
  requireUV: true,
} as const;
const revision = {
  id: "revision",
  effective: from,
  mode: "ordinary",
  register: [-9, -257],
  authenticate: [-7, -9, -257],
  deprecatedForRegistration: [-7],
  distrust: [],
  restrictions: [targetRule, sourceRule],
  eligibleCohorts: ["z", "a"],
  retirement: "after-proof",
} as const;
const family = {
  id: "incident",
  effective: "2027-02-01T00:00:00.1Z",
  suspectedSince: "2027-01-20T00:00:00Z",
  priorDigest: null,
  rationale: "Synthetic incident.",
  selector: {
    kind: "key-family",
    keyType: "EC2",
    curve: "P-256",
    algorithms: [-7, -9],
    unresolvedAlgorithms: [56789, 45678],
  },
} as const satisfies PolicyIncident;
const sample = {
  kind: "policy",
  schemaVersion: "1.0",
  rp: "rp-A",
  sources: [123456, -7],
  targets: [-9, -257],
  profiles: [profile, { ...profile, id: "alternate" }],
  revisions: [revision],
  incidents: [family],
} as const satisfies PolicyDocument;

const normalizedFamily = {
  ...family,
  effective: "2027-02-01T00:00:00.100Z",
  suspectedSince: "2027-01-20T00:00:00.000Z",
  selector: {
    ...family.selector,
    algorithms: [-9, -7],
    unresolvedAlgorithms: [45678, 56789],
  },
};
const head = payloadDigest("policy", {
  purpose: "incident",
  rp: sample.rp,
  entry: normalizedFamily,
});
const expected = {
  ...sample,
  sources: [-7, 123456],
  targets: [-257, -9],
  profiles: [sample.profiles[1], profile],
  revisions: [
    {
      ...revision,
      effective: "2027-01-01T00:00:00.000Z",
      authenticate: [-257, -9, -7],
      eligibleCohorts: ["a", "z"],
      restrictions: [
        {
          ...sourceRule,
          actions: ["authenticate", "proof"],
          cohorts: ["a", "z"],
          from: "2027-01-01T00:00:00.000Z",
        },
        targetRule,
      ],
    },
  ],
  incidents: [normalizedFamily],
} as const satisfies PolicyDocument;

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

test("normalizes sets and dates without changing registration preference", () => {
  expect(portable(sample)).toBe(true);
  expect(decodeDocument(bytes(sample))).toEqual(expected);
  expect(incidentDigest(sample.rp, family)).toBe(head);
  expect(incidentDigest("rp-B", family)).not.toBe(head);
  const digest = payloadDigest("policy", expected);
  expect(policyDigest(sample)).toBe(digest);
  expect(policyDigest(expected)).toBe(digest);
  expect(
    policyDigest({
      ...sample,
      revisions: [{ ...revision, register: [-257, -9] }],
    }),
  ).not.toBe(digest);
  expect(sample.revisions[0].restrictions[0]).toBe(targetRule);
  expect(family.selector.algorithms).toEqual([-7, -9]);
});

test("supplied continuity checks prior links but cannot attest to a missing suffix", () => {
  const amendment = {
    ...family,
    id: "amendment",
    effective: "2027-03-01T00:00:00Z",
    suspectedSince: null,
    priorDigest: head,
  };
  const amended = { ...sample, incidents: [family, amendment] };
  expect(decodeDocument(bytes(amended))).toMatchObject({
    incidents: [
      normalizedFamily,
      {
        ...amendment,
        effective: "2027-03-01T00:00:00.000Z",
        selector: normalizedFamily.selector,
      },
    ],
  });
  expect(() =>
    decodeDocument(bytes({ ...amended, incidents: [amendment] })),
  ).toThrowError(
    expect.objectContaining({
      code: "HISTORY_DIVERGED",
      path: "/incidents/0/priorDigest",
    }),
  );
  expect(decodeDocument(bytes(sample))).toEqual(expected);
  expect(policyDigest(sample)).not.toBe(policyDigest(amended));
  const selfAttested = {
    ...amended,
    anchor: { rp: sample.rp, head, policyDigest: policyDigest(amended) },
  };
  expect(portable(selfAttested)).toBe(false);
  expect(() => decodeDocument(bytes(selfAttested))).toThrowError(
    expect.objectContaining({ code: "INVALID_DOCUMENT", path: "" }),
  );
});

test("standalone and runtime readers reject missing fields, unknown actions and loose values", () => {
  const { recover, ...missing } = profile.requirements;
  for (const bad of [
    { ...sample, scheme: "invented" },
    { ...sample, profiles: [{ ...profile, requirements: missing }] },
    {
      ...sample,
      profiles: [{ ...profile, requireIndependentRecovery: false }],
    },
    {
      ...sample,
      profiles: [{ ...profile, requirements: { ...missing, reset: recover } }],
    },
    { ...sample, revisions: [{ ...revision, retirement: "automatic" }] },
    { ...sample, revisions: [{ ...revision, eligibleCohorts: [] }] },
    { ...sample, revisions: [{ ...revision, register: [-9, -9] }] },
    {
      ...sample,
      revisions: [
        {
          ...revision,
          restrictions: [{ ...targetRule, expression: "private" }],
        },
      ],
    },
    { ...sample, sources: [-2147483649] },
    { ...sample, targets: [2147483648] },
    {
      ...sample,
      incidents: [{ ...family, selector: { kind: "algorithm", alg: "-7" } }],
    },
    { ...sample, incidents: [{ ...family, priorDigest: "private" }] },
    { ...sample, incidents: [{ ...family, rationale: "  " }] },
    { ...sample, incidents: [{ ...family, effective: "2027-03-01" }] },
  ]) {
    expect(portable(bad)).toBe(false);
    expect(policy.safeParse(bad).success).toBe(false);
  }
});

test("semantic failures refer to the submitted indices before canonical sorting", () => {
  const bad = { ...sample, sources: [123456, 123456, -7] };
  expect(() => decodeDocument(bytes(bad))).toThrowError(
    expect.objectContaining({
      code: "DUPLICATE_REFERENCE",
      path: "/sources/1",
    }),
  );
  const overlap = {
    ...sample,
    revisions: [
      { ...revision, restrictions: [targetRule, sourceRule, sourceRule] },
    ],
  };
  expect(portable(overlap)).toBe(true);
  expect(() => decodeDocument(bytes(overlap))).toThrowError(
    expect.objectContaining({
      code: "POLICY_CONFLICT",
      path: "/revisions/0/restrictions/2",
    }),
  );
});

test("a destination no revision can authenticate is not a replacement offer", () => {
  const unreachable = {
    ...sample,
    revisions: [{ ...revision, authenticate: [-7, -257] }],
  };
  expect(portable(unreachable)).toBe(true);
  expect(() => decodeDocument(bytes(unreachable))).toThrowError(
    expect.objectContaining({ code: "POLICY_CONFLICT" }),
  );
});

const marker = "NUMBER_TOKEN";
const rewrites: [string, unknown][] = [
  ["/sources/1", { sources: [123456, marker] }],
  ["/targets/0", { targets: [marker, -257] }],
  ...(
    [
      "register",
      "authenticate",
      "deprecatedForRegistration",
      "distrust",
    ] as const
  ).map((field): [string, unknown] => [
    `/revisions/0/${field}/0`,
    { revisions: [{ ...revision, [field]: [marker] }] },
  ]),
  [
    "/revisions/0/restrictions/0/alg",
    {
      revisions: [
        { ...revision, restrictions: [{ ...sourceRule, alg: marker }] },
      ],
    },
  ],
  [
    "/incidents/0/selector/alg",
    {
      incidents: [{ ...family, selector: { kind: "algorithm", alg: marker } }],
    },
  ],
  ...(["algorithms", "unresolvedAlgorithms"] as const).map(
    (field): [string, unknown] => [
      `/incidents/0/selector/${field}/0`,
      {
        incidents: [
          { ...family, selector: { ...family.selector, [field]: [marker] } },
        ],
      },
    ],
  ),
  [
    "/profiles/0/requirements/sensitive-session/maxAgeMs",
    {
      profiles: [
        {
          ...profile,
          requirements: {
            ...profile.requirements,
            "sensitive-session": { ...requirement, maxAgeMs: marker },
          },
        },
      ],
    },
  ],
];

test.each(rewrites)(
  "rejects rounded input at %s before policy relations or hashes",
  (path, patch) => {
    const text = JSON.stringify(Object.assign({}, sample, patch));
    for (const value of ["-7.0000000000000001", "1e-400", "9007199254740993"]) {
      expect(() =>
        decodeDocument(
          Buffer.from(text.replace(JSON.stringify(marker), value)),
        ),
      ).toThrowError(expect.objectContaining({ code: "INVALID_NUMBER", path }));
    }
  },
);

test("reads exact signed integers independently of decimal or exponent notation", () => {
  const text = JSON.stringify(sample)
    .replace(
      '"sources":[123456,-7]',
      '"sources":[21474836470e-1,-70.00e-1,-2147483648.0]',
    )
    .replace('"register":[-9,-257]', '"register":[-0.9e1,-2570e-1]');
  expect(decodeDocument(Buffer.from(text))).toMatchObject({
    sources: [-2147483648, -7, 2147483647],
    revisions: [{ register: [-9, -257] }],
  });
});

test("rejects malformed JSON before evaluating the policy", () => {
  const text = JSON.stringify(sample);
  for (const [prefix, code] of [
    ["\ufeff", "INVALID_JSON"],
    ["/* comment */", "INVALID_JSON"],
  ]) {
    expect(() => decodeDocument(Buffer.from(prefix + text))).toThrowError(
      expect.objectContaining({ code }),
    );
  }
  expect(() =>
    decodeDocument(Buffer.from(text.replace('"rp":', '"rp":"private","rp":'))),
  ).toThrowError(expect.objectContaining({ code: "DUPLICATE_KEY", path: "" }));
});
