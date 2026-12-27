import type { Stakes } from '../../shared/types.ts';
import { SCORING, millionBank, millionSafeAmount } from '../scoring.ts';
import { deviceTime } from '../fairness.ts';
import { type RoundModule, type RoundStateBase, type RoundCtx, LETTERS, fmt, mcOptions, playerIds, shuffle } from './round.ts';

export interface MillionOpts { seats: number | 'all' }

interface LadderQ { id: string; prompt: string; options: string[]; correct: number; category: string }

export interface MillionState extends RoundStateBase {
  stage: 'fastest' | 'fastest-reveal' | 'question' | 'audience' | 'phone' | 'locked' | 'reveal' | 'seat-result';
  seatsTotal: number;
  seatsPlayed: number;
  sat: string[]; // players who already had the hot seat in this round
  // fastest finger
  ff: { id: string; prompt: string; items: string[]; shown: number[] } | null; // shown[i] = index into items (items = correct order)
  ffAnswers: Record<string, { order: number[]; ms: number }>;
  hot: string | null;
  // ladder
  level: number; // number of correctly answered questions
  q: LadderQ | null;
  removed: number[];
  jokers: { fifty: boolean; audience: boolean; phone: boolean }; // true = still available
  audience: Record<string, number>;
  friend: string | null;
  friendAnswer: number | null;
  lockedChoice: number | null;
  lockedAt?: number;
  playAlong: Record<string, number>;
  playAlongGained: Record<string, number>;
  outcome: { pid: string; amount: number; reason: 'won' | 'wrong' | 'quit' } | null;
}

const M = SCORING.million;

function eligibleForSeat(s: MillionState, ctx: RoundCtx) {
  return playerIds(ctx).filter((id) => !s.sat.includes(id));
}

function startFastest(s: MillionState, ctx: RoundCtx) {
  const q = ctx.catalog.take('order');
  s.hot = null;
  s.outcome = null;
  s.ffAnswers = {};
  const ids = eligibleForSeat(s, ctx);
  if (!q || ids.length <= 1) {
    // Nothing to sort or only one candidate left: seat them directly.
    s.ff = null;
    if (ids.length === 0) { s.done = true; s.deadline = null; return; }
    seat(s, ids[Math.floor(ctx.random() * ids.length)], ctx);
    return;
  }
  s.ff = { id: q.id, prompt: q.prompt, items: q.items, shown: shuffle([0, 1, 2, 3], ctx.random) };
  s.stage = 'fastest';
  s.deadline = ctx.show('question') + M.fastestSeconds * 1000;
  ctx.fx('whoosh');
}

function ffCorrect(s: MillionState, order: number[]) {
  // order = indices into `shown` as submitted; correct if mapped back it is 0,1,2,3
  return order.length === 4 && order.every((shownIdx, pos) => s.ff!.shown[shownIdx] === pos);
}
function ffPositionsRight(s: MillionState, order: number[]) {
  return order.filter((shownIdx, pos) => s.ff!.shown[shownIdx] === pos).length;
}

function ffRanking(s: MillionState) {
  return Object.entries(s.ffAnswers)
    .map(([pid, a]) => ({ pid, ms: a.ms, correct: ffCorrect(s, a.order), right: ffPositionsRight(s, a.order) }))
    .sort((a, b) => Number(b.correct) - Number(a.correct) || b.right - a.right || a.ms - b.ms);
}

function finishFastest(s: MillionState, ctx: RoundCtx) {
  const ranking = ffRanking(s);
  const candidates = eligibleForSeat(s, ctx);
  s.hot = ranking[0]?.pid ?? candidates[Math.floor(ctx.random() * candidates.length)] ?? null;
  s.stage = 'fastest-reveal';
  s.deadline = null;
  ctx.show();
  ctx.fx('fanfare');
}

function seat(s: MillionState, pid: string, ctx: RoundCtx) {
  s.hot = pid;
  s.sat.push(pid);
  s.level = 0;
  s.jokers = { fifty: true, audience: true, phone: true };
  nextLadderQuestion(s, ctx);
}

/** (Back) to the hot seat's decision; without a host it is timed so the game can't get stuck. */
function toQuestion(s: MillionState, ctx: RoundCtx, at = ctx.now()) {
  s.stage = 'question';
  s.deadline = ctx.noHost ? at + SCORING.noHost.hotSeatSeconds * 1000 : null;
}

