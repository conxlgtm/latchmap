import { loadAccountModel } from "@latchmap/adapters/account-model";
import type { AssessmentInput } from "@latchmap/auditor/assess";
import type { Status } from "@latchmap/auditor/public-result";
import campaign from "../../../examples/twelve-campaign.json" with { type: "json" };
import inventory from "../../../examples/twelve-inventory.json" with { type: "json" };

const examples = { twelve: { inventory, campaign } };

function status(value: string): Status {
  if (value === "yes" || value === "no" || value === "unknown") return value;
  throw new Error("Invalid bundled campaign status");
}

export function exampleAssessment(
  name: keyof typeof examples,
  policy: AssessmentInput["policy"],
  limits: { readonly maxInputBytes: number; readonly maxDepth: number },
): AssessmentInput {
  const data = examples[name];
  return {
    inventory: loadAccountModel(Buffer.from(JSON.stringify(data.inventory)), {
      maxBytes: limits.maxInputBytes,
      maxDepth: limits.maxDepth,
    }),
    policy,
    campaign: {
      ...data.campaign,
      accounts: data.campaign.accounts.map((row) => ({
        ...row,
        sourceBearing: status(row.sourceBearing),
        target: status(row.target),
      })),
    },
  };
}
