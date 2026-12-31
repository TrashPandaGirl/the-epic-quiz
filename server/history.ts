import type { GameLength, GameMode, TallyRow } from '../shared/types.ts';

/** One finished game, kept across evenings in data/games.json. `id` is the time it was started. */
export interface FinishedGame { id: number; endedAt: number; mode: GameMode; length: GameLength; players: { name: string; emoji: string; score: number }[] }

/** People are recognised by their name, like when they come back into a running game. */
const person = (name: string) => name.trim().toLowerCase();

/** An evening ends at six in the morning, not at midnight. */
const evening = (time: number) => new Date(time - 6 * 3600_000).toDateString();

const winners = (g: FinishedGame) => { const top = Math.max(...g.players.map((p) => p.score)); return g.players.filter((p) => p.score === top); };

export const lastGame = (games: FinishedGame[]) => { const g = games.at(-1); return g ? { endedAt: g.endedAt, winners: winners(g).map((p) => p.name) } : null; };

/** Wins per person, most first. A game played alone does not count, a tie counts for everyone in it. */
export function tally(games: FinishedGame[], now: number): TallyRow[] {
  const rows = new Map<string, TallyRow>();
  for (const g of [...games].sort((a, b) => a.id - b.id)) {
    if (g.players.length < 2) continue;
    const first = winners(g);
    for (const p of g.players) {
      const row = rows.get(person(p.name)) ?? { name: p.name, emoji: p.emoji, tonight: 0, total: 0, games: 0 };
      const won = Number(first.includes(p));
      rows.set(person(p.name), { name: p.name, emoji: p.emoji, games: row.games + 1, total: row.total + won, tonight: row.tonight + (evening(g.endedAt) === evening(now) ? won : 0) });
    }
  }
  return [...rows.values()].sort((a, b) => b.total - a.total || b.tonight - a.tonight || a.games - b.games || a.name.localeCompare(b.name, 'de'));
}

export const winsOf = (rows: TallyRow[], name: string): TallyRow | undefined => rows.find((r) => person(r.name) === person(name));
