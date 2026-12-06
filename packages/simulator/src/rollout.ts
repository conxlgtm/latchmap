import type { ScenarioDocument } from "@latchmap/adapters/contracts";

type RolloutStep = ScenarioDocument["rollout"][number];
type Continuation = Extract<RolloutStep, { action: "resume" }>["continuation"];

export interface RolloutWave {
  readonly at: string;
  readonly atMs: number;
  readonly stratum: string;
  readonly action: RolloutStep["action"];
  readonly basisPoints: number;
  readonly pausePrompts: boolean;
  readonly continuation?: Readonly<Continuation>;
}

interface ProfileSchedule {
  basisPoints: number;
  waves: RolloutWave[];
}

export function prepareRollout(scenario: ScenarioDocument): {
  readonly waves: readonly RolloutWave[];
  at(profileId: string, atMs: number): RolloutWave | undefined;
} {
  const waves: RolloutWave[] = [];
  const byProfile = new Map<string, ProfileSchedule>();
  for (const step of scenario.rollout) {
    const { at, action, stratum } = step;
    let schedule = byProfile.get(stratum);
    if (schedule === undefined) {
      schedule = { basisPoints: 0, waves: [] };
      byProfile.set(stratum, schedule);
    }
    if (action !== "hold") schedule.basisPoints = step.basisPoints;
    const wave: RolloutWave = {
      at,
      atMs: Date.parse(at),
      stratum,
      action,
      basisPoints: schedule.basisPoints,
      pausePrompts: action === "hold" && step.pausePrompts,
      ...(action === "resume" ? { continuation: step.continuation } : {}),
    };
    waves.push(wave);
    schedule.waves.push(wave);
  }

  return {
    waves,
    at(profileId, atMs) {
      const schedule = byProfile.get(profileId);
      if (schedule === undefined) return undefined;
      let low = 0;
      let high = schedule.waves.length;
      let latest: RolloutWave | undefined;
      while (low < high) {
        const mid = low + Math.floor((high - low) / 2);
        const wave = schedule.waves[mid];
        if (wave !== undefined && wave.atMs <= atMs) {
          latest = wave;
          low = mid + 1;
        } else high = mid;
      }
      return latest;
    },
  };
}
