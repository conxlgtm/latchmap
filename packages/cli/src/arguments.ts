import { CliFault } from "./fault.ts";

export const usage = `Usage: latchmap --help
       latchmap --version
       latchmap validate --input PATH [--out PATH] [--format terminal|json] [--no-color] [--limits PATH] [--gate PATH]
       latchmap generate --population PATH --out PATH [--limits PATH]
       latchmap assess --example twelve|supabase --policy PATH [report options]
       latchmap assess --inventory PATH --policy PATH [--rp RP] [report options]
       Report options: [--out PATH] [--format terminal|json] [--no-color] [--limits PATH] [--reference-time UTC]
       Add --explain-account ALIAS --rp RP --out PATH for a private explanation.

Validate local JSON documents and restricted YAML scenarios offline.
Manifest validation checks declarations only. It does not open table files.
Policy validation does not check an external history anchor or authorize actions.
Generation writes a bounded synthetic line inventory to a new private file.
Assessment models the same snapshot before and after source refusal. It changes no accounts.
Inventory input accepts a bounded local JSON snapshot for one explicit relying party.
Set --reference-time to measure the snapshot's age without changing either view.
An account explanation writes private JSON to a new local file. It requires the relying party alias.
Use a new path for --out. The default format is JSON except on a terminal.
Use --no-color with terminal output. Use a command with --help to show this usage.
`;

type Format = "terminal" | "json";

export function parseArguments(argv: readonly string[], tty: boolean) {
  if (
    (argv.length === 1 && argv[0] === "--help") ||
    (argv.length === 2 &&
      (argv[0] === "validate" ||
        argv[0] === "assess" ||
        argv[0] === "generate") &&
      argv[1] === "--help")
  )
    return { kind: "help" } as const;
  if (argv.length === 1 && argv[0] === "--version")
    return { kind: "version" } as const;
  if (argv[0] === "lab") throw new CliFault(2, "SOURCE_ONLY_LAB");
  const kind = argv[0];
  if (kind !== "validate" && kind !== "assess" && kind !== "generate")
    throw new CliFault(2, "INVALID_ARGUMENTS");

  let input: string | undefined;
  let population: string | undefined;
  let inventory: string | undefined;
  let out: string | undefined;
  let gate: string | undefined;
  let example: "twelve" | "supabase" | undefined;
  let policy: string | undefined;
  let account: string | undefined;
  let rp: string | undefined;
  let referenceTime: string | undefined;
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
      case "--population":
        if (kind !== "generate") throw new CliFault(2, "INVALID_ARGUMENTS");
        population = value;
        break;
      case "--example":
        if (kind !== "assess" || (value !== "twelve" && value !== "supabase"))
          throw new CliFault(2, "INVALID_ARGUMENTS");
        example = value;
        break;
      case "--inventory":
        if (kind !== "assess") throw new CliFault(2, "INVALID_ARGUMENTS");
        inventory = value;
        break;
      case "--reference-time":
        if (kind !== "assess") throw new CliFault(2, "INVALID_ARGUMENTS");
        referenceTime = value;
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
  if (kind === "generate") {
    if (
      population === undefined ||
      out === undefined ||
      format !== undefined ||
      noColor
    )
      throw new CliFault(2, "INVALID_ARGUMENTS");
    return { kind, population, out, limits } as const;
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
  const source =
    example !== undefined && inventory === undefined
      ? { kind: "example" as const, name: example }
      : inventory !== undefined && example === undefined
        ? { kind: "inventory" as const, path: inventory, rp }
        : undefined;
  if (policy === undefined || source === undefined)
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (
    account !== undefined &&
    (rp === undefined ||
      out === undefined ||
      format !== "json" ||
      referenceTime !== undefined)
  )
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (rp !== undefined && account === undefined && inventory === undefined)
    throw new CliFault(2, "INVALID_ARGUMENTS");
  return {
    kind,
    ...common,
    source,
    policy,
    referenceTime,
    explain:
      account !== undefined && rp !== undefined ? { account, rp } : undefined,
  } as const;
}
