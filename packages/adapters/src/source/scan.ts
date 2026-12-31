import type {
  AuditSourceField,
  AuditSourcePattern,
  AuditSourceSelection,
  AuditSourceSpan,
} from "@latchmap/core/audit-input";

export interface SourceScanInput {
  readonly text: string;
  readonly language: AuditSourceSelection["language"];
  readonly jsx: boolean;
  readonly strictModule?: boolean;
  readonly patterns: readonly AuditSourcePattern[];
  readonly fields: readonly AuditSourceField[];
}

export type SourceObservation =
  | {
      readonly kind: "configuration";
      readonly pattern: "webauthn-offers" | "verifier-allowlist";
      readonly key: "registration-offers" | "registration-allowlist";
      readonly value: readonly number[];
      readonly span: AuditSourceSpan;
    }
  | {
      readonly kind: "schema-limit";
      readonly pattern: "length-guard" | "postgres-column";
      readonly field: string;
      readonly limit: number;
      readonly unit: "bytes" | "characters";
      readonly constraint: "maximum" | "fixed-width";
      readonly span: AuditSourceSpan;
    };

export interface SourceGap {
  readonly pattern: AuditSourcePattern;
  readonly reason:
    | "parse-error"
    | "unsupported-syntax"
    | "dynamic-value"
    | "ambiguous-order"
    | "unbound-field";
  readonly span: AuditSourceSpan | null;
}

export interface SourceScan {
  readonly observations: readonly SourceObservation[];
  readonly gaps: readonly SourceGap[];
}

/** The selected input includes row data instead of standalone DDL. */
export class DoctorDataStatement extends Error {}

export class SourceScanLimit extends Error {
  constructor() {
    super("Source inspection exceeded its budget.");
    this.name = "SourceScanLimit";
  }
}

/** Offsets and columns count UTF-16 code units. The end of a span is exclusive. */
export function sourceSpans(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    if (char === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (char === 10 || char === 13 || char === 0x2028 || char === 0x2029)
      starts.push(i + 1);
  }
  function position(offset: number) {
    let lo = 0;
    let hi = starts.length;
    let start = 0;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candidate = starts[mid];
      if (candidate !== undefined && candidate <= offset) {
        lo = mid;
        start = candidate;
      } else hi = mid;
    }
    return { line: lo + 1, column: offset - start + 1 };
  }
  return (start: number, end: number): AuditSourceSpan => {
    const a = position(start);
    const b = position(end);
    return {
      startLine: a.line,
      startColumn: a.column,
      endLine: b.line,
      endColumn: b.column,
    };
  };
}
