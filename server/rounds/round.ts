import type {
  FxEvent, HostAction, HostRoundView, McQuestion, PlayerAction, PlayerControl, PlayerInfo, RoundKind, TvRoundView,
} from '../../shared/types.ts';
import type { Catalog } from '../questions.ts';
import { SCORING } from '../scoring.ts';

/** What a round may use from the game. Everything time/random related goes through here so tests stay deterministic. */
export interface RoundCtx {
  now(): number;
  random(): number;
  catalog: Catalog;
  multiplier: number;
  /** Nobody moderates: rounds judge answers themselves and put a timer on every player decision. */
  noHost: boolean;
  /** Active players in join order. */
  players(): PlayerInfo[];
  /** Players sorted by score, best first. */
  ranking(): PlayerInfo[];
  score(pid: string): number;
  name(pid: string): string;
  /** Measured delay (there and back) of this player's phone in ms, 0 when unknown. */
  lag(pid: string): number;
  /** How long this phone was cut off right before its current message, in ms. */
  outage(pid: string): number;
  /** Adds base × multiplier points (or exactly `base` when raw). Returns the applied delta. */
  award(pid: string, base: number, opts?: { raw?: boolean }): number;
  /** A moment everybody should see together (question, green buzzer, solution): all devices switch to the new screen
   *  at the returned time, a little ahead of now. Whatever starts with that screen counts from there.
   *  With `wait` the game first makes sure that every device has it; the times of the round move along (shiftTimes). */
  show(wait?: 'question' | 'buzzer'): number;
  fx(sound: FxEvent['sound']): void;
}

/** Round state must be plain JSON (it is persisted). `deadline` is the one timer the engine arms for the round. */
export interface RoundStateBase { deadline: number | null; done: boolean }

export interface RoundModule<S extends RoundStateBase = any, O = any> {
  kind: RoundKind;
  create(ctx: RoundCtx, opts: O): S;
  onPlayer(s: S, pid: string, a: PlayerAction, ctx: RoundCtx): void;
  onHost(s: S, a: HostAction, ctx: RoundCtx): void;
  onTimeout(s: S, ctx: RoundCtx): void;
  tv(s: S, ctx: RoundCtx): TvRoundView;
  player(s: S, pid: string, ctx: RoundCtx): PlayerControl;
  host(s: S, ctx: RoundCtx): HostRoundView;
  /** The next step that happens by itself brings a new question, hint or the green buzzer: it may be sent to the
   *  devices ahead of time. Never for steps that carry a solution. */
  upNext?(s: S): boolean;
  /** The end of the timer only brings the next hint: what is picked but not confirmed stays open. */
  staysOpen?(s: S): boolean;
  /** Tells turns within one question apart, so a delayed action never counts for a later turn. */
  turn?(s: S): string | number;
  /** The one player everybody is waiting for, if any. `you` is what to do, `others` completes the sentence after the name.
   *  `over`: just done, the result is on the screen. All devices mark this player in the same color. */
  onTurn?(s: S, ctx: RoundCtx): { pid: string; you: string; others: string; over?: boolean } | null;
  /** Question currently on screen (for the host's "melden" button). */
  questionId(s: S): string | null;
}

/** Moves every point in time a round remembers, after a pause or when a shared screen comes later than planned. */
export function shiftTimes(s: RoundStateBase, ms: number) {
  const t = s as RoundStateBase & { openAt?: number | null; openedAt?: number; shownAt?: number[]; lockedUntil?: Record<string, number> };
  if (t.deadline !== null) t.deadline += ms;
  if (t.openAt) t.openAt += ms;
  if (t.openedAt) t.openedAt += ms;
  if (t.shownAt) t.shownAt = t.shownAt.map((x) => x + ms);
  if (t.lockedUntil) for (const pid of Object.keys(t.lockedUntil)) t.lockedUntil[pid] += ms;
}