function nextLadderQuestion(s: MillionState, ctx: RoundCtx) {
  const d = M.difficultyByLevel[s.level];
  const q = ctx.catalog.take('mc', (q) => q.difficulty === d) ?? ctx.catalog.take('mc');
  if (!q) { endSeat(s, 'quit', ctx); return; }
  const { options, correct } = mcOptions(q, ctx.random);
  s.q = { id: q.id, prompt: q.prompt, options, correct, category: q.category };
  s.removed = [];
  s.audience = {};
  s.friend = null;
  s.friendAnswer = null;
  s.lockedChoice = null;
  s.playAlong = {};
  s.playAlongGained = {};
  toQuestion(s, ctx, ctx.show('question'));
  ctx.fx('whoosh');
}

function endSeat(s: MillionState, reason: 'won' | 'wrong' | 'quit', ctx: RoundCtx) {
  ctx.show();
  const pid = s.hot!;
  const base = reason === 'won' ? M.ladder[M.ladder.length - 1] : reason === 'quit' ? millionBank(s.level) : millionSafeAmount(s.level);
  const amount = base ? ctx.award(pid, base) : 0;
  s.outcome = { pid, amount, reason };
  s.seatsPlayed++;
  s.stage = 'seat-result';
  s.deadline = null;
  ctx.fx(reason === 'wrong' ? 'wrong' : 'fanfare');
}

function revealLadder(s: MillionState, ctx: RoundCtx) {
  ctx.show();
  const q = s.q!;
  for (const [pid, choice] of Object.entries(s.playAlong)) {
    if (choice === q.correct) s.playAlongGained[pid] = ctx.award(pid, ctx.points.playAlong);
  }
  s.stage = 'reveal';
  s.deadline = null;
  if (s.lockedChoice === q.correct) { s.level++; ctx.fx(M.safeLevels.includes(s.level) ? 'fanfare' : 'correct'); } else ctx.fx('wrong');
}

function others(s: MillionState, ctx: RoundCtx) {
  return playerIds(ctx).filter((id) => id !== s.hot);
}

function audienceResult(s: MillionState): number[] {
  const counts = [0, 0, 0, 0];
  for (const c of Object.values(s.audience)) counts[c]++;
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((c) => (total ? Math.round((c / total) * 100) : 0));
}

/** What the hot seat leaves with, as paid out. */
function stakes(s: MillionState, ctx: RoundCtx): Stakes {
  const pay = (base: number) => Math.round(base * ctx.multiplier);
  return { right: pay(millionBank(Math.min(s.level + 1, M.ladder.length))), quit: pay(millionBank(s.level)), wrong: pay(millionSafeAmount(s.level)) };
}

/** Joker results per answer, e.g. "👥 62 %", one per line, shown right on the options. */
function jokerNotes(s: MillionState, ctx: RoundCtx): string[] {
  const votes = s.stage !== 'audience' && Object.keys(s.audience).length ? audienceResult(s) : null;
  return [0, 1, 2, 3].map((i) => [
    votes && !s.removed.includes(i) && `👥 ${votes[i]} %`,
    s.friendAnswer === i && `📞 ${ctx.name(s.friend!)}`,
  ].filter(Boolean).join('\n'));
}

/** Ladder index of the question on screen: a right answer has already moved `level` up. */
const onScreen = (s: MillionState) => (s.stage === 'reveal' && s.lockedChoice === s.q!.correct ? s.level - 1 : s.level);

function optionsFor(s: MillionState) {
  return s.q!.options.map((label, i) => ({ label: `${LETTERS[i]}  ${label}`, disabled: s.removed.includes(i) }));
}

