import type { GameSettings, RoundKind } from '../shared/types.ts';
import { ROUND_INFO, shuffle } from './rounds/round.ts';

export interface RoundSpec { kind: RoundKind; opts: Record<string, unknown>; multiplier: number; title: string }

const spec = (kind: RoundKind, opts: Record<string, unknown> = {}, multiplier = 1): RoundSpec => ({ kind, opts, multiplier, title: ROUND_INFO[kind].title });

const ULTIMATE: Record<GameSettings['length'], RoundSpec[]> = {
  short: [spec('blitz', { count: 5 }), spec('board', { columns: 6 }), spec('million', { seats: 1 }), spec('smart10', { count: 2 }), spec('q1', { count: 3 })],
  medium: [
    spec('blitz', { count: 7 }), spec('board', { columns: 6 }), spec('estimate', { count: 3 }), spec('million', { seats: 2 }),
    spec('smart10', { count: 3 }), spec('q1', { count: 4 }), spec('board', { columns: 6 }),
  ],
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
