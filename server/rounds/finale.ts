import { SCORING } from '../scoring.ts';
import { LETTERS, type RoundModule, type RoundStateBase, type RoundCtx, fmt, mcOptions, playerIds } from './round.ts';

export interface FinaleState extends RoundStateBase {
  stage: 'wager' | 'answer' | 'judging' | 'reveal';
  q: { id: string; prompt: string; answer: string; note?: string; category: string; options: string[]; correct: number } | null;
  wagers: Record<string, number>;
  answers: Record<string, string>;
  judged: Record<string, boolean>;
  gained: Record<string, number>;
}

const F = SCORING.finale;

function takeQuestion(ctx: RoundCtx): FinaleState['q'] {
  const q = ctx.catalog.take('mc', (q) => q.difficulty === 4) ?? ctx.catalog.take('mc', (q) => q.difficulty >= 3) ?? ctx.catalog.take('mc');
  return q ? { id: q.id, prompt: q.prompt, answer: q.answer, note: q.note, category: q.category, ...mcOptions(q, ctx.random) } : null;
}

function maxWager(ctx: RoundCtx, pid: string) {
  return Math.max(0, ctx.score(pid));
}

function minWager(ctx: RoundCtx, pid: string) {
  return Math.ceil(maxWager(ctx, pid) * F.minWagerShare);
}

function toAnswer(s: FinaleState, ctx: RoundCtx) {
  for (const id of playerIds(ctx)) if (!(id in s.wagers)) s.wagers[id] = minWager(ctx, id);
  s.stage = 'answer';
  s.deadline = ctx.show('question') + F.answerSeconds * 1000;
  ctx.fx('whoosh');
}

function toJudging(s: FinaleState, ctx: RoundCtx) {
  for (const id of playerIds(ctx)) {
    if (!(id in s.wagers)) s.wagers[id] = 0;
    if (!s.answers[id]?.trim()) s.judged[id] = false; // no answer = wrong
    else if (ctx.noHost) s.judged[id] = s.answers[id] === s.q!.answer;
  }
  s.stage = 'judging';
  s.deadline = null;
  maybeReveal(s, ctx);
}

function maybeReveal(s: FinaleState, ctx: RoundCtx) {
  const ids = Object.keys(s.wagers);
  if (!ids.every((id) => id in s.judged)) return;
  ctx.show();
  for (const id of ids) s.gained[id] = ctx.award(id, s.judged[id] ? s.wagers[id] : -s.wagers[id], { raw: true });
  s.stage = 'reveal';
  ctx.fx('fanfare');
}

