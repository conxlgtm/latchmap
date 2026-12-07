import { createHash } from "node:crypto";
import { retirementInput } from "../examples/retirement-controls.ts";
import {
  decodeDocument,
  payloadDigest,
  policyDigests,
  type ScenarioDocument,
  validatePopulationDefinition,
} from "../packages/adapters/src/contracts/index.ts";
import type { InventoryHeader } from "../packages/adapters/src/contracts/inventory-rows.ts";
import type { PopulationMethod } from "../packages/core/src/population.ts";
import { compilePolicy } from "../packages/policy/src/compile.ts";
import { winsDecision } from "../packages/simulator/src/draw.ts";
import {
  generatePopulation,
  populationSnapshot,
  type PopulationBundle,
  type PopulationRecord,
} from "../packages/simulator/src/generate.ts";
import type { SimulationInput } from "../packages/simulator/src/simulate.ts";

const seed = "pml-mixed-1";
const device = "device1";
const unknownDevice = "device-unknown";
const day10 = "2027-01-10T12:00:00.000Z";
const day40 = "2027-02-09T12:00:00.000Z";
const day41 = "2027-02-10T12:00:00.000Z";
const cutoff = "2027-03-02T00:00:00.000Z";
const endExclusive = "2027-04-01T00:00:00.000Z";
const dayMs = 86_400_000;

const compatibility = ["supported", "unsupported", "unknown"] as const;
type Compatibility = (typeof compatibility)[number];

function cohort(status: Compatibility, dormant: boolean) {
  return dormant ? `${status}-dormant` : status;
}

function normalized(value: unknown) {
  return decodeDocument(Buffer.from(JSON.stringify(value)));
}

function* decimalOrdinals(count: number) {
  yield 0;
  for (let ordinal = 1; ordinal < count;) {
    yield ordinal;
    if (ordinal * 10 < count) ordinal *= 10;
    else {
      while (ordinal > 0 && (ordinal % 10 === 9 || ordinal + 1 >= count))
        ordinal = Math.floor(ordinal / 10);
      if (ordinal === 0) return;
      ordinal++;
    }
  }
}

