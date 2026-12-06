import { sourcePatterns } from "@latchmap/core/audit-input";
import {
  evaluated,
  notApplicable,
  unresolved,
  type AuditCheck,
  type AuditContext,
  type CompiledRule,
} from "./audit-check.ts";
import type { AuditEvidence } from "./public-result.ts";

const requiredFacts = ["source-inspection"] as const;

function evaluate({ input: { environment, sourceReviews } }: AuditContext) {
  const checks: AuditCheck[] = [];
  if (environment.sources.length === 0)
    return {
      checks: [
        notApplicable(
          { component: null, condition: "source-scope", requiredFacts },
          "The manifest declares no source selections.",
        ),
      ],
    };
  const operations = new Map(
    environment.components.map(({ id, operations }) => [id, operations]),
  );
  for (const declaration of environment.sources) {
    const { id, component } = declaration;
    const patterns = sourcePatterns(
      declaration,
      operations.get(component) ?? [],
    );
    if (patterns.length === 0) {
      checks.push(
        notApplicable(
          { component, condition: `source-file-${id}`, requiredFacts },
          "No supported pattern applies to this declaration.",
        ),
      );
      continue;
    }
    const reviewed = sourceReviews?.get(id);
    for (const pattern of patterns) {
      const target = {
        component,
        condition: `source-pattern-${pattern}-${id}`,
        requiredFacts,
      };
      const result = reviewed?.find((item) => item.pattern === pattern);
      if (!result) {
        checks.push(
          unresolved(
            target,
            "Select the declared local file to inspect this pattern.",
            ["audit-source-not-selected"],
          ),
        );
        continue;
      }
      const evidence: AuditEvidence = {
        kind: "source-pattern",
        id,
        pattern,
        matches: result.matches,
        uncovered: result.gaps.length,
      };
      checks.push(
        result.status === "uncovered"
          ? unresolved(
              target,
              "The file contains syntax outside the inspected pattern. Review the listed gaps.",
              ["source-pattern-uncovered"],
              [evidence],
            )
          : evaluated(
              target,
              "pass",
              "high",
              result.status === "matched"
                ? "The inspector found literal occurrences of this named pattern. Review the separate findings."
                : "The inspector found no occurrence of this named pattern in the selected file.",
              [evidence],
            ),
      );
    }
  }
  return { checks };
}

export const sourceAuditRule: CompiledRule = {
  revision: "1",
  severity: "low",
  ownerRole: "Component owner",
  remediation:
    "Supply trusted scoped observations for dynamic values or unsupported source forms.",
  retest:
    "Inspect the same named patterns in the selected component version and compare the declared values with observations.",
  limitation:
    "This check covers selected files and named syntax only. It does not resolve imports, audit the whole project, or verify a deployed value.",
  evaluate,
};
