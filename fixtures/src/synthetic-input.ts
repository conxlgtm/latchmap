// Reserve this prefix for fixture IDs. A caller cannot supply an account identifier.
const namespace = "latchmap:synthetic";

type AccountId = `${typeof namespace}:account:${1 | 2}`;

interface SyntheticInput {
  kind: "synthetic";
  accountIds: AccountId[];
}

export function makeSyntheticInput(): SyntheticInput {
  return {
    kind: "synthetic",
    accountIds: [`${namespace}:account:1`, `${namespace}:account:2`],
  };
}