function configure(
  base: SimulationInput,
  population: SimulationInput["population"],
): SimulationInput {
  const [capability] = base.capabilities[0]?.entries ?? [];
  const source = capability?.peer;
  const { profile } = base.scenario.defaultProfile;
  if (!capability || !source || profile.enrollment.mode !== "enabled")
    throw new Error("Expected the retirement control capability and profile.");

  const capabilities = normalized({
    kind: "capabilities",
    schemaVersion: "1.0",
    revision: seed,
    entries: [
      capability,
      {
        ...capability,
        ...source,
        id: "source-only-capability",
        operation: "assert",
        scope: { ...source.scope, authenticator: unknownDevice },
        peer: null,
        rationale:
          "The model assumes source assertion support only. Target support is unknown.",
      },
    ],
  });
  const policy = normalized({
    ...base.policy.document,
    revisions: base.policy.document.revisions.map((revision, index) =>
      index === 0 ? revision : { ...revision, effective: cutoff },
    ),
    profiles: base.policy.document.profiles.map((profile) => ({
      ...profile,
      requirements: {
        ...profile.requirements,
        recover: { ...profile.requirements.recover, maxAgeMs: 90 * dayMs },
      },
    })),
  });
  if (capabilities.kind !== "capabilities" || policy.kind !== "policy")
    throw new Error("Expected the mixed control capability and policy.");

  const capabilityDigest = payloadDigest("capabilities", capabilities);
  const populationDigest = payloadDigest("population", population);
  const defaultProfile = {
    ...profile,
    activity: {
      kind: "schedule",
      opportunities: [day10, day40],
      returnBps: 10_000,
    },
    enrollment: {
      ...profile.enrollment,
      compatibleBps: 10_000,
      commitBps: 9_900,
      proveBps: 9_800,
      proofDelaySeconds: dayMs / 1000,
    },
    // Count confirmed recovery need without scheduling contacts or completions.
    recovery: {
      mode: "enabled",
      eligibleBps: 10_000,
      contactBps: 0,
      completeBps: 0,
      contactDelaySeconds: 1,
      completionDelaySeconds: 1,
    },
    independentDirectBps: 0,
  } satisfies ScenarioDocument["defaultProfile"]["profile"];
  const strata = compatibility.flatMap((status) =>
    [false, true].flatMap((dormant) => {
      if (status === "supported" && !dormant) return [];
      const id = cohort(status, dormant);
      return [
        {
          id,
          priority: 0,
          selector: { cohort: id },
          profile: {
            ...defaultProfile,
            activity: dormant
              ? { kind: "never" as const }
              : defaultProfile.activity,
            enrollment: {
              ...defaultProfile.enrollment,
              compatibleBps: status === "unsupported" ? 0 : 10_000,
            },
          },
        },
      ];
    }),
  );
  const scenario = normalized({
    ...base.scenario,
    id: seed,
    seed,
    population: { file: "mixed-population.json", digest: populationDigest },
    policy: {
      file: "mixed-policy.json",
      digest: policyDigests.policy(policy),
    },
    capabilities: {
      kind: "capabilities",
      file: "mixed-capabilities.json",
      digest: capabilityDigest,
    },
    endExclusive,
    observe: [day10, day40, day41, cutoff],
    strategy: {
      kind: "deadline-driven",
      campaign: seed,
      cutoff,
      lateEnrollment: "disabled",
    },
    // Day 10 cannot leave pending proof. Day 41 proof has no later opportunity.
    // Only one enrollment attempt per opportunity is reachable in this fixture.
    retry: { enrollment: { mode: "disabled" }, recovery: { mode: "disabled" } },
    defaultProfile: { id: "supported", profile: defaultProfile },
    strata,
    rollout: base.scenario.rollout.map((step) => ({
      ...step,
      stratum: "supported",
    })),
    outages: [
      {
        id: "day-10-commit-outage",
        kind: "sharedInterval",
        affected: "commit",
        strata: ["supported", ...strata.map(({ id }) => id)],
        start: day10,
        endExclusive: "2027-01-10T13:00:00.000Z",
      },
    ],
    limits: {
      ...base.scenario.limits,
      maxAccounts: 1_000_000,
      maxExecutedEvents: 150_000_000,
      maxWallSeconds: 1_200,
    },
  });
  if (scenario.kind !== "scenario")
    throw new Error("Expected a mixed scenario.");
  return {
    scenario,
    scenarioDigest: payloadDigest("scenario", scenario),
    population,
    populationDigest,
    policy: compilePolicy(policy, policyDigests),
    capabilities: [
      {
        kind: "capabilities",
        digest: capabilityDigest,
        entries: capabilities.entries,
      },
    ],
  };
}

type TableCounts = Record<PopulationRecord["table"], number>;
interface MixedScaleFixture {
  input: SimulationInput;
  snapshot: InventoryHeader["snapshot"];
  counts: TableCounts;
  records: Iterable<PopulationRecord>;
  bundles: () => IterableIterator<PopulationBundle>;
}

