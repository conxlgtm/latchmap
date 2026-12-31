import { reviewedVersions } from "@latchmap/core/doctor-settings";
import type {
  DoctorCheck,
  DoctorProviderCheck,
  DoctorResult,
} from "@latchmap/auditor/public-result";

type Row = DoctorCheck | DoctorProviderCheck;
const states = {
  present: "Found",
  "not-checked": "Not checked",
  "not-seen": "Not seen",
  unknown: "Unknown",
  conflict: "Conflict",
};
const profiles = {
  "better-auth": "Better Auth",
  generic: "",
  supabase: "Supabase Auth",
  keycloak: "Keycloak",
};

function focusOf(report: DoctorResult) {
  const { checks, providerChecks, gate } = report;
  return (
    checks.find((c) => c.id === gate.unmet[0]) ??
    [...checks, ...providerChecks].find((c) => c.state === "conflict") ??
    checks.find((c) => c.state === "unknown") ??
    checks.find(
      (c) =>
        c.id === "event-link" &&
        (c.state === "not-seen" || c.reason === "no-event-table"),
    ) ??
    providerChecks.find((c) => c.state === "not-seen") ??
    providerChecks.find((c) => c.state === "unknown") ??
    checks.find((c) => c.state === "not-seen" && c.id !== "weak-markers") ??
    checks.find((c) =>
      [
        "client-only",
        "registration-only",
        "import-only",
        "unsupported-table",
      ].includes(c.reason),
    ) ??
    providerChecks[0] ??
    checks.find((c) => c.id === "event-link" && c.state === "present") ??
    checks.find((c) => c.id === "credential-use" && c.state === "present") ??
    checks.find((c) => c.state === "present") ??
    checks.find(
      (c) =>
        c.reason === "no-supported-table" || c.reason === "unsupported-server",
    ) ??
    checks[0]
  );
}

function headline(focus: Row, report: DoctorResult) {
  if (report.gate.status === "failed")
    return "Requirement unmet   " + focus.id + "  /  " + states[focus.state];
  if (focus.state === "conflict" || focus.state === "unknown")
    return states[focus.state] + "   " + focus.title;
  if (focus.basis === "declaration")
    return (
      "Declared settings   /   " + focus.title + " · " + states[focus.state]
    );
  if (focus.id === "event-link" && focus.reason === "missing-credential")
    return "No credential reference was seen in the selected login table.";
  if (focus.id === "event-link" && focus.state === "present")
    return "The login table has a field for a credential reference.";
  if (focus.id === "credential-use" && focus.state === "present")
    return "The handler reads a credential ID. Check where it goes next.";
  if (focus.reason === "no-event-table")
    return "The selected SQL shows a credential table. No login table was recognized.";
  if (focus.reason === "no-supported-table")
    return "No supported table was recognized in the selected SQL.";
  if (focus.reason === "client-only")
    return "Only client code was recognized. Server verification is still open.";
  if (
    focus.reason === "registration-only" ||
    focus.reason === "registration-hook-only"
  )
    return "Registration cannot show which passkey was used later.";
  if (focus.reason === "no-sql-source")
    return "No SQL was selected. The login record is still unchecked.";
  if (focus.reason === "no-server-source")
    return "No server code was selected. The verification path is still unchecked.";
  if (focus.state === "not-checked")
    return (
      "No supported " +
      (focus.reason === "unsupported-table" ? "table" : "server handler") +
      " in this selection."
    );
  return states[focus.state] + "   " + focus.title;
}

const examples = {
  before: {
    answer: "Either P or Q could have signed in.",
    why: "The login event identifies the account but has no credential reference.",
    next: "Run the same command with --example after. Look for “Credential reference on the login event” changing to Found.",
  },
  after: {
    answer: "The schema has a place for the answer.",
    why: "The handler reads the credential ID and user verification result, then discards both.",
    next: "Sign in with each passkey on a test account. Check which internal credential reference was saved after each completed sign-in.",
  },
};

function wrapText(text: string, width: number, indent: string) {
  const lines: string[] = [];
  let line = indent;
  for (let word of text.split(" ")) {
    if (line.length + word.length >= width && line.length > indent.length) {
      lines.push(line);
      line = indent;
    }
    // A single alias can be longer than the whole terminal row.
    const space = width - indent.length;
    while (word.length > space) {
      lines.push(indent + word.slice(0, space));
      word = word.slice(space);
    }
    line += (line === indent ? "" : " ") + word;
  }
  return [...lines, line].join("\n");
}

interface Display {
  readonly detail: boolean;
  readonly color: boolean;
  /** Distinct neutral IDs from the sorted selection. Paths stay with the reader. */
  readonly aliases: readonly string[];
  readonly columns: number;
}

