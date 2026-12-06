import { CliFault } from "./fault.ts";

export const usage = `Usage: latchmap --help
       latchmap --version
       latchmap validate --input PATH [--out PATH] [--format terminal|json] [--no-color] [--limits PATH] [--gate PATH]

Validate local documents offline: inventory manifests, receipts, gates, limits, registries, capabilities, policies, and saved validations.
Manifest validation checks declarations only. It does not open table files.
Policy validation does not check an external history anchor or authorize actions.
Use a new path for --out. The default format is JSON except on a terminal.
Use --no-color with terminal output. Use validate --help to show this usage.
`;

type Format = "terminal" | "json";

export function parseArguments(argv: readonly string[], tty: boolean) {
  if (
    (argv.length === 1 && argv[0] === "--help") ||
    (argv.length === 2 && argv[0] === "validate" && argv[1] === "--help")
  )
    return { kind: "help" } as const;
  if (argv.length === 1 && argv[0] === "--version")
    return { kind: "version" } as const;
  if (argv[0] === "lab") throw new CliFault(2, "SOURCE_ONLY_LAB");
  if (argv[0] !== "validate") throw new CliFault(2, "INVALID_ARGUMENTS");

  let input: string | undefined;
  let out: string | undefined;
  let gate: string | undefined;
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
        input = value;
        break;
      case "--out":
        out = value;
        break;
      case "--gate":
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
  if (!input || (noColor && format !== "terminal"))
    throw new CliFault(2, "INVALID_ARGUMENTS");
  return {
    kind: "validate",
    input,
    out,
    limits,
    gate,
    format,
    color: tty && out === undefined && !noColor,
  } as const;
}
