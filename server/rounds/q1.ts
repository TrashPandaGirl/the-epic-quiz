import { SCORING } from '../scoring.ts';
import { mayHaveMissed } from '../fairness.ts';
import { type RoundModule, type RoundStateBase, type RoundCtx, fmt, playerIds, shuffle } from './round.ts';

export interface Q1Opts { count: number }

export interface Q1State extends RoundStateBase {
  stage: 'hints' | 'reveal';
  count: number;
  index: number;
  q: { id: string; hints: string[]; falseHint: number; options: string[]; correct: number; category: string } | null;
  shown: number;
  shownAt?: number[]; // when each hint appeared
  locks: Record<string, { answer: number; falseHint: number | null; shown: number }>;
  gained: Record<string, number>;
}

const C = SCORING.q1;

export function q1Points(lock: { answer: number; falseHint: number | null; shown: number }, correct: number, falseHint: number): number {
  if (lock.answer !== correct) return C.wrong;
  return C.byHintsShown[lock.shown - 1] + (lock.falseHint === falseHint ? C.falseHintBonus : 0);
}

/** The first hint is always true, otherwise nobody could know anything at that point. A false one moves to a random later place. */
export function trueHintFirst(hints: string[], falseHint: number, random: () => number): { hints: string[]; falseHint: number } {
  if (falseHint !== 0) return { hints, falseHint };
  const to = 1 + Math.floor(random() * (hints.length - 1));
  const rest = hints.slice(1);
  return { hints: [...rest.slice(0, to), hints[0], ...rest.slice(to)], falseHint: to };
}

function nextQuestion(s: Q1State, ctx: RoundCtx) {
  const q = ctx.catalog.take('q1');
  if (!q) { s.done = true; s.deadline = null; return; }
  const options = shuffle([q.answer, ...q.wrong], ctx.random);
  s.q = { id: q.id, ...trueHintFirst(q.hints, q.falseHint, ctx.random), options, correct: options.indexOf(q.answer), category: q.category };
  s.shown = 1;
  const at = ctx.show('question');
  s.shownAt = [at];
  s.locks = {};
  s.gained = {};
  s.stage = 'hints';
  s.deadline = at + C.hintSeconds * 1000;
  ctx.fx('whoosh');
}

function allLocked(s: Q1State, ctx: RoundCtx) {
  return playerIds(ctx).every((id) => id in s.locks);
}

function showNext(s: Q1State, ctx: RoundCtx) {
  if (s.shown >= 4) return reveal(s, ctx);
  s.shown++;
  const at = ctx.show();
  s.shownAt = [...(s.shownAt ?? []), at];
  const [hint, last] = allLocked(s, ctx) ? [C.fastHintSeconds, C.bonusSeconds] : [C.hintSeconds, C.finalSeconds];
  s.deadline = at + (s.shown === 4 ? last : hint) * 1000;
  ctx.fx('tick');
}

function reveal(s: Q1State, ctx: RoundCtx) {
  ctx.show();
  const q = s.q!;
  for (const [pid, lock] of Object.entries(s.locks)) s.gained[pid] = ctx.award(pid, q1Points(lock, q.correct, q.falseHint));
  s.stage = 'reveal';
  s.deadline = null;
  ctx.fx('reveal');
}

/** A hint that is already on the screen, or null. */
function shownHint(s: Q1State, hint: unknown): number | null {
  return Number.isInteger(hint) && (hint as number) >= 0 && (hint as number) < s.shown ? (hint as number) : null;
}

