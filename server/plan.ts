import type { GameSettings, QuestionType, RoundKind } from '../shared/types.ts';
import { ROUND_TITLES, shuffle } from './rounds/round.ts';
import { MEDIUM_POINTS, type RoundPoints } from './scoring.ts';

export interface RoundSpec { kind: RoundKind; opts: Record<string, unknown>; multiplier: number; title: string; /** Point values of its own; without them the base values count. */ points?: RoundPoints }

const spec = (kind: RoundKind, opts: Record<string, unknown> = {}, multiplier = 1): RoundSpec => ({ kind, opts, multiplier, title: ROUND_TITLES[kind] });

const ULTIMATE: Record<GameSettings['length'], RoundSpec[]> = {
  short: [spec('blitz', { count: 5 }), spec('board', { columns: 6 }), spec('million', { seats: 1 }), spec('smart10', { count: 2 }), spec('q1', { count: 3 })],
  medium: [
    spec('blitz', { count: 7 }), spec('board', { columns: 4 }), spec('estimate', { count: 5 }), spec('million', { seats: 2 }),
    spec('smart10', { count: 3 }), spec('q1', { count: 5 }), spec('board', { columns: 4 }),
  ].map((r) => ({ ...r, points: MEDIUM_POINTS })),
  long: [
    spec('blitz', { count: 7 }), spec('board', { columns: 6 }), spec('estimate', { count: 3 }), spec('million', { seats: 3 }),
    spec('smart10', { count: 4 }), spec('q1', { count: 5 }), spec('blitz', { count: 7 }), spec('estimate', { count: 3 }), spec('board', { columns: 6 }),
  ],
};

/**
 * Phase multiplier: the last round before the finale counts ×2, the rounds before it are split in halves (×1, then ×1.5).
 * Positions decide, not round kinds – so a shuffled or trimmed Ultimate stays fair and gets more exciting towards the end.
 */
export function applyPhaseMultipliers(rounds: RoundSpec[]): RoundSpec[] {
  const n = rounds.length;
  return rounds.map((r, i) => ({ ...r, multiplier: n === 1 ? 1 : i === n - 1 ? 2 : i < Math.ceil((n - 1) / 2) ? 1 : 1.5 }));
}

/** Second occurrence of a round kind gets a " II" (third " III"). */
function numberTitles(rounds: RoundSpec[]): RoundSpec[] {
  const seen: Partial<Record<RoundKind, number>> = {};
  return rounds.map((r) => {
    const k = (seen[r.kind] = (seen[r.kind] ?? 0) + 1);
    return k > 1 ? { ...r, title: `${r.title} ${'I'.repeat(k)}` } : r;
  });
}

/** Puts rounds in the host's order. Kinds may repeat; rounds the order doesn't mention follow at the end. */
function orderRounds(rounds: RoundSpec[], order: RoundKind[]): RoundSpec[] {
  const rest = [...rounds];
  const first = order.flatMap((kind) => {
    const i = rest.findIndex((r) => r.kind === kind);
    return i < 0 ? [] : rest.splice(i, 1);
  });
  return [...first, ...rest];
}

export function buildPlan(settings: GameSettings, random: () => number = Math.random): RoundSpec[] {
  const L = settings.length;
  const pickBy = <T>(v: Record<GameSettings['length'], T>) => v[L];
  switch (settings.mode) {
    case 'ultimate': {
      let rounds = ULTIMATE[L].filter((r) => !settings.disabled.includes(r.kind));
      if (settings.shuffle) rounds = shuffle(rounds, random);
      else if (Array.isArray(settings.order)) rounds = orderRounds(rounds, settings.order);
      rounds = numberTitles(applyPhaseMultipliers(rounds));
      if (!settings.disabled.includes('finale')) rounds.push(spec('finale'));
      return rounds;
    }
    case 'board':
      return L === 'short' ? [spec('board', { columns: 6 })]
        : L === 'medium' ? [spec('board', { columns: 6 }), spec('finale')]
          : [spec('board', { columns: 6 }), { ...spec('board', { columns: 6 }, 2), title: 'Das Board II' }, spec('finale')];
    case 'million':
      return [spec('million', { seats: L === 'short' ? 3 : 'all' })];
    case 'smart10':
      return [spec('smart10', { count: pickBy({ short: 4, medium: 6, long: 10 }) })];
    case 'q1':
      return [spec('q1', { count: pickBy({ short: 5, medium: 8, long: 12 }) })];
    case 'estimate':
      return [spec('estimate', { count: pickBy({ short: 5, medium: 8, long: 12 }) })];
    case 'blitz':
      return numberTitles(Array.from({ length: pickBy({ short: 1, medium: 2, long: 3 }) }, () => spec('blitz', { count: 7 })));
  }
}

/** Turns on the hot seat. */
const seatsOf = (r: RoundSpec, players: number) => (r.opts.seats === 'all' ? players : Math.min(Number(r.opts.seats), players));

/**
 * How long a game takes in minutes, from simulated games without a quizmaster (2 to 7 players, within about 2 minutes).
 * People who talk and laugh need longer. Adjust it when a round changes its length or its timers.
 */
export function planMinutes(plan: RoundSpec[], players: number): number {
  const n = (r: RoundSpec) => Number(r.opts.count);
  const minutes: Record<RoundKind, (r: RoundSpec) => number> = {
    blitz: (r) => 0.6 + 0.22 * n(r),
    board: (r) => 0.4 + 2.7 * Number(r.opts.columns),
    estimate: (r) => 0.5 + 0.28 * n(r),
    million: (r) => 3.1 * seatsOf(r, players),
    smart10: (r) => 1.7 * n(r),
    q1: (r) => 0.5 + 0.81 * n(r),
    finale: () => 0.8,
  };
  return plan.reduce((sum, r) => sum + minutes[r.kind](r), 0);
}

/** "ca. 45 Min.": rounded, because nobody knows it better than that. */
export function minutesLabel(minutes: number): string {
  return `ca. ${minutes >= 12 ? Math.round(minutes / 5) * 5 : Math.max(1, Math.round(minutes))} Min.`;
}

export interface Stock { unused: Record<QuestionType, number>; /** Difficulty 1 to 5. */ unusedMc: number[] }

/** For how many games like this one there are questions nobody has heard yet. */
export function freshGames(plan: RoundSpec[], players: number, stock: Stock): number {
  const mc = [0, 0, 0, 0, 0];
  const other = { estimate: 0, order: 0, smart10: 0, q1: 0 };
  const HOT_SEAT = [3, 3, 1, 0, 0]; // a turn lasts about seven questions
  for (const r of plan) {
    if (r.kind === 'board') mc.forEach((_, d) => { mc[d] += Number(r.opts.columns); });
    else if (r.kind === 'blitz') for (const d of [0, 1, 2]) mc[d] += Number(r.opts.count) / 3;
    else if (r.kind === 'finale') mc[3] += 1;
    else if (r.kind === 'million') { const seats = seatsOf(r, players); other.order += seats; HOT_SEAT.forEach((k, d) => { mc[d] += k * seats; }); }
    else other[r.kind] += Number(r.opts.count);
  }
  const games = [
    ...mc.map((need, d) => (need ? stock.unusedMc[d] / need : Infinity)),
    ...(Object.keys(other) as (keyof typeof other)[]).map((t) => (other[t] ? stock.unused[t] / other[t] : Infinity)),
  ];
  return Math.floor(Math.min(...games));
}
