import { SCORING, estimatePoints } from '../scoring.ts';
import { type RoundModule, type RoundStateBase, type RoundCtx, fmt, playerIds } from './round.ts';

/** Four digits in one piece: most of these numbers are years. */
const exact = (n: number) => n.toLocaleString('de-AT', { useGrouping: 'min2' as unknown as boolean });

export interface EstimateOpts { count: number; participants?: string[] }

export interface EstimateState extends RoundStateBase {
  stage: 'question' | 'reveal';
  count: number;
  index: number;
  participants: string[] | null; // null = everyone (tiebreak uses a subset)
  q: { id: string; prompt: string; answer: number; unit: string; category: string } | null;
  guesses: Record<string, number>;
  gained: Record<string, number>;
}

function eligible(s: EstimateState, ctx: RoundCtx): string[] {
  const all = playerIds(ctx);
  return s.participants ? all.filter((id) => s.participants!.includes(id)) : all;
}

function nextQuestion(s: EstimateState, ctx: RoundCtx) {
  const q = ctx.catalog.take('estimate');
  if (!q) { s.done = true; s.deadline = null; return; }
  s.q = { id: q.id, prompt: q.prompt, answer: q.answer, unit: q.unit, category: q.category };
  s.guesses = {};
  s.gained = {};
  s.stage = 'question';
  s.deadline = ctx.show('question') + SCORING.estimate.seconds * 1000;
  ctx.fx('whoosh');
}

function reveal(s: EstimateState, ctx: RoundCtx) {
  if (!s.q) return;
  ctx.show();
  const pts = estimatePoints(s.q.answer, s.guesses);
  for (const [pid, p] of Object.entries(pts)) s.gained[pid] = ctx.award(pid, p);
  for (const [pid, g] of Object.entries(s.guesses)) ctx.guessed(pid, g, s.q.answer, s.q.unit);
  s.stage = 'reveal';
  s.deadline = null; // host moves on after everyone has seen the ranking
  ctx.fx('reveal');
}

function ranked(s: EstimateState) {
  const answer = s.q?.answer ?? 0;
  return Object.entries(s.guesses)
    .map(([pid, guess]) => ({ pid, guess, gained: s.gained[pid] ?? 0, distance: Math.abs(guess - answer) }))
    .sort((a, b) => a.distance - b.distance);
}

export const estimate: RoundModule<EstimateState, EstimateOpts> = {
  kind: 'estimate',
  create(ctx, opts) {
    const s: EstimateState = { deadline: null, done: false, stage: 'question', count: opts.count, index: 0, participants: opts.participants ?? null, q: null, guesses: {}, gained: {} };
    nextQuestion(s, ctx);
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    if (s.stage !== 'question' || a.type !== 'number' || !Number.isFinite(a.value)) return;
    if (!eligible(s, ctx).includes(pid)) return;
    s.guesses[pid] = a.value; // may be changed until the reveal
    if (eligible(s, ctx).every((id) => id in s.guesses)) reveal(s, ctx);
  },
  onHost(s, a, ctx) {
    if (a.type === 'next') {
      if (s.stage === 'question') reveal(s, ctx);
      else if (++s.index >= s.count) { s.done = true; s.deadline = null; } else nextQuestion(s, ctx);
    } else if (a.type === 'skip' && s.stage === 'question') nextQuestion(s, ctx);
  },
  onTimeout(s, ctx) {
    if (s.stage === 'question') reveal(s, ctx);
  },
  tv(s) {
    return {
      kind: 'estimate', stage: s.stage, index: s.index, count: s.count, tiebreak: !!s.participants,
      prompt: s.q?.prompt, unit: s.q?.unit, category: s.q?.category,
      answered: Object.keys(s.guesses),
      answer: s.stage === 'reveal' ? s.q?.answer : null,
      ranking: s.stage === 'reveal' ? ranked(s) : [],
    };
  },
  player(s, pid, ctx) {
    const title = s.participants ? 'Stechen!' : `Näher dran · ${s.index + 1}/${s.count}`;
    if (!s.q) return { ui: 'wait', title };
    if (!eligible(s, ctx).includes(pid)) return { ui: 'wait', title, text: 'Zuschauen – hier wird gestochen.' };
    if (s.stage === 'question') return { ui: 'number', title, prompt: s.q.prompt, unit: s.q.unit, submitted: s.guesses[pid] ?? null };
    const g = s.guesses[pid];
    const text = `Lösung: ${exact(s.q.answer)} ${s.q.unit}`.trim() + (g === undefined ? ' · keine Schätzung' : ` · deine Schätzung: ${exact(g)}${s.gained[pid] ? ` · +${fmt(s.gained[pid])}` : ''}`);
    return { ui: 'wait', title, text };
  },
  host(s, ctx) {
    if (!s.q) return { title: 'Näher dran', lines: [], buttons: [] };
    return {
      title: `${s.participants ? 'Stechen' : 'Näher dran'} ${s.index + 1}/${s.count}`,
      lines: [s.q.prompt, `${Object.keys(s.guesses).length}/${eligible(s, ctx).length} Schätzungen`],
      answer: `${exact(s.q.answer)} ${s.q.unit}`,
      buttons: s.stage === 'question'
        ? [{ label: 'Auflösen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }]
        : [{ label: 'Weiter', action: { type: 'next' }, tone: 'main' }],
    };
  },
  upNext: (s) => s.stage === 'reveal' && s.index + 1 < s.count,
  questionId: (s) => s.q?.id ?? null,
};
