import { CliFault } from "./fault.ts";

export const usage = `Usage: latchmap --help
       latchmap --version
       latchmap validate --input PATH [--out PATH] [--format terminal|json] [--no-color] [--limits PATH] [--gate PATH]
       latchmap assess --example twelve --policy PATH [--out PATH] [--format terminal|json] [--no-color] [--limits PATH]
       latchmap assess --example twelve --policy PATH --explain-account ALIAS --rp RP --out PATH

Validate local documents offline: inventory manifests, receipts, gates, limits, registries, capabilities, policies, and saved validations.
Manifest validation checks declarations only. It does not open table files.
Policy validation does not check an external history anchor or authorize actions.
Assessment models the same snapshot before and after source refusal. It changes no accounts.
An account explanation writes private JSON to a new local file. It requires the relying party alias.
Use a new path for --out. The default format is JSON except on a terminal.
Use --no-color with terminal output. Use either command with --help to show this usage.
`;

type Format = "terminal" | "json";

export function parseArguments(argv: readonly string[], tty: boolean) {
  if (
    (argv.length === 1 && argv[0] === "--help") ||
    (argv.length === 2 &&
      (argv[0] === "validate" || argv[0] === "assess") &&
      argv[1] === "--help")
  )
    return { kind: "help" } as const;
  if (argv.length === 1 && argv[0] === "--version")
    return { kind: "version" } as const;
  if (argv[0] === "lab") throw new CliFault(2, "SOURCE_ONLY_LAB");
  const kind = argv[0];
  if (kind !== "validate" && kind !== "assess")
    throw new CliFault(2, "INVALID_ARGUMENTS");

  let input: string | undefined;
  let out: string | undefined;
  let gate: string | undefined;
  let example: "twelve" | undefined;
  let policy: string | undefined;
  let account: string | undefined;
  let rp: string | undefined;
  let limits: string | undefined;
  let format: Format | undefined;
  let noColor = false;
  const seen = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === undefined || seen.has(flag))
      throw new CliFault(2, "INVALID_ARGUMENTS");
    seen.add(flag);
    if (flag === "--no-color") {
      noColor = true;
      continue;
    }
    const value = argv[++i];
    if (!value || value.startsWith("-"))
      throw new CliFault(2, "INVALID_ARGUMENTS");
    switch (flag) {
      case "--input":
        if (kind !== "validate") throw new CliFault(2, "INVALID_ARGUMENTS");
        input = value;
        break;
      case "--example":
        if (kind !== "assess" || value !== "twelve")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        example = value;
        break;
      case "--policy":
        if (kind !== "assess") throw new CliFault(2, "INVALID_ARGUMENTS");
        policy = value;
        break;
      case "--explain-account":
      case "--rp":
        if (kind !== "assess" || !/^[A-Za-z0-9_-]{1,96}$/.test(value))
          throw new CliFault(2, "INVALID_ARGUMENTS");
        if (flag === "--rp") rp = value;
        else account = value;
        break;
      case "--out":
        out = value;
        break;
      case "--gate":
        if (kind !== "validate") throw new CliFault(2, "INVALID_ARGUMENTS");
        gate = value;
        break;
      case "--limits":
        limits = value;
        break;
      case "--format":
        if (value !== "json" && value !== "terminal")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        format = value;
        break;
      default:
        throw new CliFault(2, "INVALID_ARGUMENTS");
    }
  }
  format ??= tty && out === undefined ? "terminal" : "json";
  if (noColor && format !== "terminal")
    throw new CliFault(2, "INVALID_ARGUMENTS");
  const common = {
    out,
    limits,
    format,
    color: tty && out === undefined && !noColor,
  } as const;
  if (kind === "validate") {
    if (!input) throw new CliFault(2, "INVALID_ARGUMENTS");
    return { kind, ...common, input, gate } as const;
  }
  if (!example || !policy) throw new CliFault(2, "INVALID_ARGUMENTS");
  if (account !== undefined || rp !== undefined) {
    if (
      account === undefined ||
      rp === undefined ||
      out === undefined ||
      format !== "json"
    )
      throw new CliFault(2, "INVALID_ARGUMENTS");
    return {
      kind,
      ...common,
      example,
      policy,
      explain: { account, rp },
    } as const;
  }
  return { kind, ...common, example, policy, explain: undefined } as const;
}
