import { accountAccess, modeledContext } from "@latchmap/auditor/account-view";
import {
  decodeDocument,
  payloadDigest,
  policyDigests,
} from "@latchmap/adapters/contracts";
import { compilePolicy } from "@latchmap/policy/compile";
import { expect, test } from "vitest";
import cutoff from "../../../examples/cutoff.json" with { type: "json" };
import capabilities from "../../../examples/simulation-capabilities.json" with { type: "json" };
import population from "../../../examples/population-small.json" with { type: "json" };
import { generatePopulation } from "../src/generate.ts";
import { authorityPresent, makeAccount } from "../src/simulation-facts.ts";

const instant = "2027-01-01T00:00:00.000Z";
const decode = (value: unknown) =>
  decodeDocument(Buffer.from(JSON.stringify(value)));
const cap = decode(capabilities);
const pol = decode(cutoff);
if (cap.kind !== "capabilities" || pol.kind !== "policy")
  throw new Error("Invalid synthetic fixture");
const policy = compilePolicy(pol, policyDigests);
const template = population.strata.find(({ id }) => id === "target-overlap");
if (!template) throw new Error("Missing synthetic scope");
const definition = decode({
  ...population,
  accountTotal: 1,
  strata: [
    {
      ...template,
      count: 1,
      credentials: template.credentials.map((row) =>
        row.alg === -257 ? { ...row, independentAuthority: true } : row,
      ),
      methods: [],
    },
  ],
});
if (definition.kind !== "population")
  throw new Error("Invalid synthetic population");
const digest = payloadDigest("population", definition);
const [data] = generatePopulation(definition, digest);
const source = data?.credentials.find(({ alg }) => alg === -7);
const target = data?.credentials.find(({ alg }) => alg === -257);
const [capability] = cap.entries;
if (!data || !source || !target || !capability)
  throw new Error("Incomplete synthetic fixture");

test("a credential-origin link stays visible and prevents independent retirement authority", () => {
  const enrollmentAt = "2026-12-31T23:57:00.000Z";
  const descendant = {
    ...target,
    authority: {
      kind: "credential",
      rp: source.rp,
      account: source.account,
      credential: source.credential,
      at: enrollmentAt,
    } as const,
  };
  const model = makeAccount(
    { ...data, credentials: [source, descendant] },
    cap.entries,
    instant,
    digest,
  );
  const path = model.state.credentials.find(
    ({ subject }) => subject === target.credential,
  );
  expect(path).toMatchObject({
    assurance: { independent: null },
    authority: {
      complete: false,
      links: [
        {
          rp: source.rp,
          account: source.account,
          subject: source.credential,
          key: { alg: -7 },
          at: enrollmentAt,
        },
      ],
    },
  });
  const standalone = makeAccount(
    data,
    cap.entries,
    instant,
    digest,
  ).state.credentials.find(({ subject }) => subject === target.credential);
  expect(standalone).toMatchObject({
    assurance: { independent: true },
    authority: { complete: false, links: [] },
  });
});

test("RSA authorizer support requires the exact known modulus and exponent", () => {
  const state = makeAccount(data, cap.entries, instant, digest).state;
  const row = state.credentials.find(
    ({ subject }) => subject === target.credential,
  );
  expect(row).toMatchObject({
    device: null,
    key: { type: "RSA", modulusBits: null, exponent: null },
  });
  if (!row?.key || capability.key?.type !== "RSA")
    throw new Error("Expected synthetic RSA template");
  const bound = {
    ...row,
    key: { ...row.key, modulusBits: 2048, exponent: 65537 },
    device: {
      lane: capability.lane,
      scope: capability.scope,
      failureDomain: data.account.deviceProfile,
    },
  };
  expect(authorityPresent(cap.entries, data.account, bound, instant)).toBe(
    true,
  );
  for (const key of [
    { ...capability.key, modulusBits: 4096 },
    { ...capability.key, exponent: 3 },
  ]) {
    expect(
      authorityPresent([{ ...capability, key }], data.account, bound, instant),
    ).toBe(false);
  }
});

test("a modeled return does not replace a stored witness already using its proposed alias", () => {
  const original = data.evidence.find(
    ({ subject, claim }) =>
      subject === source.credential && claim === "persist-credential",
  );
  if (!original) throw new Error("Source persistence fact is missing");
  const imported = { ...original, id: "sim-e-0" };
  const model = makeAccount(
    {
      ...data,
      credentials: [
        {
          ...source,
          evidence: source.evidence.map((id) =>
            id === original.id ? imported.id : id,
          ),
        },
      ],
      evidence: data.evidence.map((record) =>
        record.id === original.id ? imported : record,
      ),
    },
    cap.entries,
    instant,
    digest,
  );
  const [row] = model.state.credentials;
  if (!row) throw new Error("Source did not reach model state");
  const returned = "2027-01-02T00:00:00.000Z";
  model.refresh(row, returned, cap.entries);
  expect(model.evidence.get(imported.id)).toEqual(imported);
  expect(
    accountAccess(
      model.bundle,
      model.evidence,
      modeledContext(policy, returned),
    ),
  ).toMatchObject({ bucket: "O", direct: "yes" });
});
