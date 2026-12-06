import { expect, test } from "vitest";
import {
  decodeDocument,
  payloadDigest,
  type ScenarioGridDocument,
  validateScenarioGrid,
  validationFacts,
} from "../src/contracts/index.ts";
import { exportSchema } from "../src/contracts/schemas.ts";

const digest = "a".repeat(64);
const control = { file: "scenario.small.json", digest };
const settings = [
  { id: "z", control },
  { id: "a", control, variant: { file: "scenario.small.yml", digest } },
];
const grid: ScenarioGridDocument = {
  kind: "scenario-grid",
  schemaVersion: "1.0",
  id: "grid",
  seeds: ["seed-z", "seed-a"],
  settings,
  limits: {
    maxRuns: 6,
    maxAccountRuns: 16_000_000,
    maxExecutedEvents: 250_000_000,
    maxWallSeconds: 3600,
  },
};

const decode = (value: unknown) =>
  decodeDocument(Buffer.from(JSON.stringify(value)));

function reject(value: unknown, path: string, code = "INVALID_DOCUMENT") {
  expect(() => validateScenarioGrid(value)).toThrowError(
    expect.objectContaining({ code, path }),
  );
}

test("normalizes setting order but preserves explicit seed order", () => {
  const normalized = validateScenarioGrid(grid);
  expect(normalized.settings.map(({ id }) => id)).toEqual(["a", "z"]);
  expect(normalized.seeds).toEqual(["seed-z", "seed-a"]);
  expect(grid.settings.map(({ id }) => id)).toEqual(["z", "a"]);
  const fingerprint = payloadDigest("scenario-grid", normalized);
  expect(
    payloadDigest(
      "scenario-grid",
      decode({ ...grid, settings: [...settings].reverse() }),
    ),
  ).toBe(fingerprint);
  expect(
    payloadDigest(
      "scenario-grid",
      decode({ ...grid, seeds: [...grid.seeds].reverse() }),
    ),
  ).not.toBe(fingerprint);
  expect(payloadDigest("scenario", normalized)).not.toBe(fingerprint);
});

test("counts each arm per seed even when both arms use the same reference", () => {
  const sameArms = {
    ...grid,
    settings: [{ id: "paired", control, variant: control }],
    limits: { ...grid.limits, maxRuns: 4 },
  };
  expect(validateScenarioGrid(sameArms).settings).toEqual(sameArms.settings);
  reject(
    { ...sameArms, limits: { ...sameArms.limits, maxRuns: 3 } },
    "/limits/maxRuns",
  );
});

test("rejects duplicate aliases at their original input positions", () => {
  reject(
    { ...grid, seeds: ["secret", "secret"] },
    "/seeds/1",
    "DUPLICATE_REFERENCE",
  );
  reject(
    { ...grid, settings: [settings[1], { id: "a", control }] },
    "/settings/1/id",
    "DUPLICATE_REFERENCE",
  );
});

test.each([
  "../scenario.json",
  "folder\\scenario.yml",
  "CoN.extra.json",
  "lPt9.yaml",
  "scenario.json.",
  "scenario.yml ",
  "scenario.yaml\n",
  "scenario..json",
  "scenario.txt",
])("rejects an unsafe or unsupported filename: %j", (file) => {
  reject(
    { ...grid, settings: [{ id: "a", control: { file, digest } }] },
    "/settings/0/control/file",
  );
});

test("rejects missing and extra fields without echoing extra keys", () => {
  reject({ ...grid, settings: [{ id: "a" }] }, "/settings/0/control");
  reject(
    { ...grid, settings: [{ id: "a", control: { ...control, secret: true } }] },
    "/settings/0/control",
  );
});

test.each([
  ["maxRuns", 257],
  ["maxAccountRuns", 16_000_001],
  ["maxExecutedEvents", 250_000_001],
  ["maxWallSeconds", 3601],
] as const)("bounds %s", (field, value) => {
  reject(
    { ...grid, limits: { ...grid.limits, [field]: value } },
    `/limits/${field}`,
  );
  reject(
    { ...grid, limits: { ...grid.limits, [field]: 0 } },
    `/limits/${field}`,
  );
});

test("bounds grid axes independently of the predicted run count", () => {
  reject({ ...grid, seeds: [] }, "/seeds");
  reject({ ...grid, settings: [] }, "/settings");
  reject(
    { ...grid, seeds: Array.from({ length: 129 }, (_, index) => `s${index}`) },
    "/seeds",
  );
  reject(
    {
      ...grid,
      settings: Array.from({ length: 33 }, (_, index) => ({
        id: `s${index}`,
        control,
      })),
    },
    "/settings",
  );
});

test.each(["6.00000000000000001", "9007199254740993"])(
  "rejects an inexact JSON run limit: %s",
  (limit) => {
    const bytes = Buffer.from(
      JSON.stringify(grid).replace('"maxRuns":6', `"maxRuns":${limit}`),
    );
    expect(() => decodeDocument(bytes)).toThrowError(
      expect.objectContaining({
        code: "INVALID_NUMBER",
        path: "/limits/maxRuns",
      }),
    );
  },
);

test("exports the grid schema and accepts its structure-only fingerprint report", () => {
  expect(exportSchema("scenario-grid")).toMatchObject({
    $id: "urn:latchmap:schema:1.0:scenario-grid",
    additionalProperties: false,
    properties: { seeds: { maxItems: 128, uniqueItems: true } },
  });
  const summary = {
    basis: "document-structure",
    semanticDigest: payloadDigest("scenario-grid", decode(grid)),
  } as const;
  const facts = validationFacts(summary, []);
  expect(
    decode({
      kind: "validation",
      schemaVersion: "1.0",
      inputKind: "scenario-grid",
      summary,
      ...facts,
    }),
  ).toMatchObject({
    inputKind: "scenario-grid",
    summary,
    notice:
      "Document structure only. Evidence and readiness were not assessed.",
  });
});