function locationNotice(
  checks: readonly DoctorCheck[],
  aliases: readonly string[],
  detail: boolean,
) {
  const located = new Set(
    checks.flatMap((check) => check.locations.map((at) => at.alias)),
  );
  const missing = aliases.filter((id) => !located.has(id));
  if (!missing.length) return;
  const shown = detail ? missing : missing.slice(0, 3);
  const rest = missing.length - shown.length;
  const scope = aliases.length === 1 ? "selected file" : "selected files";
  if (rest) shown.push(rest + " more");
  return `No source locations for ${missing.length} of ${aliases.length} ${scope} (${shown.join(", ")}).`;
}

/** Keep the question, strongest limitation and next test above the details. */
export function renderDoctor(
  report: DoctorResult,
  { detail, color, aliases, columns }: Display,
) {
  const { example, profile, gate, checks, providerChecks } = report;
  const width = Math.max(24, Math.min(columns || 80, 78));
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const paint = (style: string, s: string) =>
    color ? "\x1b[" + style + "m" + s + "\x1b[0m" : s;
  const accent = (s: string) => paint("1;38;5;173", wrap(s));
  const focus = focusOf(report);
  if (!focus) throw new Error("Empty Doctor catalog");
  const demo = example && examples[example];
  const scope = demo
    ? "Synthetic example · No project files inspected"
    : "Selected files" + (profiles[profile] ? " · " + profiles[profile] : "");
  const lines = [
    accent("LatchMap Doctor") +
      (scope.length + 18 <= width ? "   " : "\n") +
      paint("2", wrap(scope)),
    "",
    paint("1", wrap(demo?.answer ?? "Which passkey was used?")),
    wrap(demo?.why ?? headline(focus, report)),
    "",
    accent("Next step"),
    wrap(demo?.next ?? focus.action),
    "",
    wrap("Runtime writes, history and recovery remain unverified."),
    "",
  ];
  function row(c: Row) {
    const label =
      c.basis === "declaration" && c.state === "present"
        ? "Declared"
        : states[c.state];
    const style =
      c.state === "present" ? "36" : c.state === "not-checked" ? "2" : "33";
    // One statement can affect several tables at the very same location.
    const spans = new Set(
      c.locations.map(
        (at) =>
          `${at.alias}:${at.line}:${at.column}–${at.endLine}:${at.endColumn}`,
      ),
    );
    const first = c.locations[0];
    const info = detail
      ? c.id
      : spans.size > 1
        ? spans.size + " locations · use --detail"
        : first
          ? `${first.alias}:${first.line}:${first.column}`
          : "";
    const inline = info && 57 + info.length <= width;
    if (width < 57) {
      lines.push(paint(style, wrap(label + " · " + c.title, "  ")));
    } else {
      lines.push(
        "  " +
          paint(style, label.padEnd(13)) +
          (inline ? c.title.padEnd(42) + paint("2", info) : c.title),
      );
    }
    if (info && !inline) lines.push(paint("2", wrap(info, "    ")));
    if (detail) {
      lines.push(paint("2", wrap(c.reason, "    ")));
      for (const span of spans) lines.push(wrap(span, "    "));
      lines.push(wrap(c.action, "    "), "");
    } else if (c.basis === "declaration" && c !== focus)
      lines.push(wrap(c.action, "    "));
  }
  const notice = locationNotice(checks, aliases, detail);
  if (notice)
    lines.push(
      paint("33", wrap(notice)),
      wrap("Review these selections manually."),
      "",
    );
  if (gate.status !== "not-requested") {
    lines.push(
      accent("Structural gate · " + gate.status),
      wrap(
        (gate.unmet.length ? "Unmet  " : "Required  ") +
          (gate.unmet.length ? gate.unmet : gate.required).join(", "),
      ),
    );
    if (gate.status === "passed")
      lines.push(
        wrap("This pass covers only recognized patterns in the selection."),
      );
    lines.push("");
  }
  if (providerChecks.length) {
    const version = providerChecks.some(
      (c) => c.reason === "unverified-version",
    )
      ? "version unverified"
      : reviewedVersions[profile === "keycloak" ? "keycloak" : "supabase"];
    lines.push(
      accent(
        "Operator-declared settings · " + profiles[profile] + " · " + version,
      ),
    );
    for (const check of providerChecks) row(check);
    lines.push("");
  }
  const selected = checks.filter(
    (c) =>
      detail ||
      c === focus ||
      gate.required.some((id) => id === c.id) ||
      (c.id === "event-link" && c.reason === "no-event-table") ||
      c.state === "conflict" ||
      c.state === "unknown" ||
      (c.state !== "not-checked" &&
        [
          "server-passkey",
          "auth-hook",
          "credential-use",
          "uv-use",
          "credential-binding",
          "event-link",
          "event-uv",
        ].includes(c.id)),
  );
  if (selected.length) {
    lines.push(accent("Source patterns"));
    for (const check of selected) row(check);
    lines.push("");
  }
  if (detail) {
    lines.push(accent("Still to verify"));
    for (const item of report.followUp)
      lines.push("  " + item.id, wrap(item.action, "    "));
    lines.push("");
  }
  if (!detail)
    lines.push(
      paint(
        "2",
        wrap("Use --detail for all checks, locations and follow-up tests."),
      ),
    );
  return lines.join("\n") + "\n";
}