export const finale: RoundModule<FinaleState, {}> = {
  kind: 'finale',
  create(ctx) {
    const q = takeQuestion(ctx);
    const s: FinaleState = {
      deadline: ctx.now() + F.wagerSeconds * 1000, done: !q, stage: 'wager', q,
      wagers: {}, answers: {}, judged: {}, gained: {},
    };
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    if (!playerIds(ctx).includes(pid)) return;
    if (s.stage === 'wager' && a.type === 'wager') {
      if (!Number.isFinite(a.value)) return;
      s.wagers[pid] = Math.max(minWager(ctx, pid), Math.min(maxWager(ctx, pid), Math.round(a.value)));
      ctx.fx('lock');
      if (playerIds(ctx).every((id) => id in s.wagers)) toAnswer(s, ctx);
    } else if (s.stage === 'answer' && ctx.noHost) {
      if (a.type !== 'choose' || pid in s.answers || !Number.isInteger(a.index) || !s.q!.options[a.index]) return;
      s.answers[pid] = s.q!.options[a.index];
      ctx.fx('lock');
      if (playerIds(ctx).every((id) => s.answers[id]?.trim())) toJudging(s, ctx);
    } else if (s.stage === 'answer' && a.type === 'text' && typeof a.value === 'string') {
      s.answers[pid] = a.value.slice(0, 120);
      if (playerIds(ctx).every((id) => s.answers[id]?.trim())) toJudging(s, ctx);
    }
  },
  onHost(s, a, ctx) {
    if (a.type === 'next') {
      if (s.stage === 'wager') toAnswer(s, ctx);
      else if (s.stage === 'answer') toJudging(s, ctx);
      else if (s.stage === 'reveal') { s.done = true; s.deadline = null; }
    } else if (a.type === 'judge' && s.stage === 'judging' && a.pid && a.pid in s.wagers) {
      s.judged[a.pid] = a.correct;
      maybeReveal(s, ctx);
    } else if (a.type === 'skip' && s.stage !== 'reveal') {
      const q = takeQuestion(ctx);
      if (q) s.q = q;
      s.answers = {};
      s.judged = {};
      if (s.stage !== 'wager') { s.stage = 'answer'; s.deadline = ctx.show('question') + F.answerSeconds * 1000; }
    }
  },
  onTimeout(s, ctx) {
    if (s.stage === 'wager') toAnswer(s, ctx);
    else if (s.stage === 'answer') toJudging(s, ctx);
  },
  tv(s, ctx) {
    const order = [...ctx.ranking()].reverse().map((p) => p.id).filter((id) => id in s.wagers);
    return {
      kind: 'finale', stage: s.stage, category: s.q?.category,
      prompt: s.stage === 'wager' ? null : s.q?.prompt,
      options: ctx.noHost && s.stage === 'answer' ? s.q?.options : null,
      wagered: Object.keys(s.wagers), answered: Object.keys(s.answers).filter((id) => s.answers[id]?.trim()),
      answer: s.stage === 'reveal' ? s.q?.answer : null,
      results: s.stage === 'reveal' ? order.map((pid) => ({ pid, name: ctx.name(pid), text: s.answers[pid] ?? '—', wager: s.wagers[pid], correct: s.judged[pid], gained: s.gained[pid] })) : [],
    };
  },
  player(s, pid, ctx) {
    const title = 'Alles oder nichts';
    if (!s.q) return { ui: 'wait', title };
    if (s.stage === 'wager') {
      const min = minWager(ctx, pid);
      const rule = min > 0 ? ` Mindestens ${fmt(min)}, ein Drittel deiner Punkte. Das gilt auch, wenn du nichts auswählst.` : '';
      return { ui: 'wager', title, text: `Kategorie: ${s.q.category}. Wie viel setzt du?${rule}`, min, max: maxWager(ctx, pid), untouched: min, submitted: s.wagers[pid] ?? null };
    }
    if (s.stage === 'answer' && ctx.noHost) {
      const picked = pid in s.answers ? s.q.options.indexOf(s.answers[pid]) : null;
      return { ui: 'choice', title, prompt: s.q.prompt, options: s.q.options.map((o, i) => ({ label: `${LETTERS[i]}  ${o}` })), selected: picked, locked: picked !== null };
    }
    if (s.stage === 'answer') return { ui: 'text', title, prompt: s.q.prompt, submitted: s.answers[pid] ?? null };
    if (s.stage === 'judging') return { ui: 'wait', title, text: 'Der Quizmaster prüft die Antworten …' };
    const g = s.gained[pid] ?? 0;
    return { ui: 'wait', title, text: `${s.judged[pid] ? `Richtig! +${fmt(g)}` : `Falsch (${fmt(g)})`}. Lösung: ${s.q.answer}` };
  },
  host(s, ctx) {
    if (!s.q) return { title: 'Finale', lines: ['Keine Frage verfügbar'], buttons: [] };
    const lines = [`Kategorie: ${s.q.category}`, s.q.prompt];
    if (s.q.note) lines.push(`ℹ️ ${s.q.note}`);
    if (s.stage === 'wager') {
      lines.push(`${Object.keys(s.wagers).length}/${ctx.players().length} Einsätze`);
      return { title: 'Finale · Einsätze', lines, answer: s.q.answer, buttons: [{ label: 'Einsätze schließen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }] };
    }
    if (s.stage === 'answer') {
      lines.push(`${Object.values(s.answers).filter((a) => a.trim()).length}/${ctx.players().length} Antworten`);
      return { title: 'Finale · Antworten', lines, answer: s.q.answer, buttons: [{ label: 'Antworten schließen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }] };
    }
    if (s.stage === 'judging') {
      const buttons = Object.keys(s.wagers).filter((id) => !(id in s.judged)).flatMap((id) => [
        { label: `✓ ${ctx.name(id)}: „${s.answers[id]}“`, action: { type: 'judge' as const, pid: id, correct: true }, tone: 'good' as const },
        { label: `✗ ${ctx.name(id)}`, action: { type: 'judge' as const, pid: id, correct: false }, tone: 'bad' as const },
      ]);
      return { title: 'Finale · Bewerten', lines, answer: s.q.answer, buttons };
    }
    return { title: 'Finale', lines, answer: s.q.answer, buttons: [{ label: 'Zur Siegerehrung', action: { type: 'next' }, tone: 'main' }] };
  },
  questionId: (s) => s.q?.id ?? null,
};
