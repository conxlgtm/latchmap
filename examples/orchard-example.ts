import type { InventoryData } from "../packages/adapters/src/account-model.ts";

type Evidence = InventoryData["evidence"][number];
const rp = "orchard";
const environment = "paper-drill";
const assurance = "standard";
const accounts = [
  "Aster",
  "Birch",
  "Cedar",
  "Dogwood",
  "Elm",
  "Fir",
  "Grove",
  "Hazel",
] as const;
const sourceSignIn = "2027-10-12T09:00:00.000Z";
const targetSignIn = "2027-10-14T11:45:00.000Z";
const keys = [
  // Account, credential, COSE algorithm, key type, curve, assertion time if proved.
  ["Aster", "Aster-key1", -7, 2, 1, sourceSignIn],
  ["Birch", "Birch-key1", -9, 2, 1, sourceSignIn],
  ["Cedar", "Cedar-key1", -8, 1, 6, sourceSignIn],
  ["Cedar", "Cedar-key2", -35, 2, 2, targetSignIn],
  ["Dogwood", "Dogwood-key1", -19, 1, 6, sourceSignIn],
  ["Elm", "Elm-key1", -7, 2, 1, sourceSignIn],
  ["Elm", "Elm-key2", -19, 1, 6, sourceSignIn],
  ["Fir", "Fir-key1", -9, 2, 1, sourceSignIn],
  ["Grove", "Grove-key1", -7, 2, 1, sourceSignIn],
  ["Grove", "Grove-key2", -35, 2, 2, targetSignIn],
] as const;
const otherMethods = [
  ["Birch", "Birch-recovery", "recovery"],
  ["Cedar", "Cedar-recovery", "recovery"],
  ["Fir", "Fir-direct", "direct"],
] as const;

// Each synthetic event links its own assertion or method check to both assurance claims.
const events = {
  "Aster-key1":
    "18e1c29d802f084a69d1ea2e2b79d4273913af88fcffb9bd221e0d829efdf09f",
  "Birch-key1":
    "da2ce37d3d3d733ce537b17fa9e615eff044edd2ed49f5dea44aef3134f2738d",
  "Birch-recovery":
    "699eadc93f4eadc732c67c4149ef3f3a21ac95914ebb17a4a523ab220a2daaa7",
  "Cedar-key1":
    "cc6a64e35f51ee6ae2951925b04cf654c7b5a2703916c1a26f31d7a910eb718e",
  "Cedar-key2":
    "bbd61039dc62a48f1f3c4f59b1b2f5d9e6a37408318e00bdc71272c297fe864f",
  "Cedar-recovery":
    "45e4b84b11fd85f70b8a51af0624945daa46bd75660a7a54d85a7c1cb6f237c8",
  "Dogwood-key1":
    "c209c12b73584f4d1441f5629da14f53bc126fe1aba3eb5483d2251edf5a1725",
  "Elm-key1":
    "57e2b66ec58706072598c99f9058fcfa57bc507143d4345345f18c121183aaea",
  "Elm-key2":
    "0a79d47ee7e1bea2973041cdcb310f22c07fa091499c1d1517699a350cce315c",
  "Fir-key1":
    "bcba9efffe2459dce38d51858613892e0577c98d3fe79fe2f0fb6128ea8c5e39",
  "Fir-direct":
    "a92a25daed663b39d9a9281b06bbeea56ca14bc4a76859514c21ef1164b0749f",
  "Grove-key1":
    "d1802584a1f1a4e80fe64d7eeb0f238fa1cac9964492db666eb095f867122cc7",
  "Grove-key2":
    "42804d9f66d9479e836b0c8458891a3566aec92cbae481f73902910bd8fa42cd",
} as const;

/** Build Orchard's fixed snapshot. Only the test variant includes Cedar's later sign-in. */
export function orchardExample(
  variant: "pending" | "proved" = "pending",
): InventoryData {
  const evidence: Evidence[] = [];
  function record(
    account: string,
    subject: keyof typeof events,
    alg: Evidence["scope"]["alg"],
    at: string,
    claim: string,
  ) {
    const id = `${subject}-${claim}`;
    evidence.push({
      id,
      claim,
      subject,
      account,
      scope: { rp, environment, alg },
      at,
      expiresAt: null,
      outcome: "positive",
      confidence: "high",
      artifactDigest: [
        "assert",
        "verify-method",
        "user-verification",
        "phishing-resistance",
      ].includes(claim)
        ? events[subject]
        : null,
      source: "synthetic-orchard-ledger",
      rationale:
        "Synthetic account history for a planned sign-in policy rehearsal.",
      subtype: null,
      class: "imported-account-fact",
    });
    return id;
  }
  const credentials: InventoryData["credentials"][number][] = [];
  const methods: InventoryData["methods"][number][] = [];
  for (const account of accounts) {
    for (const [owner, credential, alg, keyType, curve, at] of keys) {
      if (owner !== account) continue;
      const createdAt =
        alg === -35 ? "2027-09-01T08:00:00.000Z" : "2026-09-01T08:00:00.000Z";
      const pending = credential === "Cedar-key2" && variant === "pending";
      const authority = record(
        account,
        credential,
        alg,
        createdAt,
        "independent-authority",
      );
      const links = [
        authority,
        record(account, credential, alg, createdAt, "register"),
        record(account, credential, alg, createdAt, "persist-credential"),
      ];
      if (!pending) {
        links.push(
          record(account, credential, alg, at, "reachable-credential"),
        );
        for (const claim of [
          "assert",
          "user-verification",
          "phishing-resistance",
        ])
          links.push(record(account, credential, alg, at, claim));
      }
      credentials.push({
        rp,
        account,
        credential,
        alg,
        keyType,
        curve,
        state: pending ? "pendingProof" : "active",
        persisted: true,
        usable: pending ? "unknown" : "yes",
        createdAt,
        lastAssertion: pending ? null : at,
        assurance,
        environment,
        authority: { kind: "independent", at: createdAt, evidence: authority },
        evidence: links,
      });
    }
    for (const [owner, method, kind] of otherMethods) {
      if (owner !== account) continue;
      const lastVerified = "2027-10-13T12:00:00.000Z";
      const claims = [
        "approve-method",
        "independent-method",
        "available-method",
        "verify-method",
        "user-verification",
        "phishing-resistance",
      ];
      methods.push({
        rp,
        account,
        method,
        kind,
        status: "approved",
        assurance,
        independent: "yes",
        available: "yes",
        lastVerified,
        algorithms: [],
        factors: [],
        evidence: claims.map((claim) =>
          record(
            account,
            method,
            { state: "not-applicable" },
            lastVerified,
            claim,
          ),
        ),
      });
    }
  }
  return {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: {
      asOf: "2027-10-15T12:00:00.000Z",
      scope: [rp],
      sourceClass: "synthetic",
      accountUniverse: accounts.length,
      coverage: {
        accounts: "complete",
        credentials: "complete",
        methods: "partial",
        evidence: "partial",
        sessions: "unknown",
      },
      mappingRevision: "orchard-v1",
      aliasNamespace: "orchard-eight",
    },
    accounts: accounts.map((account) => ({
      rp,
      account,
      assurance,
      coverage: {
        credentials: "complete",
        alternatives: "complete",
        recovery: account === "Dogwood" ? "unknown" : "complete",
      },
    })),
    credentials,
    methods,
    evidence,
    sessions: [],
  };
}