export const ROUND_INFO: Record<RoundKind, { title: string; subtitle: string; rules: string[]; rulesNoHost?: string[] }> = {
  blitz: {
    title: 'Tempo', subtitle: `Bis zu ${SCORING.blitz.correct + SCORING.blitz.speedBonusMax} Punkte pro Frage`,
    rules: ['Alle antworten gleichzeitig am Handy.', 'Richtig = 100 Punkte + bis zu 100 Tempo-Bonus.', 'Wer hinten liegt, wählt die Kategorie.'],
  },
  estimate: {
    title: 'Näher dran', subtitle: `Bis zu ${SCORING.estimate.places[0] * SCORING.estimate.exactFactor} Punkte pro Frage`,
    rules: ['Tippe eine Zahl ein.', 'Nächster 300 · Zweiter 200 · Dritter 100.', 'Volltreffer (±1 %) zählt doppelt.'],
  },
  board: {
    title: 'Das Board', subtitle: '6 Kategorien · 30 Felder',
    rules: ['Wer zuletzt richtig lag, wählt ein Feld.', 'Buzzern erst bei Grün: Die kürzeste Reaktion gewinnt, Fehlstart sperrt kurz.', 'Laut antworten. Falsch kostet den Feldwert.', 'Irgendwo versteckt: das Doppelpack mit eigenem Einsatz.'],
    rulesNoHost: ['Wer zuletzt richtig lag, wählt ein Feld.', 'Buzzern erst bei Grün: Die kürzeste Reaktion gewinnt, Fehlstart sperrt kurz.', `Dann ${SCORING.noHost.answerSeconds} Sekunden für vier Antworten am Handy. Falsch oder keine Antwort kostet den Feldwert.`, 'Irgendwo versteckt: das Doppelpack mit eigenem Einsatz.'],
  },
  million: {
    title: 'Die Million', subtitle: `15 Fragen, ganz oben ${fmt(SCORING.million.ladder.at(-1)!)} Punkte`,
    rules: ['Auswahlfrage: Wer am schnellsten richtig sortiert, kommt auf den heißen Stuhl.', 'Schutzstufen nach Frage 5 und 10. Aussteigen jederzeit.', 'Joker: 50:50, Publikum, Telefon.', 'Alle anderen raten mit: +50 pro richtiger Antwort.'],
    rulesNoHost: ['Auswahlfrage: Wer am schnellsten richtig sortiert, kommt auf den heißen Stuhl.', `${SCORING.noHost.hotSeatSeconds} Sekunden pro Frage, danach steigst du automatisch aus.`, 'Schutzstufen nach Frage 5 und 10. Joker: 50:50, Publikum, Telefon.', 'Alle anderen raten mit: +50 pro richtiger Antwort.'],
  },
  smart10: {
    title: 'Zehn auf einen Streich', subtitle: `${SCORING.smart10.chip} Punkte pro richtiger Antwort`,
    rules: ['Reihum tippst du ein Feld an und beantwortest es. Alle haben gleich viele Züge.', 'Richtig = 1 Chip (100 Punkte). Weitermachen oder passen.', 'Falsch = alle Chips dieser Frage weg. Ist die Zeit um, zählt, was angetippt ist.'],
  },
  q1: {
    title: 'Ein Hinweis ist falsch', subtitle: `Bis zu ${SCORING.q1.byHintsShown[0] + SCORING.q1.falseHintBonus} Punkte pro Rätsel`,
    rules: ['Vier Hinweise, einer nach dem anderen. Der erste stimmt immer, einer der anderen ist falsch.', 'Je früher du dich festlegst, desto mehr Punkte (500 → 200). Falsche Antwort: −100.', 'Danach am Handy den falschen Hinweis antippen: +100, wenn auch deine Antwort stimmt.'],
  },
  finale: {
    title: 'Alles oder nichts', subtitle: 'Das Finale',
    rules: ['Du siehst nur die Kategorie und setzt geheim mindestens ein Drittel deiner Punkte.', 'Dann kommt die Frage – Antwort eintippen.', 'Richtig: Einsatz dazu. Falsch: Einsatz weg.'],
    rulesNoHost: ['Du siehst nur die Kategorie und setzt geheim mindestens ein Drittel deiner Punkte.', 'Dann kommt die Frage mit vier Antworten.', 'Richtig: Einsatz dazu. Falsch: Einsatz weg.'],
  },
};

export function shuffle<T>(arr: T[], random: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pick<T>(arr: T[], random: () => number): T {
  return arr[Math.floor(random() * arr.length)];
}

/** Multiple-choice options in random order plus the index of the right one. */
export function mcOptions(q: McQuestion, random: () => number): { options: string[]; correct: number } {
  const options = shuffle([q.answer, ...q.wrong], random);
  return { options, correct: options.indexOf(q.answer) };
}

export const LETTERS = ['A', 'B', 'C', 'D'];

export function playerIds(ctx: RoundCtx): string[] {
  return ctx.players().map((p) => p.id);
}

/** Last place first – used for "who picks / who starts" (catch-up mechanic). */
export function lastPlace(ctx: RoundCtx): string | null {
  const r = ctx.ranking();
  return r.length ? r[r.length - 1].id : null;
}

export function fmt(n: number): string {
  return n.toLocaleString('de-AT');
}