export const million: RoundModule<MillionState, MillionOpts> = {
  kind: 'million',
  create(ctx, opts) {
    const n = playerIds(ctx).length;
    const s: MillionState = {
      deadline: null, done: false, stage: 'fastest', seatsTotal: opts.seats === 'all' ? n : Math.min(opts.seats, n), seatsPlayed: 0, sat: [],
      ff: null, ffAnswers: {}, hot: null, level: 0, q: null, removed: [],
      jokers: { fifty: true, audience: true, phone: true }, audience: {}, friend: null, friendAnswer: null, lockedChoice: null,
      playAlong: {}, playAlongGained: {}, outcome: null,
    };
    if (s.seatsTotal === 0) s.done = true; else startFastest(s, ctx);
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    const isHot = pid === s.hot;
    if (s.stage === 'fastest' && a.type === 'order' && eligibleForSeat(s, ctx).includes(pid) && !(pid in s.ffAnswers)) {
      if (!Array.isArray(a.order) || a.order.length !== 4 || [...a.order].sort().join() !== '0,1,2,3' || !a.order.every(Number.isInteger)) return;
      const total = M.fastestSeconds * 1000;
      const elapsed = Math.min(total, total - ((s.deadline ?? 0) - ctx.now())); // from the deadline, because a pause moves it
      s.ffAnswers[pid] = { order: a.order, ms: deviceTime(ctx, pid, elapsed, a.reaction) };
      ctx.fx('lock');
      if (eligibleForSeat(s, ctx).every((id) => id in s.ffAnswers)) finishFastest(s, ctx);
      return;
    }
    if (s.stage === 'question' && isHot) {
      if (a.type === 'lock' && a.index >= 0 && a.index < 4 && !s.removed.includes(a.index)) {
        s.lockedChoice = a.index;
        s.lockedAt = ctx.now();
        s.stage = 'locked';
        s.deadline = null;
        ctx.fx('lock');
      } else if (a.type === 'quit') {
        endSeat(s, 'quit', ctx);
      } else if (a.type === 'joker' && s.jokers[a.joker]) {
        if (a.joker === 'fifty') {
          s.jokers.fifty = false;
          const wrong = shuffle([0, 1, 2, 3].filter((i) => i !== s.q!.correct), ctx.random);
          s.removed = wrong.slice(0, 2);
          ctx.fx('reveal');
        } else if (a.joker === 'audience') {
          if (others(s, ctx).length === 0) return;
          s.jokers.audience = false;
          s.stage = 'audience';
          s.audience = {};
          s.deadline = ctx.now() + M.audienceSeconds * 1000;
        } else if (a.joker === 'phone' && a.friend && others(s, ctx).includes(a.friend)) {
          s.jokers.phone = false;
          s.stage = 'phone';
          s.friend = a.friend;
          s.friendAnswer = null;
          s.deadline = ctx.now() + M.phoneSeconds * 1000;
        }
      }
      return;
    }
    if (!isHot && a.type === 'choose' && a.index >= 0 && a.index < 4 && !s.removed.includes(a.index)) {
      if (s.stage === 'audience') {
        s.audience[pid] = a.index;
        if (others(s, ctx).every((id) => id in s.audience)) toQuestion(s, ctx);
      } else if (s.stage === 'phone' && pid === s.friend) {
        s.friendAnswer = a.index;
        toQuestion(s, ctx);
      } else if (s.stage === 'question' || s.stage === 'phone' || (s.stage === 'locked' && ctx.now() - (s.lockedAt ?? 0) < Math.max(ctx.lag(pid), ctx.outage(pid)))) {
        // play along: secret tip, changeable until the hot seat locks in (tips already on their way still count)
        s.playAlong[pid] = a.index;
      }
    }
  },
  onHost(s, a, ctx) {
    if (a.type === 'next') {
      if (s.stage === 'fastest') finishFastest(s, ctx);
      else if (s.stage === 'fastest-reveal') { if (s.hot) seat(s, s.hot, ctx); }
      else if (s.stage === 'audience' || s.stage === 'phone') toQuestion(s, ctx);
      else if (s.stage === 'locked') revealLadder(s, ctx);
      else if (s.stage === 'reveal') {
        if (s.lockedChoice !== s.q!.correct) endSeat(s, 'wrong', ctx);
        else if (s.level >= M.ladder.length) endSeat(s, 'won', ctx);
        else nextLadderQuestion(s, ctx);
      } else if (s.stage === 'seat-result') {
        if (s.seatsPlayed >= s.seatsTotal) { s.done = true; s.deadline = null; } else startFastest(s, ctx);
      }
    } else if (a.type === 'skip') {
      if (s.stage === 'fastest') startFastest(s, ctx);
      else if (['question', 'audience', 'phone', 'locked'].includes(s.stage)) nextLadderQuestion(s, ctx);
    }
  },
  onTimeout(s, ctx) {
    if (s.stage === 'fastest') finishFastest(s, ctx);
    else if (s.stage === 'audience' || s.stage === 'phone') toQuestion(s, ctx);
    else if (s.stage === 'question') endSeat(s, 'quit', ctx); // time is up: leave with the bank
  },
  tv(s, ctx) {
    const ranking = s.stage === 'fastest-reveal' ? ffRanking(s).map((r) => ({ ...r, name: ctx.name(r.pid) })) : [];
    return {
      kind: 'million', stage: s.stage, seat: s.seatsPlayed + 1, seatsTotal: s.seatsTotal,
      ff: s.ff ? { prompt: s.ff.prompt, shown: s.ff.shown.map((i) => s.ff!.items[i]), solution: s.stage === 'fastest-reveal' ? s.ff.items : null } : null,
      ffAnswered: Object.keys(s.ffAnswers), ffRanking: ranking,
      hot: s.hot, level: s.level,
      ladder: M.ladder.map((v) => Math.round(v * ctx.multiplier)), safeLevels: M.safeLevels,
      prompt: s.q?.prompt ?? null, category: s.q?.category ?? null,
      options: s.q?.options ?? [], removed: s.removed,
      lockedChoice: s.lockedChoice,
      correct: s.stage === 'reveal' ? s.q?.correct : null,
      jokers: s.jokers,
      audience: s.stage === 'audience' ? { voted: Object.keys(s.audience).length, of: others(s, ctx).length } : null,
      notes: jokerNotes(s, ctx), friend: s.friend ? ctx.name(s.friend) : null,
      stakes: stakes(s, ctx),
      playAlongCount: Object.keys(s.playAlong).length,
      playAlongRight: s.stage === 'reveal' ? Object.keys(s.playAlongGained) : [],
      outcome: s.outcome,
    };
  },
  player(s, pid, ctx) {
    const title = 'Die Million';
    if (s.stage === 'fastest') {
      if (!eligibleForSeat(s, ctx).includes(pid)) return { ui: 'wait', title: 'Auswahlfrage', text: 'Du warst schon auf dem heißen Stuhl – zuschauen!' };
      return { ui: 'order', title: 'Auswahlfrage – schnell!', prompt: s.ff!.prompt, items: s.ff!.shown.map((i) => s.ff!.items[i]), submitted: pid in s.ffAnswers };
    }
    if (s.stage === 'fastest-reveal') return { ui: 'wait', title: 'Auswahlfrage', text: s.hot === pid ? '🔥 Du kommst auf den heißen Stuhl!' : `${s.hot ? ctx.name(s.hot) : '—'} kommt auf den heißen Stuhl.` };
    if (s.stage === 'seat-result') {
      const o = s.outcome!;
      return { ui: 'wait', title, text: `${ctx.name(o.pid)} geht mit ${fmt(o.amount)} Punkten nach Hause.` };
    }
    const q = s.q!;
    const levelLabel = `Frage ${onScreen(s) + 1}/15 · um ${fmt(Math.round(M.ladder[onScreen(s)] * ctx.multiplier))}`;
    if (pid === s.hot) {
      const busy = s.stage === 'audience' ? 'Das Publikum stimmt ab …' : s.stage === 'phone' ? `${ctx.name(s.friend!)} überlegt …` : s.stage === 'reveal' ? (s.lockedChoice === q.correct ? 'Richtig! 🎉' : 'Leider falsch …') : undefined;
      return {
        ui: 'hotseat', title: levelLabel, prompt: q.prompt, options: optionsFor(s).map((o, i) => ({ ...o, note: jokerNotes(s, ctx)[i] })), jokers: s.jokers,
        friends: others(s, ctx).map((id) => ({ id, name: ctx.name(id) })),
        locked: s.lockedChoice, stakes: stakes(s, ctx), busy,
      };
    }
    if (s.stage === 'phone' && pid === s.friend) {
      return { ui: 'choice', title: `📞 ${ctx.name(s.hot!)} ruft an!`, prompt: q.prompt, options: optionsFor(s), selected: null, locked: false, hint: 'Dein Tipp wird angezeigt.' };
    }
    if (s.stage === 'audience' && !(pid in s.audience)) {
      return { ui: 'choice', title: '👥 Publikumsjoker', prompt: q.prompt, options: optionsFor(s), selected: null, locked: false, hint: 'Stimm ab – was ist richtig?' };
    }
    if (s.stage === 'reveal') {
      const mine = s.playAlong[pid];
      const text = mine === undefined ? `Lösung: ${q.options[q.correct]}` : mine === q.correct ? `Mitgeraten: richtig! +${fmt(s.playAlongGained[pid] ?? 0)}` : `Mitgeraten: falsch. Lösung: ${q.options[q.correct]}`;
      return { ui: 'wait', title, text };
    }
    return {
      ui: 'choice', title: `Mitraten · ${levelLabel}`, prompt: q.prompt, options: optionsFor(s),
      selected: s.playAlong[pid] ?? null, live: true, locked: s.stage === 'locked', hint: `+${fmt(Math.round(ctx.points.playAlong * ctx.multiplier))} wenn richtig – geheim`,
    };
  },
  onTurn(s) {
    if (s.stage === 'question' && s.hot) return { pid: s.hot, you: 'Heißer Stuhl', others: 'sitzt auf dem heißen Stuhl' };
    if (s.stage === 'phone' && s.friend) return { pid: s.friend, you: 'Hilf am Telefon', others: 'hilft am Telefon' };
    return null;
  },
  host(s, ctx) {
    if (s.stage === 'fastest') {
      return {
        title: `Auswahlfrage (Stuhl ${s.seatsPlayed + 1}/${s.seatsTotal})`, lines: [s.ff!.prompt, `${Object.keys(s.ffAnswers).length}/${eligibleForSeat(s, ctx).length} fertig`],
        answer: s.ff!.items.join(' → '),
        buttons: [{ label: 'Auflösen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }],
      };
    }
    if (s.stage === 'fastest-reveal') return { title: 'Auswahlfrage', lines: [`Heißer Stuhl: ${s.hot ? ctx.name(s.hot) : '—'}`], answer: s.ff?.items.join(' → '), buttons: [{ label: 'Los geht’s', action: { type: 'next' }, tone: 'main' }] };
    if (s.stage === 'seat-result') {
      const last = s.seatsPlayed >= s.seatsTotal;
      return { title: 'Ergebnis', lines: [`${ctx.name(s.outcome!.pid)}: ${fmt(s.outcome!.amount)} Punkte`], buttons: [{ label: last ? 'Runde beenden' : 'Nächster heißer Stuhl', action: { type: 'next' }, tone: 'main' }] };
    }
    const q = s.q!;
    const lines = [`🔥 ${ctx.name(s.hot!)} · Frage ${onScreen(s) + 1}/15 · ${q.category}`, q.prompt];
    const buttons: { label: string; action: any; tone?: 'main' | 'good' | 'bad' }[] = [];
    if (s.stage === 'locked') { lines.push(`Eingeloggt: ${LETTERS[s.lockedChoice!]} ${q.options[s.lockedChoice!]}`); buttons.push({ label: 'Auflösen', action: { type: 'next' }, tone: 'main' }); }
    if (s.stage === 'reveal') buttons.push({ label: 'Weiter', action: { type: 'next' }, tone: 'main' });
    if (s.stage === 'audience' || s.stage === 'phone') buttons.push({ label: 'Joker beenden', action: { type: 'next' } });
    if (s.stage !== 'reveal') buttons.push({ label: 'Frage ersetzen', action: { type: 'skip' } });
    if (s.stage === 'question') lines.push('Warte auf den heißen Stuhl …');
    return { title: 'Die Million', lines, answer: `${LETTERS[q.correct]}  ${q.options[q.correct]}`, buttons };
  },
  upNext: (s) => s.stage === 'fastest-reveal' || (s.stage === 'reveal' && s.lockedChoice === s.q!.correct && s.level < M.ladder.length)
    || (s.stage === 'seat-result' && s.seatsPlayed < s.seatsTotal),
  questionId: (s) => (s.stage === 'fastest' ? s.ff?.id : s.q?.id) ?? null,
};
