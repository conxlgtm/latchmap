import { loadAccountModel } from "@latchmap/adapters/account-model";
import type { AssessmentInput } from "@latchmap/auditor/assess";
import type { Status } from "@latchmap/auditor/public-result";
import { supabaseExample } from "../../../examples/supabase-example.ts";
import campaign from "../../../examples/twelve-campaign.json" with { type: "json" };
import inventory from "../../../examples/twelve-inventory.json" with { type: "json" };

function status(value: string): Status {
  if (value === "yes" || value === "no" || value === "unknown") return value;
  throw new Error("Invalid bundled campaign status");
}

export function exampleAssessment(
  name: "twelve" | "supabase",
  policy: AssessmentInput["policy"],
  limits: { readonly maxInputBytes: number; readonly maxDepth: number },
): AssessmentInput {
  const data = name === "twelve" ? inventory : supabaseExample();
  return {
    inventory: loadAccountModel(Buffer.from(JSON.stringify(data)), {
      maxBytes: limits.maxInputBytes,
      maxDepth: limits.maxDepth,
    }),
    policy,
    ...(name === "twelve" && {
      campaign: {
        ...campaign,
        accounts: campaign.accounts.map((row) => ({
          ...row,
          sourceBearing: status(row.sourceBearing),
          target: status(row.target),
        })),
      },
    }),
  };
}
