const phaseRank = {
  "before-boundary": 0,
  boundary: 1,
  "after-boundary": 2,
  opportunity: 3,
  authority: 4,
  consent: 5,
  create: 6,
  commit: 7,
  proof: 8,
  retirement: 9,
  observation: 10,
} as const;

export interface EventOrder {
  readonly atMs: number;
  readonly phase: keyof typeof phaseRank;
  readonly rp: string;
  readonly account: string | null;
  readonly subject: string | null;
  readonly ordinal: number;
}

function compareAlias(a: string | null, b: string | null): number {
  if (a === b) return 0;
  return a === null || (b !== null && a < b) ? -1 : 1;
}

export function compareEventOrder(a: EventOrder, b: EventOrder): number {
  return (
    a.atMs - b.atMs ||
    phaseRank[a.phase] - phaseRank[b.phase] ||
    compareAlias(a.rp, b.rp) ||
    compareAlias(a.account, b.account) ||
    compareAlias(a.subject, b.subject) ||
    a.ordinal - b.ordinal
  );
}
