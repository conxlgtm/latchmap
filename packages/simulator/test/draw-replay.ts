import { createHash } from "node:crypto";
import { drawRevision } from "@latchmap/core/vocabulary";
import vectors from "../../../examples/draw-v1-vectors.json" with { type: "json" };
import { canonicalJson } from "../../adapters/src/contracts/canonical.ts";
import { decisionDraw, indexedDraw, succeedsAt } from "../src/draw.ts";

const { accounts, seed } = vectors.replay;
const [order, batch, extra] = process.argv.slice(2);
const size = Number(batch);
if (!Number.isSafeInteger(size) || size < 1)
  throw new RangeError("Invalid batch size");
const planned = { T: 0, O: 0, N: 0 };
const emergency = { T: 0, O: 0, N: 0 };
const assignments: [string, boolean, "T" | "O" | "N"][] = [];
for (let begin = 0; begin < accounts; begin += size) {
  const end = Math.min(begin + size, accounts);
  for (let i = begin; i < end; i++) {
    const account = String(order === "reverse" ? accounts - i - 1 : i);
    const key = { seed, rp: "demo", account, replicate: 0 };
    if (extra === "unused") indexedDraw(key, null, "unused-marker", 5, 1);
    const alternative = succeedsAt(
      decisionDraw(key, { kind: "alternative" }),
      6000,
    );
    const completes =
      succeedsAt(
        decisionDraw(key, { kind: "return", opportunityIndex: 0 }),
        8500,
      ) &&
      succeedsAt(
        decisionDraw(key, { kind: "compatible", device: "device1" }),
        7500,
      ) &&
      succeedsAt(
        decisionDraw(key, {
          kind: "create",
          device: "device1",
          opportunityIndex: 0,
          attemptIndex: 0,
        }),
        9500,
      );
    const unaffected = alternative ? "O" : "N";
    const plannedBucket = completes ? "T" : unaffected;
    planned[plannedBucket]++;
    emergency[unaffected]++;
    assignments.push([account, alternative, plannedBucket]);
  }
}
assignments.sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1));
const assignmentSha256 = createHash("sha256")
  .update(canonicalJson(assignments))
  .digest("hex");
process.stdout.write(
  `${canonicalJson({ drawVersion: drawRevision, seed, accounts, assignmentSha256, planned, emergency })}\n`,
);
const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
process.stderr.write(`${JSON.stringify({ locale, timeZone })}\n`);
