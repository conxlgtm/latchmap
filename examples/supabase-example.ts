import type { InventoryData } from "../packages/adapters/src/account-model.ts";

type Credential = InventoryData["credentials"][number];
type Evidence = InventoryData["evidence"][number];
type Method = InventoryData["methods"][number];

const rp = "demo";
const environment = "supabase-demo";
const asOf = "2027-01-31T23:59:59.000Z";
const es256 = -7;
const rs256 = -257;
const notApplicable = { state: "not-applicable" } as const;
const sourceCreatedAt = "2026-11-01T12:00:00.000Z";
const targetCreatedAt = "2027-01-05T12:00:00.000Z";
const accounts = ["A", "B", "C", "D", "E", "F", "G"] as const;

// These rows contain only facts from the stored credential snapshot.
const storedRows = [
  ["A", "A-source", es256, sourceCreatedAt, "2027-01-30T12:00:00.000Z"],
  ["A", "A-target", rs256, targetCreatedAt, "2027-01-18T12:00:00.000Z"],
  ["B", "B-source-1", es256, sourceCreatedAt, "2027-01-29T12:00:00.000Z"],
  ["B", "B-source-2", es256, sourceCreatedAt, null],
  ["C", "C-source", es256, sourceCreatedAt, "2026-11-12T12:00:00.000Z"],
  ["E", "E-source", es256, sourceCreatedAt, "2027-01-26T12:00:00.000Z"],
  ["F", "F-source", es256, sourceCreatedAt, "2027-01-27T12:00:00.000Z"],
  ["F", "F-target", rs256, targetCreatedAt, "2027-01-19T12:00:00.000Z"],
  ["G", "G-source", es256, sourceCreatedAt, "2027-01-28T12:00:00.000Z"],
] as const;

// The synthetic witness ledger has separate observations for each path.
const proofAt = {
  "A-source": "2027-01-31T23:55:00.000Z",
  "A-target": "2027-01-31T23:56:00.000Z",
  "B-source-1": "2027-01-31T23:54:00.000Z",
  "B-source-2": "2027-01-31T23:53:00.000Z",
  "C-source": "2027-01-02T12:00:00.000Z",
  "E-source": "2027-01-31T23:52:00.000Z",
  "F-source": "2027-01-31T23:51:00.000Z",
  "G-source": "2027-01-31T23:50:00.000Z",
} as const;
const fProofAt = "2027-01-31T23:58:00.000Z";
const methodProofs = [
  ["B", "B-recovery", "recovery", "2027-01-31T23:47:00.000Z"],
  ["F", "F-recovery", "recovery", "2027-01-31T23:48:00.000Z"],
  ["G", "G-direct", "direct", "2027-01-31T23:49:00.000Z"],
] as const;
const syntheticLedgerDigest =
  "165e271ff8036c70dc3c3b4d8a9f681a5d0035a2e22b221a2ba8634cec2a9e66";

export function supabaseExample(
  mode: "export-only" | "enriched" | "verified-f" = "enriched",
): InventoryData {
  const enriched = mode !== "export-only";
  const evidence: Evidence[] = [];

  function record(
    account: string,
    subject: string,
    alg: Evidence["scope"]["alg"],
    claim: string,
    at: string,
    options: { stored?: boolean; proof?: boolean; label?: string } = {},
  ): string {
    const id = `${subject}-${options.label ?? claim}`;
    const common = {
      id,
      claim,
      subject,
      account,
      scope: { rp, environment, alg },
      at,
      expiresAt: null,
      outcome: "positive",
      confidence: "high",
      artifactDigest: options.proof ? syntheticLedgerDigest : null,
    } as const;
    evidence.push(
      options.stored
        ? {
            ...common,
            source: "synthetic-supabase-export",
            rationale: "The synthetic export found the stored credential.",
            class: "observed",
            subtype: "storage-only",
          }
        : {
            ...common,
            source: "synthetic-proof-ledger",
            rationale: `The synthetic witness recorded ${claim}.`,
            class: "imported-account-fact",
            subtype: null,
          },
    );
    return id;
  }

  function proof(
    account: string,
    subject: string,
    alg: Evidence["scope"]["alg"],
    claim: "assert" | "verify-method",
    at: string,
  ): string[] {
    return [claim, "user-verification", "phishing-resistance"].map((fact) =>
      record(account, subject, alg, fact, at, { proof: true }),
    );
  }

  const credentials = storedRows.map(
    ([account, credential, alg, createdAt, lastUsedAt]): Credential => {
      const links = [
        record(account, credential, alg, "persist-credential", asOf, {
          stored: true,
          label: "stored-at-snapshot",
        }),
      ];
      const row: Credential = {
        rp,
        account,
        credential,
        alg,
        keyType: alg === es256 ? 2 : 3,
        curve: alg === es256 ? 1 : notApplicable,
        state: "active",
        persisted: true,
        usable: "unknown",
        createdAt,
        lastAssertion: null,
        assurance: "standard",
        environment,
        authority: { kind: "unknown" },
        storage: { lastUsedAt, algorithm: "mapped" },
        evidence: links,
      };
      if (!enriched) return row;

      const authority = record(
        account,
        credential,
        alg,
        "independent-authority",
        createdAt,
      );
      row.authority = {
        kind: "independent",
        at: createdAt,
        evidence: authority,
      };
      links.push(
        authority,
        record(account, credential, alg, "register", createdAt),
        record(account, credential, alg, "persist-credential", createdAt),
      );

      const at =
        credential === "F-target"
          ? mode === "verified-f"
            ? fProofAt
            : null
          : proofAt[credential];
      if (at === null) {
        row.state = "pendingProof";
      } else {
        row.lastAssertion = at;
        row.usable = "yes";
        links.push(
          record(account, credential, alg, "reachable-credential", at),
          ...proof(account, credential, alg, "assert", at),
        );
      }
      return row;
    },
  );

  const methods = enriched
    ? methodProofs.map(([account, method, kind, lastVerified]): Method => ({
        rp,
        account,
        method,
        kind,
        status: "approved",
        assurance: "standard",
        independent: "yes",
        available: "yes",
        lastVerified,
        algorithms: [],
        factors: [],
        evidence: [
          ...["approve-method", "independent-method", "available-method"].map(
            (claim) =>
              record(account, method, notApplicable, claim, lastVerified),
          ),
          ...proof(
            account,
            method,
            notApplicable,
            "verify-method",
            lastVerified,
          ),
        ],
      }))
    : [];

  return {
    kind: "inventory",
    schemaVersion: "1.0",
    snapshot: {
      asOf,
      scope: [rp],
      sourceClass: "synthetic",
      accountUniverse: accounts.length,
      coverage: {
        accounts: "complete",
        credentials: "complete",
        methods: enriched ? "partial" : "unknown",
        evidence: enriched ? "partial" : "unknown",
        sessions: "unknown",
      },
      mappingRevision: "supabase-demo-v1",
      aliasNamespace: "supabase-demo-seven",
    },
    accounts: accounts.map((account) => ({
      rp,
      account,
      assurance: "standard",
      coverage: {
        credentials: "complete",
        alternatives: enriched ? "complete" : "unknown",
        recovery: enriched && account !== "E" ? "complete" : "unknown",
      },
      lastActivity: account === "C" ? "2026-11-12T12:00:00.000Z" : null,
    })),
    credentials,
    methods,
    evidence,
    sessions: [],
  };
}
