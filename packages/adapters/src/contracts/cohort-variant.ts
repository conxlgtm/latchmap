import {
  assumedCohortCounts,
  cohortCells,
  type AssumedCohortAllocation,
  type CohortCell,
  type PopulationDefinition,
  type PopulationStratum,
} from "@latchmap/core/population";
import { payloadDigest } from "./canonical.ts";
import {
  validateCohortMarginals,
  type CohortMarginalsDocument,
} from "./cohort-marginals.ts";
import { ContractError } from "./error.ts";
import { validatePopulationDefinition } from "./population.ts";

/** Build a synthetic what-if from an explicit overlap, not a measured joint distribution. */
export function assumedCohortPopulation(
  reported: CohortMarginalsDocument,
  options: {
    readonly aliasNamespace: string;
    readonly left: string;
    readonly right: string;
    readonly overlap: number;
    readonly profiles: Readonly<
      Record<CohortCell, Omit<PopulationStratum, "id" | "count">>
    >;
  },
): PopulationDefinition {
  const document = validateCohortMarginals(reported);
  const { left, right, overlap } = options;
  const pair = document.pairs.find(
    (row) => row.left === left && row.right === right,
  );
  const first = document.marginals.find((row) => row.id === left);
  const second = document.marginals.find((row) => row.id === right);
  if (!pair || !first || !second)
    throw new ContractError("INVALID_COHORT_ALLOCATION", "/allocation");
  const allocation: AssumedCohortAllocation = {
    kind: "assumed-pair-overlap",
    marginalsDigest: payloadDigest("cohort-marginals", document),
    reportedSource: document.sourceClass,
    left: first,
    right: second,
    relation: pair.relation,
    overlap,
  };
  let counts: ReturnType<typeof assumedCohortCounts>;
  try {
    counts = assumedCohortCounts(document.population, allocation);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new ContractError("INVALID_COHORT_ALLOCATION", "/allocation/overlap");
  }
  return validatePopulationDefinition({
    kind: "population",
    schemaVersion: "1.0",
    sourceClass: "synthetic",
    aliasNamespace: options.aliasNamespace,
    rp: document.rp,
    asOf: document.asOf,
    accountTotal: document.population,
    allocation,
    strata: cohortCells.flatMap((id) =>
      counts[id] === 0
        ? []
        : [{ ...options.profiles[id], id, count: counts[id] }],
    ),
  });
}
