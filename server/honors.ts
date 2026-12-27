import type { Honor, RoundKind } from '../shared/types.ts';

/** What happened in a game, as far as the awards at the end need it. Plain JSON, saved with the game. */
export interface Story {
  /** Every finished round with everybody's score after it. */
  rounds: { kind: RoundKind; title: string; scores: Record<string, number>; before: Record<string, number> }[];
  buzz?: { pid: string; ms: number };
  guess?: { pid: string; off: number; guess: number; answer: number; unit: string };
}

/** Further away than this is not worth an award, even if it was the best of the evening. */
const GOOD_GUESS = 0.1;

const exact = (n: number) => n.toLocaleString('de-AT', { maximumFractionDigits: 3, useGrouping: 'min2' as unknown as boolean });

/** How far off a guess is, as a share of the answer. Years would always win that way, so 100 years count as a whole. */
export function guessError(guess: number, answer: number, unit: string): number {
  const scale = !unit && answer > 1000 && answer < 2100 ? 100 : Math.abs(answer);
  return Math.abs(guess - answer) / (scale || 1);
}

const best = <T>(list: T[], value: (x: T) => number): T | undefined => list.reduce<T | undefined>((a, b) => (a === undefined || value(b) > value(a) ? b : a), undefined);

/** The awards after the winner. `players` with their final scores; whoever has left gets none. */
export function honors(story: Story | undefined, players: { id: string; score: number }[]): Honor[] {
  if (!story || players.length < 2) return [];
  const here = (pid: string | undefined) => players.some((p) => p.id === pid);
  const out: Honor[] = [];
  if (story.buzz && here(story.buzz.pid)) out.push({ pid: story.buzz.pid, title: 'Schnellster Buzzer', text: `${(story.buzz.ms / 1000).toLocaleString('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Sekunden` });
  const g = story.guess;
  if (g && here(g.pid) && g.off <= GOOD_GUESS) out.push({ pid: g.pid, title: 'Beste Schätzung', text: g.guess === g.answer ? `${exact(g.answer)} ${g.unit}`.trim() + ', genau getroffen' : `${exact(g.guess)} geschätzt, richtig ${`${exact(g.answer)} ${g.unit}`.trim()}` });

  const place = (score: number, all: number[]) => 1 + all.filter((s) => s > score).length;
  const final = players.map((p) => p.score);
  const climbs = players.map((p) => {
    const worst = Math.max(0, ...story.rounds.slice(0, -1).filter((r) => p.id in r.scores).map((r) => place(r.scores[p.id], Object.values(r.scores))));
    return { pid: p.id, from: worst, to: place(p.score, final) };
  });
  const climb = best(climbs, (c) => c.from - c.to);
  if (climb && climb.from - climb.to >= 2) out.push({ pid: climb.pid, title: 'Größte Aufholjagd', text: `Von Platz ${climb.from} auf Platz ${climb.to}` });

  if (story.rounds.length >= 3) {
    const top = best(story.rounds.flatMap((r) => players.map((p) => ({ pid: p.id, title: r.title, plus: (r.scores[p.id] ?? 0) - (r.before[p.id] ?? 0) }))), (x) => x.plus);
    if (top && top.plus > 0) out.push({ pid: top.pid, title: 'Stärkste Runde', text: `+${top.plus.toLocaleString('de-AT')} bei „${top.title}“` });
  }
  return out;
}