/** Replay the same synthetic rows in canonical table order or by account. */
export function mixedScaleFixture(accounts: number): MixedScaleFixture {
  if (!Number.isSafeInteger(accounts) || accounts < 1 || accounts > 1_000_000)
    throw new RangeError("Expected 1 to 1000000 mixed fixture accounts.");
  const base = retirementInput("es256-retirement.yaml");
  const [baseline] = base.population.strata;
  const [source] = baseline?.credentials ?? [];
  if (!baseline || !source)
    throw new Error("Expected the retirement control source.");

  const population = validatePopulationDefinition({
    ...base.population,
    aliasNamespace: seed,
    accountTotal: accounts,
    strata: [{ ...baseline, count: accounts }],
  });
  const input = configure(base, population);
  const method: PopulationMethod = {
    id: "direct",
    kind: "direct",
    status: "approved",
    assurance: baseline.assurance,
    independent: "yes",
    available: "yes",
    lastVerified: population.asOf,
    userVerified: true,
    phishingResistant: true,
    expiresAt: null,
    dependencyGroup: null,
    algorithms: [],
    factors: [],
  };
  const templates = validatePopulationDefinition({
    ...population,
    accountTotal: 1,
    strata: [
      {
        ...baseline,
        count: 1,
        credentials: [
          source,
          { ...source, id: "source-second" },
          {
            ...source,
            id: "target",
            alg: -257,
            keyType: 3,
            curve: { state: "not-applicable" },
          },
        ],
        methods: [method, { ...method, id: "recovery", kind: "recovery" }],
      },
    ],
  });
  const first = generatePopulation(
    templates,
    payloadDigest("population", templates),
  ).next();
  if (first.done) throw new Error("Expected the mixed fixture templates.");
  const template = first.value;
  const paths = [
    ...template.credentials.map((row, index) => ({
      table: "credentials" as const,
      row,
      divisor: [1, 5, 10][index],
    })),
    ...template.methods.map((row, index) => ({
      table: "methods" as const,
      row,
      divisor: [7, 11][index],
    })),
  ].map((path) => {
    if (path.divisor === undefined)
      throw new Error("Unexpected mixed fixture path.");
    const evidence = template.evidence.filter(({ id }) =>
      path.row.evidence.includes(id),
    );
    return { ...path, divisor: path.divisor, evidence };
  });
  const snapshot = populationSnapshot(population);
  if (accounts > 13) snapshot.coverage.methods = "partial";
  const counts: TableCounts = {
    accounts,
    credentials: 0,
    methods: 0,
    evidence: 0,
    sessions: 0,
  };
  for (const { table, divisor, evidence } of paths) {
    const owners = Math.ceil(accounts / divisor);
    counts[table] += owners;
    counts.evidence += owners * evidence.length;
  }

  function accountRow(
    ordinal: number,
    account: string,
  ): PopulationBundle["account"] {
    const status =
      ordinal % 17 === 0
        ? "unknown"
        : winsDecision(
              { seed, replicate: 0, rp: population.rp, account },
              { kind: "compatible", device },
              7_500,
            )
          ? "supported"
          : "unsupported";
    const dormant = ordinal % 4 === 0;
    return {
      ...template.account,
      account,
      activity: dormant ? "dormant" : "active",
      lastActivity: dormant ? "2026-11-01T00:00:00.000Z" : population.asOf,
      cohort: cohort(status, dormant),
      deviceProfile: status === "unknown" ? unknownDevice : device,
      coverage: {
        ...template.account.coverage,
        recovery:
          ordinal % 13 === 0 && ordinal % 11 !== 0 ? "unknown" : "complete",
      },
    };
  }

  function pathRow(account: string, path: (typeof paths)[number]) {
    const { table, row } = path;
    const evidence = row.evidence.map((id) => `e-${account}${id.slice(3)}`);
    return table === "credentials"
      ? ({
          table,
          row: {
            ...row,
            account,
            credential: account + row.credential.slice(1),
            evidence,
          },
        } as const)
      : ({
          table,
          row: {
            ...row,
            account,
            method: account + row.method.slice(1),
            evidence,
          },
        } as const);
  }

  function witnessRow(
    account: string,
    row: PopulationBundle["evidence"][number],
  ) {
    return {
      ...row,
      account,
      id: `e-${account}${row.id.slice(3)}`,
      subject: account + row.subject.slice(1),
    };
  }

  function* bundles(): IterableIterator<PopulationBundle> {
    for (const ordinal of decimalOrdinals(accounts)) {
      const account = String(ordinal);
      const bundle: PopulationBundle = {
        account: accountRow(ordinal, account),
        credentials: [],
        methods: [],
        evidence: [],
        sessions: [],
      };
      for (const path of paths) {
        if (ordinal % path.divisor !== 0) continue;
        const record = pathRow(account, path);
        if (record.table === "credentials") bundle.credentials.push(record.row);
        else bundle.methods.push(record.row);
        for (const row of path.evidence)
          bundle.evidence.push(witnessRow(account, row));
      }
      yield bundle;
    }
  }

  function* records(): IterableIterator<PopulationRecord> {
    for (const ordinal of decimalOrdinals(accounts))
      yield { table: "accounts", row: accountRow(ordinal, String(ordinal)) };
    for (const table of ["credentials", "methods", "evidence"] as const) {
      for (const ordinal of decimalOrdinals(accounts)) {
        const account = String(ordinal);
        for (const path of paths) {
          if (ordinal % path.divisor !== 0) continue;
          if (table === path.table) yield pathRow(account, path);
          else if (table === "evidence")
            for (const row of path.evidence)
              yield { table, row: witnessRow(account, row) };
        }
      }
    }
  }

  return {
    input,
    snapshot,
    counts,
    records: { [Symbol.iterator]: records },
    bundles,
  };
}