export const q1: RoundModule<Q1State, Q1Opts> = {
  kind: 'q1',
  create(ctx, opts) {
    const s: Q1State = { deadline: null, done: false, stage: 'hints', count: opts.count, index: 0, q: null, shown: 1, locks: {}, gained: {} };
    nextQuestion(s, ctx);
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    if (s.stage !== 'hints' || !playerIds(ctx).includes(pid)) return;
    // The answer is final, its value fixed by the hints shown so far. The false hint stays open until the reveal.
    if (a.type === 'falseHint' && pid in s.locks) { s.locks[pid].falseHint = shownHint(s, a.hint); return; }
    if (a.type !== 'q1' || pid in s.locks || !Number.isInteger(a.answer) || a.answer < 0 || a.answer > 3) return;
    // Locked in while the next hint was still on its way to this phone: the hints it was showing count.
    const claimed = Number.isInteger(a.shown) && a.shown! >= 1 ? a.shown! : s.shown;
    let shown = s.shown;
    while (shown > claimed && mayHaveMissed(ctx, pid, ctx.now() - (s.shownAt?.[shown - 1] ?? 0))) shown--;
    s.locks[pid] = { answer: a.answer, falseHint: shownHint(s, a.falseHint), shown };
    ctx.fx('lock');
    if (!allLocked(s, ctx)) return;
    const latest = s.shownAt?.at(-1) ?? 0;
    // The next hint is prepared already: let it appear, then go on quickly.
    if (latest > ctx.now()) s.deadline = latest + (s.shown < 4 ? C.fastHintSeconds : C.bonusSeconds) * 1000;
    else if (s.shown < 4) showNext(s, ctx);
    else s.deadline = Math.min(s.deadline ?? Infinity, ctx.now() + C.bonusSeconds * 1000);
  },
  onHost(s, a, ctx) {
    if (a.type === 'next') {
      if (s.stage === 'hints') showNext(s, ctx);
      else if (++s.index >= s.count) { s.done = true; s.deadline = null; } else nextQuestion(s, ctx);
    } else if (a.type === 'skip' && s.stage === 'hints') nextQuestion(s, ctx);
  },
  onTimeout(s, ctx) {
    if (s.stage === 'hints') showNext(s, ctx);
  },
  tv(s, ctx) {
    const q = s.q;
    return {
      kind: 'q1', stage: s.stage, index: s.index, count: s.count, category: q?.category,
      hints: q ? q.hints.slice(0, s.stage === 'reveal' ? 4 : s.shown) : [], shown: s.shown,
      value: C.byHintsShown[s.shown - 1] * ctx.multiplier,
      options: q?.options ?? [],
      allLocked: s.stage === 'hints' && allLocked(s, ctx), bonus: C.falseHintBonus * ctx.multiplier,
      locked: Object.entries(s.locks).map(([pid, l]) => ({ pid, shown: l.shown })),
      correct: s.stage === 'reveal' ? q?.correct : null,
      falseHint: s.stage === 'reveal' ? q?.falseHint : null,
      results: s.stage === 'reveal' ? Object.entries(s.locks).map(([pid, l]) => ({ pid, name: ctx.name(pid), answer: l.answer, falseHint: l.falseHint, shown: l.shown, gained: s.gained[pid] ?? 0 })) : [],
    };
  },
  player(s, pid, ctx) {
    const title = `Ein Hinweis ist falsch · ${s.index + 1}/${s.count}`;
    if (!s.q) return { ui: 'wait', title };
    if (s.stage === 'reveal') {
      const g = s.gained[pid];
      const sol = s.q.options[s.q.correct];
      return { ui: 'wait', title, text: g === undefined ? `Lösung: ${sol}` : g > 0 ? `Richtig! +${fmt(g)}${s.locks[pid].falseHint === s.q.falseHint ? ' inklusive Bonus für den falschen Hinweis' : ''}` : `Falsch (${fmt(g)}). Lösung: ${sol}` };
    }
    const l = s.locks[pid];
    return {
      ui: 'q1', title, options: s.q.options, hints: s.q.hints.slice(0, s.shown),
      submitted: l ? { answer: l.answer, falseHint: l.falseHint } : null,
      value: Math.round(C.byHintsShown[s.shown - 1] * ctx.multiplier), bonus: Math.round(C.falseHintBonus * ctx.multiplier), last: s.shown >= 4,
    };
  },
  host(s, ctx) {
    if (!s.q) return { title: 'Ein Hinweis ist falsch', lines: [], buttons: [] };
    const q = s.q;
    return {
      title: `Ein Hinweis ist falsch ${s.index + 1}/${s.count} · ${q.category}`,
      lines: [
        ...q.hints.map((h, i) => `${i < s.shown ? '👁' : '·'} ${i === q.falseHint ? '❌' : '✔︎'} ${h}`),
        `${Object.keys(s.locks).length}/${ctx.players().length} festgelegt`,
      ],
      answer: q.options[q.correct],
      buttons: s.stage === 'hints'
        ? [{ label: s.shown < 4 ? 'Nächster Hinweis' : 'Auflösen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }]
        : [{ label: 'Weiter', action: { type: 'next' }, tone: 'main' }],
    };
  },
  staysOpen: (s) => s.shown < 4,
  upNext: (s) => (s.stage === 'hints' ? s.shown < 4 : s.index + 1 < s.count),
  questionId: (s) => s.q?.id ?? null,
};
