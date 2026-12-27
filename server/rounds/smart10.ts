import { SCORING } from '../scoring.ts';
import { type RoundModule, type RoundStateBase, type RoundCtx, fmt, playerIds, shuffle } from './round.ts';

export interface Smart10Opts { count: number }

type Answer = boolean | string | number;
type Status = 'in' | 'passed' | 'out';

export interface Smart10State extends RoundStateBase {
  stage: 'turn' | 'turn-reveal' | 'question-end';
  count: number;
  index: number;
  q: { id: string; prompt: string; answerKind: 'bool' | 'choice' | 'number'; choices: string[]; items: { label: string; answer: Answer }[]; category: string } | null;
  open: boolean[];
  itemBy: Record<number, { pid: string; correct: boolean }>;
  order: string[];
  status: Record<string, Status>;
  chips: Record<string, number>;
  turn: string | null;
  last: { pid: string; item: number; given: Answer; correct: boolean } | null;
  banked: Record<string, number>;
  baseOrder: string[];
}

const TURN_REVEAL_MS = 3500;

export function smart10Correct(expected: Answer, given: Answer): boolean {
  if (typeof expected === 'number') return Number(given) === expected;
  if (typeof expected === 'string') return String(given).trim().toLowerCase() === expected.trim().toLowerCase();
  return given === expected;
}

export function answerLabel(a: Answer): string {
  return typeof a === 'boolean' ? (a ? 'Ja' : 'Nein') : typeof a === 'number' ? fmt(a) : a;
}

/** Turns per player and question. The fields are cut to a multiple of the players, so everybody gets the same number. */
function turnsEach(fields: number, players: number): number {
  return Math.max(1, Math.floor(fields / Math.max(1, players)));
}

const turnsTaken = (s: Smart10State, pid: string) => Object.values(s.itemBy).filter((b) => b.pid === pid).length;

function nextQuestion(s: Smart10State, ctx: RoundCtx) {
  const q = ctx.catalog.take('smart10');
  if (!q) { s.done = true; s.deadline = null; return; }
  const ids = playerIds(ctx);
  const fields = Math.min(q.items.length, turnsEach(q.items.length, ids.length) * Math.max(1, ids.length));
  s.q = { id: q.id, prompt: q.prompt, answerKind: q.answerKind, choices: q.choices ?? [], items: shuffle(q.items, ctx.random).slice(0, fields), category: q.category };
  s.open = s.q.items.map(() => false);
  s.itemBy = {};
  // Rotate the starting player each question; base order starts with last place (catch-up).
  const base = s.baseOrder.filter((id) => ids.includes(id)).concat(ids.filter((id) => !s.baseOrder.includes(id)));
  // With more players than fields, those who had no turn come first next time.
  const step = base.length > fields ? fields : 1;
  const shift = base.length ? (s.index * step) % base.length : 0;
  s.order = [...base.slice(shift), ...base.slice(0, shift)];
  s.status = Object.fromEntries(s.order.map((id) => [id, 'in' as Status]));
  s.chips = Object.fromEntries(s.order.map((id) => [id, 0]));
  s.banked = {};
  s.last = null;
  s.turn = null;
  ctx.fx('whoosh');
  nextTurn(s, ctx, true);
}

function nextTurn(s: Smart10State, ctx: RoundCtx, first = false) {
  const n = s.order.length;
  if (n === 0 || s.open.every(Boolean)) return endQuestion(s, ctx);
  const startIdx = first || !s.turn ? 0 : s.order.indexOf(s.turn) + 1;
  for (let k = 0; k < n; k++) {
    const pid = s.order[(startIdx + k) % n];
    if (s.status[pid] === 'in') {
      s.turn = pid;
      s.stage = 'turn';
      s.deadline = (first ? ctx.show('question') : ctx.now()) + SCORING.smart10.turnSeconds * 1000;
      return;
    }
  }
  endQuestion(s, ctx);
}

function endQuestion(s: Smart10State, ctx: RoundCtx) {
  ctx.show();
  for (const pid of s.order) {
    if (s.status[pid] !== 'out' && s.chips[pid] > 0) s.banked[pid] = ctx.award(pid, s.chips[pid] * SCORING.smart10.chip);
  }
  s.stage = 'question-end';
  s.turn = null;
  s.deadline = null;
  ctx.fx('reveal');
}

function pass(s: Smart10State, ctx: RoundCtx) {
  if (!s.turn) return;
  s.status[s.turn] = 'passed';
  nextTurn(s, ctx);
}