// The prefix oracle does not call the fixture generator or the event scheduler.
// Each opportunity has attempt index 0. Commit outage skips the day-10 commit draw.
function prefixDraw(
  account: number,
  event: "compatible" | "create" | "commit" | "prove",
  opportunity: number,
  basisPoints: number,
) {
  const fields = [
    "pml-draw-v1",
    "pml-mixed-1",
    0,
    "demo",
    String(account),
    "device1",
    event,
    opportunity,
    0,
  ];
  const draw = createHash("sha256")
    .update(JSON.stringify(fields), "ascii")
    .digest()
    .readBigUInt64BE();
  return draw * 10_000n < BigInt(basisPoints) * (1n << 64n);
}

export function mixedScalePrefix() {
  const accounts = 1_024;
  const existing = {
    targets: 0,
    sources: 0,
    directMethods: 0,
    recoveryMethods: 0,
    unknownRecovery: 0,
    dormant: 0,
  };
  const devices = { supported: 0, unsupported: 0, unknown: 0 };
  const day10 = { returns: 0, offers: 0, created: 0 };
  const day40 = { returns: 0, offers: 0, created: 0, committed: 0 };
  let proved = 0;
  const cutoff = { T: 0, O: 0, R: 0, N: 0, U: 0 };
  for (let i = 0; i < accounts; i++) {
    const dormant = i % 4 === 0;
    const alreadyTarget = i % 10 === 0;
    const direct = i % 7 === 0;
    const recovery = i % 11 === 0;
    const unknownRecovery = !recovery && i % 13 === 0;
    const status =
      i % 17 === 0
        ? "unknown"
        : prefixDraw(i, "compatible", 0, 7_500)
          ? "supported"
          : "unsupported";
    devices[status]++;
    existing.sources += i % 5 === 0 ? 2 : 1;
    existing.targets += Number(alreadyTarget);
    existing.directMethods += Number(direct);
    existing.recoveryMethods += Number(recovery);
    existing.unknownRecovery += Number(unknownRecovery);
    existing.dormant += Number(dormant);
    let newTarget = false;
    if (!dormant) {
      day10.returns++;
      day40.returns++;
      if (!alreadyTarget && status === "supported") {
        day10.offers++;
        day40.offers++;
        day10.created += Number(prefixDraw(i, "create", 0, 9_500));
        if (prefixDraw(i, "create", 1, 9_500)) {
          day40.created++;
          if (prefixDraw(i, "commit", 1, 9_900)) {
            day40.committed++;
            newTarget = prefixDraw(i, "prove", 1, 9_800);
            proved += Number(newTarget);
          }
        }
      }
    }
    const bucket =
      alreadyTarget || newTarget
        ? "T"
        : direct
          ? "O"
          : recovery
            ? "R"
            : unknownRecovery
              ? "U"
              : "N";
    cutoff[bucket]++;
  }
  return {
    accounts,
    existing,
    devices,
    day10,
    day40,
    proved,
    cutoff,
    recoveryNeed: cutoff.R + cutoff.N + cutoff.U,
  };
}
