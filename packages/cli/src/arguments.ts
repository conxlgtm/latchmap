import { aliasPattern, maxAliasLength } from "@latchmap/core/vocabulary";
import { CliFault } from "./fault.ts";
import { isCommand } from "./help.ts";
import type { SimulationExample } from "./public-result.ts";
import type { SelectedSource } from "./selected-source.ts";
import {
  doctorProfiles,
  doctorRequirements,
  type DoctorProfile,
  type DoctorRequirement,
} from "@latchmap/core/doctor-input";
import { validateSelection } from "./doctor-input.ts";

type Format = "terminal" | "json";
const minimumShareCell = 10;

export function parseArguments(argv: readonly string[], tty: boolean) {
  const kind = argv[0];
  if (argv.length === 1 && kind === "--help")
    return { kind: "help", command: undefined } as const;
  if (argv.length === 2 && argv[1] === "--help" && isCommand(kind))
    return { kind: "help", command: kind } as const;
  if (argv.length === 1 && kind === "--version")
    return { kind: "version" } as const;
  if (kind === "lab") throw new CliFault(2, "SOURCE_ONLY_LAB");
  if (!isCommand(kind)) throw new CliFault(2, "INVALID_ARGUMENTS");
  if (kind === "examples") {
    const [, flag, out] = argv;
    if (flag === undefined || (flag === "--out" && out === undefined))
      throw new CliFault(2, "EXAMPLES_OUTPUT_REQUIRED", "/out");
    if (argv.length !== 3 || flag !== "--out" || !out || out.startsWith("-"))
      throw new CliFault(2, "INVALID_ARGUMENTS");
    return { kind, out } as const;
  }

  let input: string | undefined;
  let before: string | undefined;
  let after: string | undefined;
  let population: string | undefined;
  let inventory: string | undefined;
  let providerTotals: string | undefined;
  let out: string | undefined;
  let gate: string | undefined;
  let example: "twelve" | "supabase" | undefined;
  let simulationExample: SimulationExample | undefined;
  let scenario: string | undefined;
  let historyAnchor: string | undefined;
  let policy: string | undefined;
  let environment: string | undefined;
  let capabilities: string | undefined;
  let rules: string | undefined;
  const selectedSources = new Map<string, SelectedSource>();
  let profile: DoctorProfile | undefined;
  let settings: string | undefined;
  let doctorExample: "before" | "after" | undefined;
  const requirements = new Set<DoctorRequirement>();
  const variants = new Set<string>();
  const testEvidence = new Set<string>();
  let account: string | undefined;
  let rp: string | undefined;
  let referenceTime: string | undefined;
  let limits: string | undefined;
  let format: Format | "html" | undefined;
  let share = false;
  let summary = false;
  let minCell: number | undefined;
  let noColor = false;
  let bundle = false;
  let detail = false;
  const seen = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const option = argv[i];
    if (option === undefined) throw new CliFault(2, "INVALID_ARGUMENTS");
    const separator = option.indexOf("=");
    const flag = separator === -1 ? option : option.slice(0, separator);
    if (
      (seen.has(flag) &&
        flag !== "--source" &&
        flag !== "--require" &&
        flag !== "--variant" &&
        flag !== "--test-evidence") ||
      (separator !== -1 && flag !== "--rp" && flag !== "--explain-account")
    )
      throw new CliFault(2, "INVALID_ARGUMENTS");
    seen.add(flag);
    if (flag === "--no-color") {
      noColor = true;
      continue;
    }
    if (flag === "--bundle") {
      if (kind !== "assess" && kind !== "audit" && kind !== "simulate")
        throw new CliFault(2, "INVALID_ARGUMENTS");
      bundle = true;
      continue;
    }
    if (flag === "--detail") {
      if (kind !== "report" && kind !== "doctor")
        throw new CliFault(2, "INVALID_ARGUMENTS");
      detail = true;
      continue;
    }
    if (flag === "--share") {
      if (kind !== "report")
        throw new CliFault(2, "INVALID_ARGUMENTS", "/share");
      share = true;
      continue;
    }
    if (flag === "--summary") {
      if (kind !== "report")
        throw new CliFault(2, "INVALID_ARGUMENTS", "/summary");
      summary = true;
      continue;
    }
    const value = separator === -1 ? argv[++i] : option.slice(separator + 1);
    if (!value || (separator === -1 && value.startsWith("-")))
      throw new CliFault(2, "INVALID_ARGUMENTS");
    switch (flag) {
      case "--input":
        if (
          kind !== "validate" &&
          kind !== "normalize" &&
          kind !== "report" &&
          kind !== "check"
        )
          throw new CliFault(2, "INVALID_ARGUMENTS");
        input = value;
        break;
      case "--before":
      case "--after":
        if (kind !== "compare") throw new CliFault(2, "INVALID_ARGUMENTS");
        if (flag === "--before") before = value;
        else after = value;
        break;
      case "--population":
        if (kind !== "generate") throw new CliFault(2, "INVALID_ARGUMENTS");
        population = value;
        break;
      case "--settings":
        if (kind !== "doctor") throw new CliFault(2, "INVALID_ARGUMENTS");
        settings = value;
        break;
      case "--profile":
        if (kind !== "doctor") throw new CliFault(2, "INVALID_ARGUMENTS");
        profile = doctorProfiles.find((p) => p === value);
        if (!profile) throw new CliFault(2, "DOCTOR_PROFILE", "/profile");
        break;
      case "--require": {
        if (kind !== "doctor") throw new CliFault(2, "INVALID_ARGUMENTS");
        const id = doctorRequirements.find((i) => i === value);
        if (!id || requirements.has(id))
          throw new CliFault(2, "DOCTOR_REQUIREMENT", "/require");
        requirements.add(id);
        break;
      }
      case "--example":
        if (kind === "doctor" && (value === "before" || value === "after")) {
          doctorExample = value;
          break;
        }
        if (
          kind === "simulate" &&
          (value === "deadline" || value === "emergency")
        )
          simulationExample = value;
        else if (
          kind === "assess" &&
          (value === "twelve" || value === "supabase")
        )
          example = value;
        else throw new CliFault(2, "INVALID_ARGUMENTS");
        break;
      case "--scenario":
        if (kind !== "simulate") throw new CliFault(2, "INVALID_ARGUMENTS");
        scenario = value;
        break;
      case "--history-anchor":
        if (kind !== "simulate" && kind !== "audit" && kind !== "assess")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        historyAnchor = value;
        break;
      case "--inventory":
        if (kind !== "assess" && kind !== "simulate" && kind !== "audit")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        inventory = value;
        break;
      case "--provider-totals":
        if (kind !== "assess") throw new CliFault(2, "INVALID_ARGUMENTS");
        providerTotals = value;
        break;
      case "--reference-time":
        if (kind !== "assess" && kind !== "audit")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        referenceTime = value;
        break;
      case "--policy":
        if (kind !== "assess" && kind !== "audit")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        policy = value;
        break;
      case "--environment":
      case "--capabilities":
      case "--rules":
        if (kind !== "audit" && kind !== "assess")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        if (flag === "--environment") environment = value;
        else if (flag === "--capabilities") capabilities = value;
        else rules = value;
        break;
      case "--source": {
        if (kind !== "audit" && kind !== "assess" && kind !== "doctor")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        const binding = value.indexOf("=");
        const id = value.slice(0, binding);
        if (
          binding < 1 ||
          binding === value.length - 1 ||
          id.length > maxAliasLength ||
          !aliasPattern.test(id) ||
          selectedSources.has(id) ||
          selectedSources.size >= 64
        )
          throw new CliFault(
            2,
            kind === "doctor" ? "DOCTOR_SOURCE" : "INVALID_AUDIT_SOURCE",
            "/source",
          );
        selectedSources.set(id, { id, path: value.slice(binding + 1) });
        break;
      }
      case "--variant":
      case "--test-evidence": {
        if (kind !== "assess") throw new CliFault(2, "INVALID_ARGUMENTS");
        const variant = flag === "--variant";
        const paths = variant ? variants : testEvidence;
        if (paths.has(value) || paths.size >= (variant ? 4 : 8))
          throw new CliFault(
            2,
            "INVALID_ASSESSMENT_ATTACHMENTS",
            variant ? "/variant" : "/test-evidence",
          );
        paths.add(value);
        break;
      }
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
        if (kind !== "validate" && kind !== "check")
          throw new CliFault(2, "INVALID_ARGUMENTS");
        gate = value;
        break;
      case "--limits":
        limits = value;
        break;
      case "--min-cell": {
        const cell = Number(value);
        if (
          kind !== "report" ||
          !/^[1-9]\d*$/u.test(value) ||
          !Number.isSafeInteger(cell) ||
          cell < minimumShareCell
        )
          throw new CliFault(2, "INVALID_ARGUMENTS", "/min-cell");
        minCell = cell;
        break;
      }
      case "--format":
        if (
          value !== "json" &&
          value !== "terminal" &&
          !(kind === "report" && value === "html")
        )
          throw new CliFault(2, "INVALID_ARGUMENTS");
        format = value;
        break;
      default:
        throw new CliFault(2, "INVALID_ARGUMENTS");
    }
  }
  if (kind === "normalize") {
    if (input === undefined)
      throw new CliFault(2, "NORMALIZE_INPUT_REQUIRED", "/input");
    if (out === undefined)
      throw new CliFault(2, "NORMALIZE_OUTPUT_REQUIRED", "/out");
    if (format !== undefined || noColor)
      throw new CliFault(2, "INVALID_ARGUMENTS");
    return { kind, input, out, limits } as const;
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
  if (bundle && (format === "terminal" || noColor))
    throw new CliFault(2, "BUNDLE_JSON_REQUIRED", "/format");
  if (kind === "simulate" && simulationExample !== undefined) {
    if (
      scenario !== undefined ||
      inventory !== undefined ||
      historyAnchor !== undefined
    )
      throw new CliFault(2, "INVALID_ARGUMENTS");
    if (format === "terminal" || noColor)
      throw new CliFault(2, "SIMULATION_JSON_REQUIRED");
    return {
      kind,
      source: { kind: "example", name: simulationExample },
      format: "json",
      color: false,
      out,
      limits,
      bundle,
    } as const;
  }
  format ??= !bundle && tty && out === undefined ? "terminal" : "json";
  if (noColor && format !== "terminal")
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (minCell !== undefined && !share)
    throw new CliFault(2, "INVALID_ARGUMENTS", "/min-cell");
  if (share && format !== "html")
    throw new CliFault(2, "INVALID_ARGUMENTS", "/share");
  if (summary && (format !== "html" || share || detail))
    throw new CliFault(2, "REPORT_SUMMARY_FORMAT", "/summary");
  if (format === "html") {
    if (input === undefined)
      throw new CliFault(2, "REPORT_INPUT_REQUIRED", "/input");
    if (detail) throw new CliFault(2, "INVALID_ARGUMENTS", "/detail");
    return {
      kind: "report",
      input,
      format,
      out,
      limits,
      summary,
      shareThreshold: share ? (minCell ?? minimumShareCell) : undefined,
    } as const;
  }
  const common = {
    out,
    limits,
    bundle,
    format,
    color: tty && out === undefined && !noColor,
  } as const;
  if (kind === "doctor") {
    if (detail && format !== "terminal")
      throw new CliFault(2, "DOCTOR_DETAIL", "/detail");
    const selected = selectedSources.size > 0;
    const operator = profile === "supabase" || profile === "keycloak";
    if (doctorExample && (selected || profile || settings || requirements.size))
      throw new CliFault(2, "DOCTOR_EXAMPLE", "/example");
    if (operator !== (settings !== undefined))
      throw new CliFault(2, "DOCTOR_SETTINGS_REQUIRED", "/settings");
    if (!selected && requirements.size)
      throw new CliFault(2, "DOCTOR_GATE_SOURCE", "/require");
    if (!selected && !operator && profile)
      throw new CliFault(2, "DOCTOR_SOURCE", "/source");
    const sources = validateSelection(
      [...selectedSources.values()],
      settings,
      limits,
    );
    return {
      kind,
      ...common,
      detail,
      profile: profile ?? "generic",
      settings,
      sources,
      example: selected || settings ? null : (doctorExample ?? "before"),
      required: [...requirements].sort(),
    } as const;
  }
  if (kind === "simulate") {
    if (scenario === undefined)
      throw new CliFault(2, "SIMULATION_SOURCE_REQUIRED", "/scenario");
    return {
      kind,
      ...common,
      source: { kind: "scenario", path: scenario, inventory, historyAnchor },
    } as const;
  }
  if (kind === "validate") {
    if (!input) throw new CliFault(2, "INVALID_ARGUMENTS");
    return { kind, ...common, input, gate } as const;
  }
  if (kind === "compare") {
    if (before === undefined)
      throw new CliFault(2, "COMPARISON_INPUT_REQUIRED", "/before");
    if (after === undefined)
      throw new CliFault(2, "COMPARISON_INPUT_REQUIRED", "/after");
    return { kind, ...common, before, after } as const;
  }
  if (kind === "check") {
    if (input === undefined)
      throw new CliFault(2, "CHECK_INPUT_REQUIRED", "/input");
    if (gate === undefined)
      throw new CliFault(2, "CHECK_GATE_REQUIRED", "/gate");
    return { kind, ...common, input, gate } as const;
  }
  if (kind === "report") {
    if (input === undefined)
      throw new CliFault(2, "REPORT_INPUT_REQUIRED", "/input");
    if (detail && format !== "terminal")
      throw new CliFault(2, "INVALID_ARGUMENTS", "/detail");
    return { kind, ...common, input, detail } as const;
  }
  if (kind === "audit") {
    if (environment === undefined)
      throw new CliFault(2, "AUDIT_ENVIRONMENT_REQUIRED", "/environment");
    return {
      kind,
      ...common,
      environment,
      inventory,
      policy,
      historyAnchor,
      capabilities,
      rules,
      referenceTime,
      sources: [...selectedSources.values()],
    } as const;
  }
  const sources = [example, inventory, providerTotals];
  const source =
    example !== undefined
      ? { kind: "example" as const, name: example }
      : inventory !== undefined
        ? { kind: "inventory" as const, path: inventory, rp }
        : providerTotals !== undefined
          ? { kind: "provider-totals" as const, path: providerTotals }
          : undefined;
  if (source === undefined) throw new CliFault(2, "ASSESSMENT_INPUT_REQUIRED");
  if (sources.filter((value) => value !== undefined).length !== 1)
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (policy === undefined) throw new CliFault(2, "ASSESSMENT_POLICY_REQUIRED");
  if (
    account !== undefined &&
    (source.kind === "provider-totals" ||
      rp === undefined ||
      out === undefined ||
      bundle ||
      format !== "json" ||
      referenceTime !== undefined)
  )
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (rp !== undefined && account === undefined && inventory === undefined)
    throw new CliFault(2, "INVALID_ARGUMENTS");
  if (
    environment === undefined &&
    (capabilities !== undefined ||
      rules !== undefined ||
      selectedSources.size > 0 ||
      testEvidence.size > 0)
  )
    throw new CliFault(2, "ASSESSMENT_ENVIRONMENT_REQUIRED", "/environment");
  const integrated = environment !== undefined || variants.size > 0;
  if (
    (integrated && (source.kind !== "inventory" || account !== undefined)) ||
    (historyAnchor !== undefined && source.kind === "provider-totals")
  )
    throw new CliFault(2, "INVALID_ASSESSMENT_ATTACHMENTS");
  return {
    kind,
    ...common,
    source,
    policy,
    referenceTime,
    historyAnchor,
    integration: integrated
      ? {
          environment,
          capabilities,
          rules,
          referenceTime,
          sources: [...selectedSources.values()],
          variants: [...variants],
          testEvidence: [...testEvidence],
        }
      : undefined,
    explain:
      account !== undefined && rp !== undefined ? { account, rp } : undefined,
  } as const;
}
