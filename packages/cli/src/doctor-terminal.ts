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
    return report.example === "before"
      ? "The login row has an account and time. It could fit P or Q.\nThere is no credential reference to tell them apart."
      : "No credential reference was seen in the selected login table.";
  if (focus.id === "event-link" && focus.state === "present")
    return (
      "The login table has a field for a credential reference.\n" +
      (report.example === "after"
        ? "The handler reads the ID and user verification flag, then discards both."
        : "Check which values survive a completed sign-in.")
    );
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

function wrap(text: string, indent = "") {
  const lines: string[] = [];
  let line = indent;
  for (const word of text.split(" ")) {
    if (line.length + word.length >= 78 && line.length > indent.length) {
      lines.push(line);
      line = indent;
    }
    line += (line === indent ? "" : " ") + word;
  }
  return [...lines, line].join("\n");
}

/** Keep the question, strongest limitation and next test above the details. */
export function renderDoctor(
  report: DoctorResult,
  detail: boolean,
  color: boolean,
) {
  const { example, profile, gate, checks, providerChecks } = report;
  const paint = (style: string, s: string) =>
    color ? "\x1b[" + style + "m" + s + "\x1b[0m" : s;
  const accent = (s: string) => paint("1;38;5;173", s);
  const focus = focusOf(report);
  if (!focus) throw new Error("Empty Doctor catalog");
  const lines = [
    accent("LatchMap Doctor") +
      "   " +
      paint(
        "2",
        example
          ? "Synthetic example · No project files inspected"
          : "Selected files" +
              (profiles[profile] ? " · " + profiles[profile] : ""),
      ),
    "",
    paint("1", "Could you tell which of two passkeys was used?"),
    headline(focus, report),
    "",
    accent("Next step"),
    wrap(focus.action),
    "",
    "Runtime writes, history and recovery remain unverified.",
    "",
  ];
  function row(c: Row) {
    const first = c.locations[0];
    const label =
      c.basis === "declaration" && c.state === "present"
        ? "Declared"
        : states[c.state];
    const marker = paint(
      c.state === "present" ? "36" : c.state === "not-checked" ? "2" : "33",
      label.padEnd(13),
    );
    const title = c.title.padEnd(42);
    const info = detail
      ? c.id
      : first
        ? first.alias + ":" + first.line + ":" + first.column
        : "";
    lines.push(
      "  " +
        marker +
        (info
          ? title +
            (info.length > 22 ? "\n               " : "") +
            paint("2", info)
          : c.title),
    );
    if (detail) {
      lines.push("    " + paint("2", c.reason));
      for (const at of c.locations)
        lines.push(
          "    " +
            at.alias +
            ":" +
            at.line +
            ":" +
            at.column +
            "–" +
            at.endLine +
            ":" +
            at.endColumn,
        );
      lines.push(wrap(c.action, "    "), "");
    } else if (c.basis === "declaration" && c !== focus)
      lines.push(wrap(c.action, "    "));
  }
  if (gate.status !== "not-requested")
    lines.push(
      accent("Structural gate · " + gate.status),
      wrap(
        (gate.unmet.length ? "Unmet  " : "Required  ") +
          (gate.unmet.length ? gate.unmet : gate.required).join(", "),
      ),
      "",
    );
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
  if (example === "before")
    lines.push("Try the other schema   latchmap doctor --example after");
  if (
    !providerChecks.length &&
    (example ||
      checks.some(
        (c) => c.reason === "no-sql-source" || c.reason === "no-server-source",
      ))
  )
    lines.push(
      example
        ? "Private server copy    latchmap doctor --source auth=auth.ts"
        : "Pair copies    latchmap doctor --source auth=auth.ts --source db=auth.sql",
    );
  if (!detail)
    lines.push(
      paint("2", "Use --detail for all checks, locations and follow-up tests."),
    );
  return lines.join("\n") + "\n";
}
