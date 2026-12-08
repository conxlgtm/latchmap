const messages = {
  INVALID_JSON: "Use one strict JSON value without comments or a BOM.",
  INVALID_CSV: "Use the declared CSV columns, quoting and cell format.",
  INVALID_CSV_HEADER: "Use the exact ordered header for this table.",
  CSV_RECORD_LIMIT: "Use a CSV record within the declared byte limit.",
  INVALID_YAML:
    "Use one restricted YAML scenario without aliases, anchors, or tags.",
  DUPLICATE_KEY: "Give each object member a unique name.",
  INVALID_UNICODE: "Use valid UTF-8 and Unicode scalar values.",
  INPUT_TOO_LARGE: "Use a file within the declared byte limit.",
  MAX_DEPTH: "Reduce the nesting depth.",
  MAX_ROWS: "Use an inventory within the row limit.",
  MAX_ACCOUNTS: "Use an inventory within the account limit.",
  MAX_ACCOUNT_CHILDREN: "Use an inventory within the per-account record limit.",
  INVENTORY_MEMORY_LIMIT: "Use a smaller inventory with this reader.",
  INVENTORY_SCRATCH_LIMIT:
    "Use a smaller inventory or a supported scratch byte limit.",
  INVENTORY_TIME_LIMIT:
    "Use a smaller inventory or a supported import deadline.",
  INVALID_NUMBER: "Use a finite number within the supported range.",
  INVALID_LIMIT: "Use a supported nonnegative integer limit.",
  NON_JSON_VALUE: "Use only values from the JSON data model.",
  INVALID_DOCUMENT: "Correct the input at the indicated location.",
  INVALID_UTC: "Use a valid UTC date and time ending in Z.",
  INVALID_CHRONOLOGY: "Check the order of the recorded times.",
  INCONSISTENT_RESULT:
    "Regenerate the result. Its saved metrics or scope do not agree.",
  RESULT_DIGEST_MISMATCH:
    "Use the unchanged saved result, or regenerate it from the approved inputs.",
  DUPLICATE_SCOPE: "Give each RP scope once.",
  DUPLICATE_TABLE_FILE: "Give each table its own file.",
  MISSING_COMPLETE_TABLE: "Name a file for each complete table.",
  DUPLICATE_ARTIFACT_ALIAS: "Give each artifact a distinct alias.",
  UNBOUND_ARTIFACT_ALIAS: "Refer to an artifact declared in the same receipt.",
  UNDECLARED_RP: "Use a relying party declared in the snapshot scope.",
  UNKNOWN_ACCOUNT: "Declare the owning account in the same relying party.",
  DUPLICATE_ACCOUNT: "Give each scoped account one row.",
  DUPLICATE_CREDENTIAL:
    "Give each credential one owner and one row per relying party.",
  DUPLICATE_METHOD: "Give each method one row per scoped account.",
  DUPLICATE_EVIDENCE: "Give each evidence record a distinct local identifier.",
  DUPLICATE_SESSION: "Give each session summary one row.",
  DUPLICATE_REFERENCE: "List each evidence reference or dependency only once.",
  ACCOUNT_UNIVERSE_TOO_SMALL:
    "The declared universe cannot be smaller than the observed accounts.",
  INCOMPLETE_ACCOUNT_UNIVERSE:
    "Reconcile the missing accounts or mark account coverage partial.",
  POPULATION_TOTAL_MISMATCH:
    "Make the declared account total equal the sum of the stratum counts.",
  POPULATION_RESOURCE_LIMIT:
    "Reduce the population or its child records to fit the generation limits.",
  DUPLICATE_STRATUM: "Give each synthetic stratum a unique alias.",
  INVALID_POPULATION_IDENTITY:
    "Use decimal ordinal identities only with one stratum.",
  INVALID_COHORT_ALLOCATION:
    "Use an overlap that fits the reported counts and disjoint claims, and match its cell counts.",
  COHORT_ALLOCATION_UNVERIFIED:
    "Supply a joint population if the reported counts and this overlap cannot be verified together.",
  COHORT_MARGINALS_DIGEST_MISMATCH:
    "Use the digest of the embedded normalized cohort marginals report.",
  CONTRADICTORY_COHORT_CLAIMS:
    "Reconcile disjoint groups whose reported totals exceed the population.",
  COHORT_DISJOINTNESS_UNVERIFIED:
    "Supply joint counts or remove the disjoint claims.",
  INVALID_BACKUP_FLAGS:
    "A credential cannot be backed up if it is not backup eligible.",
  INVALID_PROOF_STATE:
    "Reconcile the recorded path state and date with the cited successful proof.",
  UNKNOWN_EVIDENCE: "Refer to evidence recorded in this snapshot.",
  EVIDENCE_SCOPE_MISMATCH: "Use evidence for the recorded subject and scope.",
  MISSING_PATH_EVIDENCE:
    "Supply dated evidence for the specific claim, or record it as unknown.",
  UNLINKED_ADVERSE_EVIDENCE:
    "Review the path locally. Cite the related adverse evidence or correct its scope or the path claim.",
  INCOMPATIBLE_KEY_PARAMETERS:
    "Use key parameters compatible with the algorithm for this path.",
  INVALID_AUTHORITY:
    "Identify a valid authority for the same account and date.",
  AUTHORITY_CYCLE: "Record the enrollment source without circular authority.",
  HISTORY_DIVERGED:
    "Restore the expected incident history before using this policy.",
  POLICY_CONFLICT:
    "Reconcile the conflicting policy rules at the indicated revision.",
  BASELINE_REQUIRED:
    "Pin the baselineDigest from a comparison of the protected baseline with itself.",
  DUPLICATE_GATE_CONDITION: "Give each condition a distinct id.",
  UNSUPPORTED_VERSION:
    "Use a supported reader or convert a copy. Keep the original.",
  UNKNOWN_KIND: "Use a recognized document kind.",
  UNAVAILABLE_KIND: "This release does not yet read this document kind.",
} as const;

export type ContractCode = keyof typeof messages;

export function isContractCode(value: string): value is ContractCode {
  return Object.hasOwn(messages, value);
}

export class ContractError extends Error {
  readonly code: ContractCode;
  readonly path: string;

  constructor(code: ContractCode, path: string) {
    super(messages[code]);
    this.name = "ContractError";
    this.code = code;
    this.path = path;
  }
}

export type InventoryLimitCode =
  | "INPUT_TOO_LARGE"
  | "CSV_RECORD_LIMIT"
  | "MAX_DEPTH"
  | "MAX_ROWS"
  | "MAX_ACCOUNTS"
  | "MAX_ACCOUNT_CHILDREN"
  | "INVENTORY_MEMORY_LIMIT"
  | "INVENTORY_SCRATCH_LIMIT"
  | "INVENTORY_TIME_LIMIT";

export class InventoryLimitError extends ContractError {
  declare readonly code: InventoryLimitCode;

  constructor(code: InventoryLimitCode, path: string) {
    super(code, path);
    this.name = "InventoryLimitError";
  }
}
