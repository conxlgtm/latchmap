import { worstForecastDirectLoss } from "@latchmap/adapters/contracts";
import registry from "../../../data/registry/initial.json" with { type: "json" };

let dateFormat: Intl.DateTimeFormat | undefined;

export function reportTime(value: string): string {
  dateFormat ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  });
  return `${dateFormat.format(Date.parse(value)).replace(/\.000$/u, "")} UTC`;
}

export function reportDuration(ms: number): string {
  const parts: string[] = [];
  for (const [size, unit] of [
    [86_400_000, "day"],
    [3_600_000, "hour"],
    [60_000, "minute"],
    [1_000, "second"],
    [1, "millisecond"],
  ] as const) {
    const count = Math.floor(ms / size);
    if (count > 0) parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
    ms %= size;
  }
  return parts.length === 0 ? "0 seconds" : parts.join(" ");
}

// WebAuthn Level 3 §5.8.5 narrows EdDSA to Ed25519 for these sign-ins.
const signInLabels = new Map([
  [-8, "EdDSA (WebAuthn Ed25519, -8)"],
  [-19, "Ed25519 (-19)"],
  [-35, "ES384 (-35)"],
]);

/** Name a WebAuthn refusal without inferring device support from the ID. */
export function algorithmLabel(id: number): string {
  return (
    registry.algorithms.find(({ alg }) => alg === id)?.label ??
    signInLabels.get(id) ??
    `COSE ${id}`
  );
}

export function accountCount(count: number): string {
  return `${count} ${count === 1 ? "account" : "accounts"}`;
}

export const forecastPhaseLabels = {
  "before-boundary": "Just before policy change",
  "after-boundary": "Immediately after policy change",
  observation: "Observation",
} as const;

export function forecastWorstLossText(
  report: Parameters<typeof worstForecastDirectLoss>[0],
): string {
  const loss = worstForecastDirectLoss(report);
  switch (loss.status) {
    case "available": {
      const { upper, denominator, at, phase, replicate, omitted, end } = loss;
      return (
        `Worst direct-loss upper bound across saved observations and replicates: ${upper} of ${accountCount(denominator)} at ${reportTime(at)} (${forecastPhaseLabels[phase]}, replicate ${replicate}). At forecast end: ${end.upper} of ${accountCount(end.denominator)}. Both bounds compare access with the campaign baseline.` +
        (omitted === 0
          ? ""
          : ` The upper bound includes ${accountCount(omitted)} missing from the roster data.`)
      );
    }
    case "no-pre-refusal-baseline":
      return "Worst direct-loss upper bound is unavailable. There is no pre-refusal baseline.";
    case "unknown-roster":
      return "Worst direct-loss upper bound is unavailable. The declared roster size is unknown.";
    case "no-observations":
      return "Worst direct-loss upper bound is unavailable. There are no saved observations.";
  }
}