export const smart10: RoundModule<Smart10State, Smart10Opts> = {
  kind: 'smart10',
  create(ctx, opts) {
    const s: Smart10State = {
      deadline: null, done: false, stage: 'turn', count: opts.count, index: 0, q: null, open: [], itemBy: {},
      order: [], status: {}, chips: {}, turn: null, last: null, banked: {},
      baseOrder: [...ctx.ranking()].reverse().map((p) => p.id),
    };
    nextQuestion(s, ctx);
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    if (s.stage !== 'turn' || pid !== s.turn || !s.q) return;
    if (a.type === 'pass') { pass(s, ctx); return; }
    if (a.type !== 'smart10' || s.open[a.item] !== false) return;
    const correct = smart10Correct(s.q.items[a.item].answer, a.answer);
    s.open[a.item] = true;
    s.itemBy[a.item] = { pid, correct };
    s.last = { pid, item: a.item, given: a.answer, correct };
    if (correct) {
      s.chips[pid]++;
      // All turns used: the chips are safe. Turns of players who are out go to nobody.
      if (turnsTaken(s, pid) >= turnsEach(s.open.length, s.order.length)) s.status[pid] = 'passed';
    } else { s.chips[pid] = 0; s.status[pid] = 'out'; }
    ctx.fx(correct ? 'correct' : 'wrong');
    s.stage = 'turn-reveal';
    s.deadline = ctx.show() + TURN_REVEAL_MS;
  },
  onHost(s, a, ctx) {
    if (a.type === 'next') {
      if (s.stage === 'turn') pass(s, ctx);
      else if (s.stage === 'turn-reveal') nextTurn(s, ctx);
      else if (++s.index >= s.count) { s.done = true; s.deadline = null; } else nextQuestion(s, ctx);
    } else if (a.type === 'skip' && s.stage !== 'question-end') {
      nextQuestion(s, ctx); // chips of the skipped question are lost for everyone
    }
  },
  onTimeout(s, ctx) {
    if (s.stage === 'turn') pass(s, ctx);
    else if (s.stage === 'turn-reveal') nextTurn(s, ctx);
  },
  tv(s, ctx) {
    const q = s.q;
    const showAll = s.stage === 'question-end';
    return {
      kind: 'smart10', stage: s.stage, index: s.index, count: s.count,
      prompt: q?.prompt, category: q?.category, answerKind: q?.answerKind,
      items: q ? q.items.map((it, i) => ({
        label: it.label, open: s.open[i], answer: s.open[i] || showAll ? answerLabel(it.answer) : null,
        by: s.itemBy[i] ? { pid: s.itemBy[i].pid, correct: s.itemBy[i].correct } : null,
      })) : [],
      turn: s.turn, order: s.order.map((pid) => ({ pid, name: ctx.name(pid), status: s.status[pid], chips: s.chips[pid], banked: s.banked[pid] ?? 0 })),
      last: s.last ? { ...s.last, given: answerLabel(s.last.given), name: ctx.name(s.last.pid) } : null,
    };
  },
  player(s, pid, ctx) {
    const title = `Zehn auf einen Streich · ${s.index + 1}/${s.count}`;
    if (!s.q) return { ui: 'wait', title };
    if (s.stage === 'question-end') {
      return { ui: 'wait', title, text: s.banked[pid] ? `Gesichert: +${fmt(s.banked[pid])}` : s.status[pid] === 'out' ? 'Diesmal leider raus.' : 'Keine Chips gesichert.' };
    }
    const st = s.status[pid];
    const each = turnsEach(s.open.length, s.order.length);
    const chips = s.chips[pid] ?? 0;
    const status = st === 'out' ? 'Raus für diese Frage' : st === 'passed' ? `Fertig – ${chips} ${chips === 1 ? 'Chip' : 'Chips'} sicher`
      : each === 1 ? '' : s.stage === 'turn' && s.turn === pid ? `Zug ${turnsTaken(s, pid) + 1} von ${each}` : `Noch ${each - turnsTaken(s, pid)} ${each - turnsTaken(s, pid) === 1 ? 'Zug' : 'Züge'} für dich`;
    return {
      ui: 'smart10', title, prompt: s.q.prompt, answerKind: s.q.answerKind, choices: s.q.choices,
      items: s.q.items.map((it, i) => ({ label: it.label, open: s.open[i] })),
      myTurn: s.stage === 'turn' && s.turn === pid, chips: s.chips[pid] ?? 0, status, canPass: s.stage === 'turn' && s.turn === pid,
    };
  },
  host(s, ctx) {
    if (!s.q) return { title: 'Zehn auf einen Streich', lines: [], buttons: [] };
    const lines = [s.q.prompt, ...s.q.items.map((it, i) => `${s.open[i] ? '✔︎' : '·'} ${it.label}: ${answerLabel(it.answer)}`)];
    const buttons = s.stage === 'question-end'
      ? [{ label: s.index + 1 >= s.count ? 'Runde beenden' : 'Nächste Frage', action: { type: 'next' as const }, tone: 'main' as const }]
      : [
        { label: s.stage === 'turn' ? `${ctx.name(s.turn ?? '')} passen lassen` : 'Weiter', action: { type: 'next' as const } },
        { label: 'Frage ersetzen', action: { type: 'skip' as const } },
      ];
    return { title: `Zehn auf einen Streich ${s.index + 1}/${s.count}`, lines, buttons };
  },
  onTurn(s) {
    if (s.stage === 'turn' && s.turn) return { pid: s.turn, you: 'Wähl ein Feld', others: 'wählt ein Feld' };
    if (s.stage === 'turn-reveal' && s.last) return { pid: s.last.pid, you: s.last.correct ? 'Richtig!' : 'Leider falsch', others: s.last.correct ? 'lag richtig' : 'lag falsch', over: true };
    return null;
  },
  upNext: (s) => s.stage === 'question-end' && s.index + 1 < s.count,
  turn: (s) => s.open.filter(Boolean).length + Object.values(s.status).filter((x) => x === 'passed').length,
  questionId: (s) => s.q?.id ?? null,
};
