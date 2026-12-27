// Every point value of the game lives here. Tune after a test round.
// All values are BASE points; the engine multiplies them with the round multiplier
// (except wagers, which are paid out exactly as set).

export const SCORING = {
  blitz: { correct: 100, speedBonusMax: 100, seconds: 12 },
  estimate: { places: [300, 200, 100], exactFactor: 2, exactTolerance: 0.01, seconds: 30 },
  board: {
    values: [100, 200, 300, 400, 500], // per row; multiplied by the round multiplier on screen and in payout
    readMsBase: 2500, readMsPerChar: 45, readMsMax: 9000,
    buzzSeconds: 8, rebuzzSeconds: 6, earlyBuzzLockMs: 500,
    // Fair buzzer: after the first press, wait this long (plus the slowest connection, see `lag`) for presses
    // still on their way, then the shortest reaction wins.
    buzzWindowMs: 250,
    dailyDoubleMinMax: 500, // wager cap is max(own score, this × multiplier); see also RoundPoints.maxWager
  },
  million: {
    // 15 steps, safety levels after question 5 and 10 (index 4 and 9).
    ladder: [50, 100, 150, 200, 300, 400, 500, 700, 900, 1200, 1500, 1800, 2200, 2600, 3000],
    safeLevels: [5, 10],
    difficultyByLevel: [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5] as const,
    playAlong: 50, fastestSeconds: 30, audienceSeconds: 20, phoneSeconds: 30,
  },
  smart10: { chip: 100, turnSeconds: 45 },
  q1: { byHintsShown: [500, 400, 300, 200], wrong: -100, falseHintBonus: 100, hintSeconds: 10, finalSeconds: 12,
    // Once everyone has locked in, the remaining hints follow quickly; then there is a moment left to mark the false one.
    fastHintSeconds: 4, bonusSeconds: 8 },
  // Phones measure their own time. A phone may put twice its measured delay down to the connection, within these limits.
  // When the time is up, the server asks the phones whether something is still on its way. It waits this long for those
  // that do not answer; at the buzzer everybody is holding their breath, so less.
  lag: { claimMinMs: 500, claimMaxMs: 1500, graceMaxMs: 3000, graceBuzzerMs: 1000 },
  // Shared screens. A new question and the green buzzer wait until every device has them, but only this long; a device
  // that did not make it is not waited for again until it is back. What can be planned is sent `aheadMs` before its time.
  ready: { question: 5000, buzzer: 2000, namesAfterMs: 1000, aheadMs: 2000 },
  // Everyone bets at least this share of their points, so a big lead can still be lost
  // (a third keeps leads of up to three times the runner-up's score in reach).
  finale: { wagerSeconds: 40, answerSeconds: 45, minWagerShare: 1 / 3 },
  // "Ohne Quizmaster": how long each screen stays before the game moves on by itself,
  // and how long a player may take where a host would otherwise decide.
  noHost: {
    introSeconds: 15, scoresSeconds: 10, revealSeconds: 8, lockedSeconds: 3, finaleRevealSeconds: 15,
    pickSeconds: 30, answerSeconds: 12, hotSeatSeconds: 90,
  },
  revealSeconds: 6, // auto-advance after a reveal where nothing needs the host
};

/** Values a round in the plan can have to itself (RoundSpec.points). `maxWager`: limit for the Doppelpack, null = the own score. */
export interface RoundPoints { correct: number; speedBonusMax: number; chip: number; playAlong: number; maxWager: number | null }

/** What counts unless the plan says otherwise. */
export const BASE_POINTS: RoundPoints = {
  correct: SCORING.blitz.correct, speedBonusMax: SCORING.blitz.speedBonusMax, chip: SCORING.smart10.chip, playAlong: SCORING.million.playAlong, maxWager: null,
};

/** Ultimate "Mittel": quick rounds are worth more and the Doppelpack has a limit, so that the Board does not decide the evening alone. */
export const MEDIUM_POINTS: RoundPoints = { correct: 200, speedBonusMax: 200, chip: 250, playAlong: 100, maxWager: 1000 };

/** Points kept when the hot seat answers level `reached` (0-based count of correct answers) wrong. */
export function millionSafeAmount(reached: number): number {
  const safe = SCORING.million.safeLevels.filter((l) => l <= reached).pop();
  return safe ? SCORING.million.ladder[safe - 1] : 0;
}

/** Banked amount after `reached` correct answers (what you take home when quitting). */
export function millionBank(reached: number): number {
  return reached > 0 ? SCORING.million.ladder[reached - 1] : 0;
}

export function blitzPoints(msLeft: number, msTotal: number, { correct, speedBonusMax } = BASE_POINTS): number {
  const frac = Math.max(0, Math.min(1, msLeft / msTotal));
  return correct + Math.round(speedBonusMax * frac);
}

/** Rank answers by distance; equal distances share a place. Returns base points per player id. */
export function estimatePoints(answer: number, guesses: Record<string, number>): Record<string, number> {
  const { places, exactFactor, exactTolerance } = SCORING.estimate;
  const entries = Object.entries(guesses).map(([pid, g]) => ({ pid, d: Math.abs(g - answer) }));
  const distinct = [...new Set(entries.map((e) => e.d))].sort((a, b) => a - b);
  const out: Record<string, number> = {};
  for (const e of entries) {
    const place = distinct.indexOf(e.d);
    let pts = places[place] ?? 0;
    const exact = answer === 0 ? e.d === 0 : e.d / Math.abs(answer) <= exactTolerance;
    if (exact) pts = Math.max(pts, places[0]) * exactFactor;
    if (pts) out[e.pid] = pts;
  }
  return out;
}

export function boardReadMs(text: string): number {
  const b = SCORING.board;
  return Math.min(b.readMsMax, b.readMsBase + text.length * b.readMsPerChar);
}
