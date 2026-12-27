// The award ceremony: places are uncovered from last to first. Derived from the time since the game ended,
// so the TV and every phone agree on what is already public, even after a reload.

/** Pause before the first place, between places, and before the winner (including the drum roll);
 *  `cheerMs`: how long the winner has the screen alone before points, wins and awards follow. */
export const CEREMONY = { openMs: 1800, stepMs: 2000, finalMs: 3800, drumMs: 1900, cheerMs: 9000 };

export interface PlaceGroup<P> { place: number; players: P[] }

/** Everyone grouped by place, last place first. Equal scores share a place. */
export function placeGroups<P extends { score: number }>(players: P[]): PlaceGroup<P>[] {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  const groups: PlaceGroup<P>[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && sorted[i - 1].score === p.score) groups.at(-1)!.players.push(p);
    else groups.push({ place: i + 1, players: [p] });
  });
  return groups.reverse();
}

/** When group `i` of `n` is uncovered, in ms after the end of the game. */
function revealAt(i: number, n: number): number {
  if (i === 0) return CEREMONY.openMs;
  return CEREMONY.openMs + i * CEREMONY.stepMs + (i === n - 1 ? CEREMONY.finalMs - CEREMONY.stepMs : 0);
}

/** How many of `n` groups are public, whether the drum roll for the winner is on, and whether the closing screen is up. */
export function ceremonyStep(sinceEnd: number, n: number): { shown: number; drum: boolean; closing: boolean } {
  let shown = 0;
  while (shown < n && sinceEnd >= revealAt(shown, n)) shown++;
  return { shown, drum: shown === n - 1 && shown > 0 && sinceEnd >= revealAt(n - 1, n) - CEREMONY.drumMs, closing: n > 0 && sinceEnd >= revealAt(n - 1, n) + CEREMONY.cheerMs };
}
