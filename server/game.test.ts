import { describe, expect, it } from 'vitest';
import { Game, PLAYER_COLORS } from './game.ts';
import { fakeCatalog, seeded } from './testing/fakeCatalog.ts';
import { applyPhaseMultipliers, buildPlan } from './plan.ts';
import { MEDIUM_POINTS, SCORING, blitzPoints, estimatePoints, millionBank, millionSafeAmount } from './scoring.ts';
import { q1Points, trueHintFirst } from './rounds/q1.ts';
import { CEREMONY, ceremonyStep, placeGroups } from '../shared/ceremony.ts';
import type { GameMode, GameSettings, PlayerAction } from '../shared/types.ts';

function setup(n = 3, mode: GameMode = 'ultimate', extra: Partial<GameSettings> = {}) {
  let t = 1_000_000;
  const game = new Game({ catalog: fakeCatalog(7), now: () => t, random: seeded(3) });
  const ids = Array.from({ length: n }, (_, i) => game.join(`P${i}`, '🙂').id);
  game.hostAction({ type: 'start', settings: { mode, length: 'short', shuffle: false, disabled: [], ...extra } });
  game.hostAction({ type: 'next' }); // intro -> round
  const r = () => game.state.round as any;
  const advance = (ms: number) => { t += ms; game.tick(); };
  const score = (pid: string) => game.state.players.find((p) => p.id === pid)!.score;
  return { game, ids, r, advance, score, now: () => t };
}

describe('scoring helpers', () => {
  it('million safety levels and bank', () => {
    expect(millionSafeAmount(4)).toBe(0);
    expect(millionSafeAmount(5)).toBe(300);
    expect(millionSafeAmount(9)).toBe(300);
    expect(millionSafeAmount(10)).toBe(1200);
    expect(millionBank(0)).toBe(0);
    expect(millionBank(7)).toBe(500); // 7 correct answers = 7th ladder step
  });
  it('estimate ranks by distance, ties share a place, exact doubles', () => {
    expect(estimatePoints(100, { a: 90, b: 110, c: 150, d: 300 })).toEqual({ a: 300, b: 300, c: 200, d: 100 });
    expect(estimatePoints(1000, { a: 1005, b: 900 })).toEqual({ a: 600, b: 200 });
  });
  it('blitz speed bonus', () => {
    expect(blitzPoints(12000, 12000)).toBe(200);
    expect(blitzPoints(0, 12000)).toBe(100);
  });
  it('q1 points by hints shown', () => {
    expect(q1Points({ answer: 1, falseHint: null, shown: 1 }, 1, 2)).toBe(500);
    expect(q1Points({ answer: 1, falseHint: 2, shown: 4 }, 1, 2)).toBe(300);
    expect(q1Points({ answer: 0, falseHint: 2, shown: 2 }, 1, 2)).toBe(-100);
  });
  it('phase multipliers: halves ×1 / ×1.5, last before finale ×2', () => {
    const m = applyPhaseMultipliers(Array.from({ length: 7 }, () => ({ kind: 'blitz' as const, opts: {}, multiplier: 1, title: '' }))).map((r) => r.multiplier);
    expect(m).toEqual([1, 1, 1, 1.5, 1.5, 1.5, 2]);
  });
  it('ultimate medium plan', () => {
    const plan = buildPlan({ mode: 'ultimate', length: 'medium', shuffle: false, disabled: [] });
    expect(plan.map((r) => r.kind)).toEqual(['blitz', 'board', 'estimate', 'million', 'smart10', 'q1', 'board', 'finale']);
    expect(plan[6].title).toBe('Das Board II');
    expect(plan[6].multiplier).toBe(2);
  });
  it('ultimate in the host\'s own order: finale stays last, multipliers follow the position', () => {
    const base = { mode: 'ultimate', length: 'medium', shuffle: false, disabled: [] } satisfies GameSettings;
    const plan = buildPlan({ ...base, order: ['million', 'board', 'board', 'q1', 'blitz', 'smart10', 'estimate'] });
    expect(plan.map((r) => r.kind)).toEqual(['million', 'board', 'board', 'q1', 'blitz', 'smart10', 'estimate', 'finale']);
    expect(plan.map((r) => r.title).slice(1, 3)).toEqual(['Das Board', 'Das Board II']);
    expect(plan.map((r) => r.multiplier)).toEqual([1, 1, 1, 1.5, 1.5, 1.5, 2, 1]);
    // left-out rounds are skipped, rounds the order doesn't know follow at the end, nothing is lost or doubled
    expect(buildPlan({ ...base, disabled: ['board'], order: ['q1', 'board', 'finale'] }).map((r) => r.kind)).toEqual(['q1', 'blitz', 'estimate', 'million', 'smart10', 'finale']);
    expect(buildPlan({ ...base, order: 'kaputt' as any })).toEqual(buildPlan(base));
  });
});

describe('blitz', () => {
  it('answers count on the first tap, without confirming', () => {
    const { game, ids, r } = setup(2, 'blitz');
    game.playerAction(ids[1], { type: 'category', index: 0 });
    expect(game.playerView(ids[0]).control).toMatchObject({ ui: 'choice', live: true, locked: false });
    game.playerAction(ids[0], { type: 'choose', index: 1 });
    game.playerAction(ids[0], { type: 'choose', index: 2 });
    expect(r().answers[ids[0]].choice).toBe(1);
    expect(game.playerView(ids[0]).control).toMatchObject({ selected: 1, locked: true });
  });
  it('last place picks category, answers score with speed bonus', () => {
    const { game, ids, r, advance, score } = setup(3, 'blitz');
    expect(r().stage).toBe('category');
    expect(r().chooser).toBe(ids[2]); // all 0 → last in ranking order
    game.playerAction(ids[0], { type: 'category', index: 0 }); // not the chooser: ignored
    expect(r().stage).toBe('category');
    game.playerAction(ids[2], { type: 'category', index: 1 });
    expect(r().stage).toBe('question');
    const correct = r().q.correct;
    game.playerAction(ids[0], { type: 'choose', index: correct });
    advance(6000);
    game.playerAction(ids[1], { type: 'choose', index: (correct + 1) % 4 });
    game.playerAction(ids[2], { type: 'choose', index: correct });
    expect(r().stage).toBe('reveal');
    expect(score(ids[0])).toBe(200);
    expect(score(ids[1])).toBe(0);
    expect(score(ids[2])).toBe(150);
  });
  it('times out to reveal and auto-advances', () => {
    const { game, ids, r, advance } = setup(2, 'blitz');
    game.playerAction(ids[1], { type: 'category', index: 0 });
    advance(SCORING.blitz.seconds * 1000);
    expect(r().stage).toBe('reveal');
    advance(SCORING.revealSeconds * 1000);
    expect(r().index).toBe(1);
    expect(r().stage).toBe('question');
  });
});

describe('board', () => {
  function toOpen(ctx: ReturnType<typeof setup>, col = 0, row = 0) {
    const chooser = ctx.r().chooser;
    if (ctx.r().cells[col][row].dd) row = 1;
    ctx.game.playerAction(chooser, { type: 'cell', col, row });
    return row;
  }
  it('early buzz locks, wrong costs value, next buzzer wins and picks next', () => {
    const c = setup(3, 'board');
    const { game, ids, r, advance, score } = c;
    const row = toOpen(c);
    expect(r().stage).toBe('reading');
    game.playerAction(ids[0], { type: 'buzz' }); // early
    advance(r().deadline - c.now());
    expect(r().stage).toBe('open');
    game.playerAction(ids[0], { type: 'buzz' }); // still locked (0.5 s)
    expect(r().stage).toBe('open');
    game.playerAction(ids[1], { type: 'buzz' });
    expect(r().buzzed).toBe(ids[1]);
    game.hostAction({ type: 'judge', correct: false });
    const v = SCORING.board.values[row];
    expect(score(ids[1])).toBe(-v);
    expect(r().stage).toBe('open');
    game.playerAction(ids[1], { type: 'buzz' }); // already tried
    expect(r().stage).toBe('open');
    advance(600);
    game.playerAction(ids[0], { type: 'buzz' });
    game.hostAction({ type: 'judge', correct: true });
    expect(score(ids[0])).toBe(v);
    expect(r().stage).toBe('reveal');
    game.hostAction({ type: 'next' });
    expect(r().stage).toBe('select');
    expect(r().chooser).toBe(ids[0]);
  });
  it('daily double wager is clamped and paid raw', () => {
    const c = setup(2, 'board');
    const { game, r, score } = c;
    const col = r().cells.findIndex((cl: any[]) => cl.some((x) => x.dd));
    const row = r().cells[col].findIndex((x: any) => x.dd);
    const chooser = r().chooser;
    game.playerAction(chooser, { type: 'cell', col, row });
    expect(r().stage).toBe('wager');
    game.playerAction(chooser, { type: 'wager', value: 'alles' } as any); // malformed: ignored
    expect(r().stage).toBe('wager');
    game.playerAction(chooser, { type: 'wager', value: 99999 });
    expect(r().wager).toBe(500);
    game.hostAction({ type: 'judge', correct: true });
    expect(score(chooser)).toBe(500);
  });
  it('finishes after all 30 cells', () => {
    const { game, r } = setup(2, 'board');
    for (let i = 0; i < 30; i++) {
      game.hostAction({ type: 'random' });
      if (r().stage === 'wager') game.hostAction({ type: 'next' }); else { game.hostAction({ type: 'next' }); game.hostAction({ type: 'next' }); }
      if (r()?.stage === 'answering') game.hostAction({ type: 'judge', correct: false });
      game.hostAction({ type: 'next' });
    }
    expect(game.state.phase).toBe('end');
  });
});

describe('million', () => {
  it('phones and host keep the number of the question on screen while it is revealed, up to the last one', () => {
    const c = setup(3, 'million');
    c.game.hostAction({ type: 'next' }); c.game.hostAction({ type: 'next' }); // nobody sorted: someone is seated
    const hot = c.r().hot;
    for (let n = 1; n <= 15; n++) {
      c.game.playerAction(hot, { type: 'lock', index: c.r().q.correct });
      c.game.hostAction({ type: 'next' });
      expect(c.r().stage).toBe('reveal');
      expect((c.game.playerView(hot).control as any).title).toMatch(new RegExp(`^Frage ${n}/15 · um \\d`));
      expect(c.game.hostView('', '').stage!.lines[0]).toContain(`Frage ${n}/15`);
      c.game.hostAction({ type: 'next' });
    }
    expect(c.r().outcome).toMatchObject({ pid: hot, reason: 'won' });
  });
  function seatFirst(c: ReturnType<typeof setup>) {
    const { game, ids, r } = c;
    const shown: number[] = r().ff.shown;
    const correctOrder = [0, 1, 2, 3].map((pos) => shown.indexOf(pos));
    game.playerAction(ids[1], { type: 'order', order: correctOrder });
    game.playerAction(ids[0], { type: 'order', order: [...correctOrder].reverse() });
    game.playerAction(ids[2], { type: 'order', order: correctOrder });
    expect(r().stage).toBe('fastest-reveal');
    expect(r().hot).toBe(ids[1]); // fastest correct (same ms → first in sort is stable by insertion)
    game.hostAction({ type: 'next' });
    expect(r().stage).toBe('question');
  }
  function answer(c: ReturnType<typeof setup>, right: boolean) {
    const q = c.r().q;
    const idx = right ? q.correct : (q.correct + 1) % 4;
    c.game.playerAction(c.r().hot, { type: 'lock', index: idx });
    c.game.hostAction({ type: 'next' }); // reveal
    c.game.hostAction({ type: 'next' }); // continue
  }
  it('climbs, wrong answer after level 6 keeps the safety level', () => {
    const c = setup(3, 'million');
    seatFirst(c);
    for (let i = 0; i < 6; i++) answer(c, true);
    expect(c.r().level).toBe(6);
    answer(c, false);
    expect(c.r().stage).toBe('seat-result');
    expect(c.score(c.ids[1])).toBe(300);
  });
  it('quit takes the bank; play-along earns', () => {
    const c = setup(3, 'million');
    seatFirst(c);
    const q = c.r().q;
    c.game.playerAction(c.ids[0], { type: 'choose', index: q.correct });
    answer(c, true);
    expect(c.score(c.ids[0])).toBe(SCORING.million.playAlong);
    answer(c, true);
    c.game.playerAction(c.ids[1], { type: 'quit' });
    expect(c.score(c.ids[1])).toBe(100);
  });
  it('jokers: fifty removes two wrong, audience collects votes, phone asks a friend', () => {
    const c = setup(3, 'million');
    seatFirst(c);
    const hot = c.r().hot;
    c.game.playerAction(hot, { type: 'joker', joker: 'fifty' });
    expect(c.r().removed).toHaveLength(2);
    expect(c.r().removed).not.toContain(c.r().q.correct);
    c.game.playerAction(hot, { type: 'joker', joker: 'fifty' }); // used up
    expect(c.r().removed).toHaveLength(2);
    c.game.playerAction(hot, { type: 'joker', joker: 'audience' });
    expect(c.r().stage).toBe('audience');
    c.game.playerAction(c.ids[0], { type: 'choose', index: c.r().q.correct });
    c.game.playerAction(c.ids[2], { type: 'choose', index: c.r().q.correct });
    expect(c.r().stage).toBe('question');
    c.game.playerAction(hot, { type: 'joker', joker: 'phone', friend: c.ids[2] });
    expect(c.r().stage).toBe('phone');
    c.game.playerAction(c.ids[2], { type: 'choose', index: c.r().q.correct });
    expect(c.r().friendAnswer).toBe(c.r().q.correct);
    expect(c.r().stage).toBe('question');
  });
  it('stakes match what is really paid out, on TV and phone', () => {
    for (const end of ['quit', 'wrong'] as const) {
      const c = setup(3, 'million');
      seatFirst(c);
      c.game.state.plan[0].multiplier = 1.5;
      for (let i = 0; i < 6; i++) answer(c, true);
      const stakes = { right: 750, quit: 600, wrong: 450 }; // level 7 / 6 / safety level 5, each × 1.5
      expect(c.game.tvView('', '').stage).toMatchObject({ stakes });
      expect(c.game.playerView(c.ids[1]).control).toMatchObject({ ui: 'hotseat', stakes });
      if (end === 'quit') c.game.playerAction(c.ids[1], { type: 'quit' }); else answer(c, false);
      expect(c.score(c.ids[1])).toBe(stakes[end]);
    }
  });
  it('stakes stay valid on the top step', () => {
    const c = setup(3, 'million');
    seatFirst(c);
    for (let i = 0; i < 14; i++) answer(c, true);
    c.game.playerAction(c.ids[1], { type: 'lock', index: c.r().q.correct });
    c.game.hostAction({ type: 'next' });
    expect(c.r().level).toBe(15);
    expect(c.game.tvView('', '').stage).toMatchObject({ stakes: { right: 3000, quit: 3000, wrong: 1200 } });
  });
  it('joker results sit on the answers, never on removed ones', () => {
    const c = setup(3, 'million');
    seatFirst(c);
    const { correct } = c.r().q;
    const notes = () => (c.game.tvView('', '').stage as any).notes as string[];
    c.game.playerAction(c.ids[1], { type: 'joker', joker: 'audience' });
    c.game.playerAction(c.ids[0], { type: 'choose', index: correct });
    expect(notes().join('')).toBe(''); // secret while the vote is running
    c.game.playerAction(c.ids[2], { type: 'choose', index: (correct + 1) % 4 });
    expect(notes()[correct]).toBe('👥 50 %');
    c.game.playerAction(c.ids[1], { type: 'joker', joker: 'phone', friend: c.ids[2] });
    c.game.playerAction(c.ids[2], { type: 'choose', index: correct });
    expect(notes()[correct]).toBe('👥 50 %\n📞 P2');
    c.game.playerAction(c.ids[1], { type: 'joker', joker: 'fifty' });
    for (const i of c.r().removed) expect(notes()[i]).toBe('');
    expect((c.game.playerView(c.ids[1]).control as any).options[correct].note).toBe(notes()[correct]);
  });
  it('round ends after the configured hot seats', () => {
    const c = setup(3, 'million', { length: 'short' }); // 3 seats in short single mode
    for (let seat = 0; seat < 3; seat++) {
      if (c.r().stage === 'fastest') c.game.hostAction({ type: 'next' });
      if (c.r().stage === 'fastest-reveal') c.game.hostAction({ type: 'next' });
      answer(c, false);
      c.game.hostAction({ type: 'next' });
    }
    // everyone lost everything → 0:0:0 tie → tiebreak is appended instead of ending
    expect(c.game.state.phase).toBe('scores');
    expect(c.game.state.plan.at(-1)?.title).toBe('Stechen');
  });
});

describe('smart10', () => {
  it('correct earns chips, pass banks them, wrong loses them', () => {
    const c = setup(2, 'smart10');
    const { game, r, score } = c;
    const [first, second] = r().order;
    const items = r().q.items;
    const right = (i: number) => items[i].answer;
    const status = () => (game.playerView(first).control as any).status;
    expect(status()).toBe('Zug 1 von 5');
    expect(game.playerView(second).turn).toMatchObject({ pid: first, others: 'wählt ein Feld', over: false });
    game.playerAction(first, { type: 'smart10', item: 0, answer: right(0) });
    expect(status()).toBe('Noch 4 Züge für dich');
    expect(game.playerView(first).turn).toMatchObject({ pid: first, you: 'Richtig!', over: true });
    c.advance(4000);
    expect(r().turn).toBe(second);
    game.playerAction(second, { type: 'smart10', item: 1, answer: !right(1) });
    c.advance(4000);
    expect(r().status[second]).toBe('out');
    expect(r().turn).toBe(first);
    game.playerAction(first, { type: 'smart10', item: 2, answer: right(2) });
    c.advance(4000);
    game.playerAction(first, { type: 'pass' });
    expect(r().stage).toBe('question-end');
    expect(score(first)).toBe(200);
    expect(score(second)).toBe(0);
  });
  it.each([[1, 10, 10], [2, 10, 5], [3, 9, 3], [4, 8, 2], [5, 10, 2], [6, 6, 1], [7, 7, 1], [8, 8, 1], [9, 9, 1], [10, 10, 1]])('%i players: %i fields, %i turns each', (n, fields, each) => {
    const { game, ids, r, advance, score } = setup(n, 'smart10');
    expect(r().q.items).toHaveLength(fields);
    const turns: Record<string, number> = {};
    while (r().stage !== 'question-end') {
      const { turn, open, q } = r();
      turns[turn] = (turns[turn] ?? 0) + 1;
      const item = open.indexOf(false);
      game.playerAction(turn, { type: 'smart10', item, answer: q.items[item].answer });
      advance(4000);
    }
    expect(turns).toEqual(Object.fromEntries(ids.map((id) => [id, each])));
    expect(ids.map(score)).toEqual(ids.map(() => each * 100));
  });
  it('turns of a player who is out go to nobody', () => {
    const { game, r, advance } = setup(4, 'smart10');
    const [first, second, third, fourth] = r().order;
    const turns: string[] = [];
    while (r().stage !== 'question-end') {
      const { turn, open, q } = r();
      turns.push(turn);
      const item = open.indexOf(false);
      game.playerAction(turn, { type: 'smart10', item, answer: turn === first ? !q.items[item].answer : q.items[item].answer });
      advance(4000);
    }
    expect(turns).toEqual([first, second, third, fourth, second, third, fourth]);
  });
  it('more players than fields: those who had no turn start the next question', () => {
    const { game, r, advance } = setup(12, 'smart10');
    const waiting = r().order.slice(10);
    while (r().stage !== 'question-end') {
      const { turn, open, q } = r();
      const item = open.indexOf(false);
      game.playerAction(turn, { type: 'smart10', item, answer: q.items[item].answer });
      advance(4000);
    }
    game.hostAction({ type: 'next' });
    expect(r().order.slice(0, 2)).toEqual(waiting);
  });
});

describe('q1', () => {
  const Q = SCORING.q1;
  it('the first hint is always true; a false one moves to any later place, the others keep their order', () => {
    const places = new Set<number>();
    for (const roll of [0, 0.4, 0.99]) {
      const q = trueHintFirst(['lie', 'a', 'b', 'c'], 0, () => roll);
      expect(q.hints[q.falseHint]).toBe('lie');
      expect(q.hints.filter((h) => h !== 'lie')).toEqual(['a', 'b', 'c']);
      places.add(q.falseHint);
    }
    expect([...places]).toEqual([1, 2, 3]);
    expect(trueHintFirst(['a', 'b', 'lie', 'c'], 2, () => 0)).toEqual({ hints: ['a', 'b', 'lie', 'c'], falseHint: 2 });
  });
  it('earlier lock-in earns more; when all are in, the remaining hints follow quickly', () => {
    const { game, ids, r, advance, score } = setup(2, 'q1');
    const correct = r().q.correct;
    game.playerAction(ids[0], { type: 'q1', answer: correct, falseHint: null });
    advance(Q.hintSeconds * 1000);
    expect(r().shown).toBe(2);
    game.playerAction(ids[1], { type: 'q1', answer: correct, falseHint: 1 });
    expect(r()).toMatchObject({ stage: 'hints', shown: 3 }); // next hint at once instead of waiting
    advance(Q.fastHintSeconds * 1000);
    expect(r().shown).toBe(4);
    advance(Q.bonusSeconds * 1000);
    expect(r().stage).toBe('reveal');
    expect(score(ids[0])).toBe(500);
    expect(score(ids[1])).toBe(400); // hint 1 is not the false one (fake catalog: falseHint = 2)
  });
  it('false hint can be marked and changed after locking in; answer and value stay fixed', () => {
    const { game, ids, r, advance, score } = setup(2, 'q1');
    const correct = r().q.correct;
    game.playerAction(ids[1], { type: 'falseHint', hint: 0 }); // not locked in yet: ignored
    expect(r().locks).toEqual({});
    game.playerAction(ids[0], { type: 'q1', answer: correct, falseHint: 0 });
    for (const hint of [2, 1.5, -1, '0', undefined]) game.playerAction(ids[0], { type: 'falseHint', hint } as any); // hint 2 not shown yet, rest malformed
    expect(r().locks[ids[0]].falseHint).toBeNull();
    game.playerAction(ids[1], { type: 'q1', answer: (correct + 1) % 4, falseHint: null });
    advance(Q.fastHintSeconds * 1000);
    game.playerAction(ids[0], { type: 'falseHint', hint: 1 });
    game.playerAction(ids[0], { type: 'falseHint', hint: 2 });
    game.playerAction(ids[0], { type: 'q1', answer: (correct + 1) % 4, falseHint: 0 }); // second answer: ignored
    game.playerAction(ids[1], { type: 'falseHint', hint: 2 });
    expect(game.playerView(ids[0]).control).toMatchObject({ ui: 'q1', submitted: { answer: correct, falseHint: 2 } });
    advance(Q.fastHintSeconds * 1000);
    advance(Q.bonusSeconds * 1000);
    expect(r().stage).toBe('reveal');
    game.playerAction(ids[0], { type: 'falseHint', hint: 0 }); // too late
    expect(r().locks[ids[0]].falseHint).toBe(2);
    expect(score(ids[0])).toBe(600); // 500 for the first hint + bonus
    expect(score(ids[1])).toBe(-100); // no bonus without the right answer
  });
  it('last lock-in on the final hint never extends the timer', () => {
    const { game, ids, r, advance, now } = setup(2, 'q1');
    for (let i = 0; i < 3; i++) advance(Q.hintSeconds * 1000);
    advance((Q.finalSeconds - 3) * 1000);
    for (const id of ids) game.playerAction(id, { type: 'q1', answer: 0, falseHint: null });
    expect(r().deadline - now()).toBe(3000);
  });
});

describe('who is on turn', () => {
  it('blitz: the chooser of the category, then nobody', () => {
    const { game, r, ids } = setup(3, 'blitz');
    expect(game.playerView(ids[0]).turn).toMatchObject({ pid: r().chooser, others: 'wählt die Kategorie' });
    game.playerAction(r().chooser, { type: 'category', index: 0 });
    expect(game.tvView('', '').turn).toBeNull();
  });
  it('board: the chooser, then whoever buzzed', () => {
    const { game, r, ids, advance } = setup(3, 'board');
    expect(game.tvView('', '').turn).toMatchObject({ pid: r().chooser, you: 'Wähl ein Feld' });
    const [col, row] = [0, r().cells[0][0].dd ? 1 : 0];
    game.playerAction(r().chooser, { type: 'cell', col, row });
    expect(game.tvView('', '').turn).toBeNull();
    while (r().stage === 'reading') advance(1000);
    game.playerAction(ids[1], { type: 'buzz', reaction: 200 });
    for (let i = 0; i < 10 && r().stage === 'open'; i++) advance(500);
    expect(game.tvView('', '').turn).toMatchObject({ pid: ids[1], others: 'antwortet' });
  });
  it('no player has the red of the turn, not even from an older saved game', () => {
    const { game } = setup(10);
    expect(new Set(game.state.players.map((p) => p.color)).size).toBe(10);
    game.state.players[0].color = '#ff5d73';
    const again = new Game({ catalog: fakeCatalog(1) }, JSON.parse(JSON.stringify(game.state)));
    expect(PLAYER_COLORS).toContain(again.state.players[0].color);
    expect(new Set(again.state.players.map((p) => p.color)).size).toBe(10);
  });
});

describe('topics do not repeat across rounds', () => {
  it('two boards and a tempo round share no category while there are enough', () => {
    const catalog = fakeCatalog(5, 20);
    const game = new Game({ catalog, now: () => 1, random: seeded(9) });
    game.join('A', '🙂');
    game.hostAction({ type: 'start', settings: { mode: 'ultimate', length: 'medium', shuffle: false, disabled: [] } });
    const { heard } = catalog;
    for (let c = 0; c < 6; c++) heard[`kat${c}`] = 5; // the first board
    game.state.roundIndex = game.state.plan.findLastIndex((p) => p.kind === 'board');
    game.hostAction({ type: 'next' });
    const slugs = (game.state.round as any).categories.map((k: { slug: string }) => k.slug);
    expect(slugs.filter((s: string) => Number(s.slice(3)) < 6)).toEqual([]);
  });
  it('questions come from the categories heard least; a new game starts from zero, a restart keeps the count', () => {
    const catalog = fakeCatalog(5, 10);
    const seen = Array.from({ length: 10 }, () => catalog.take('q1')!.categorySlug);
    expect(new Set(seen).size).toBe(10);
    const game = new Game({ catalog, random: seeded(2) });
    game.join('A', '🙂');
    game.hostAction({ type: 'start', settings: { mode: 'q1', length: 'short', shuffle: false, disabled: [] } });
    expect(catalog.heard).toEqual({});
    game.hostAction({ type: 'next' });
    const next = fakeCatalog(1);
    new Game({ catalog: next }, JSON.parse(JSON.stringify(game.state)));
    expect(Object.values(next.heard)).toEqual([1]);
  });
});

describe('angetippt zählt', () => {
  type C = ReturnType<typeof setup>;
  const pick = (c: C, pid: string, action: PlayerAction | null) => c.game.playerAction(pid, { type: 'pick', action });
  const timeUp = (c: C) => c.advance(c.r().deadline - c.now());
  /** Board without a host: `pid` has the buzzer. */
  function answering(c: C, pid: string) {
    c.game.playerAction(c.r().chooser, { type: 'cell', col: 0, row: c.r().cells[0][0].dd ? 1 : 0 });
    timeUp(c);
    c.advance(1000);
    c.game.playerAction(pid, { type: 'buzz', reaction: 900 });
    expect(c.r()).toMatchObject({ stage: 'answering', buzzed: pid });
    return c.r().cells[0][c.r().current.row];
  }

  it('board: the option picked last counts, right up to the last moment', () => {
    const c = setup(2, 'board', { noHost: true });
    const cell = answering(c, c.ids[0]);
    pick(c, c.ids[0], { type: 'choose', index: (cell.correct + 1) % 4 });
    c.advance(c.r().deadline - c.now() - 1);
    pick(c, c.ids[0], { type: 'choose', index: cell.correct });
    expect(c.r().stage).toBe('answering'); // not final yet
    c.advance(1);
    expect(c.r()).toMatchObject({ stage: 'reveal', result: { pid: c.ids[0], correct: true } });
    expect(c.score(c.ids[0])).toBeGreaterThan(0);
  });
  it('board: a wrong pick costs the points once, and the next race gets its full time', () => {
    const c = setup(2, 'board', { noHost: true });
    const cell = answering(c, c.ids[0]);
    pick(c, c.ids[0], { type: 'choose', index: (cell.correct + 1) % 4 });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'open', tried: [c.ids[0]] });
    expect(c.r().deadline).toBe(c.now() + SCORING.board.rebuzzSeconds * 1000);
    expect(c.score(c.ids[0])).toBeLessThan(0);
  });
  it('board: taking the pick back means no answer; field and stake count as picked', () => {
    const c = setup(2, 'board', { noHost: true });
    const col = c.r().cells.findIndex((x: any[]) => x.some((k) => k.dd));
    const row = c.r().cells[col].findIndex((k: any) => k.dd);
    const chooser = c.r().chooser;
    pick(c, chooser, { type: 'cell', col, row });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'wager', current: { col, row } });
    pick(c, chooser, { type: 'wager', value: 0 });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'answering', wager: 0 });
    pick(c, chooser, { type: 'choose', index: c.r().cells[col][row].correct });
    pick(c, chooser, null);
    timeUp(c);
    expect(c.r().result).toMatchObject({ pid: chooser, correct: false });
  });
  it('smart10: the pick counts, without one it is a pass; the next player gets a full turn', () => {
    const c = setup(2, 'smart10');
    const [a, b] = c.r().order;
    pick(c, a, { type: 'smart10', item: 0, answer: c.r().q.items[0].answer });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'turn-reveal', last: { pid: a, correct: true } });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'turn', turn: b });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'turn', turn: a, status: { [b]: 'passed' } });
    expect(c.r().deadline).toBe(c.now() + SCORING.smart10.turnSeconds * 1000);
  });
  it('q1: hints keep coming, the pick counts at the very end with the value of that moment', () => {
    const c = setup(2, 'q1');
    pick(c, c.ids[0], { type: 'q1', answer: c.r().q.correct, falseHint: null });
    for (const shown of [2, 3, 4]) { timeUp(c); expect(c.r()).toMatchObject({ stage: 'hints', shown, locks: {} }); }
    timeUp(c);
    expect(c.r().stage).toBe('reveal');
    expect(c.score(c.ids[0])).toBe(SCORING.q1.byHintsShown[3]);
  });
  it('estimate: counts at the end and when the host closes; a confirmed guess is not replaced', () => {
    const c = setup(3, 'estimate');
    pick(c, c.ids[0], { type: 'number', value: 7 });
    c.game.playerAction(c.ids[1], { type: 'number', value: 8 });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'reveal', guesses: { [c.ids[0]]: 7, [c.ids[1]]: 8 } });
    c.game.hostAction({ type: 'next' });
    pick(c, c.ids[2], { type: 'number', value: 9 });
    c.game.hostAction({ type: 'next' });
    expect(c.r()).toMatchObject({ stage: 'reveal', guesses: { [c.ids[2]]: 9 } });
  });
  it('finale: stakes and answers count, and closing the stakes never skips the question', () => {
    const c = setup(2, 'ultimate', { noHost: true, disabled: ['blitz', 'board', 'estimate', 'million', 'smart10', 'q1'] });
    c.game.state.players.forEach((p) => { p.score = 900; });
    c.ids.forEach((id) => pick(c, id, { type: 'wager', value: 600 }));
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'answer', wagers: { [c.ids[0]]: 600, [c.ids[1]]: 600 } });
    pick(c, c.ids[0], { type: 'choose', index: c.r().q.correct });
    timeUp(c);
    expect(c.r().stage).toBe('reveal');
    expect(c.ids.map(c.score)).toEqual([1500, 300]);
  });
  it('million: an unconfirmed order counts but is never quick; the hot seat still leaves with the bank', () => {
    const c = setup(2, 'million', { noHost: true });
    const order = [0, 1, 2, 3].map((pos) => c.r().ff.shown.indexOf(pos));
    c.advance(1000);
    pick(c, c.ids[0], { type: 'order', order });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'fastest-reveal', hot: c.ids[0] });
    expect(c.r().ffAnswers[c.ids[0]].ms).toBe(SCORING.million.fastestSeconds * 1000);
    c.game.hostAction({ type: 'next' });
    expect(pick(c, c.ids[0], { type: 'lock', index: c.r().q.correct })).toBe(true);
    timeUp(c);
    expect(c.r().outcome).toMatchObject({ pid: c.ids[0], reason: 'quit' });
  });
  it('picks of another screen or nonsense change nothing', () => {
    const c = setup(2, 'estimate');
    pick(c, c.ids[0], { type: 'number', value: 7 });
    c.game.hostAction({ type: 'skip' });
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'reveal', guesses: {} });
    c.game.hostAction({ type: 'next' });
    for (const bad of [{ type: 'number', value: 'x' }, { type: 'quit' }, 'kaputt', { type: 'pick', action: null }]) pick(c, c.ids[0], bad as any);
    timeUp(c);
    expect(c.r()).toMatchObject({ stage: 'reveal', guesses: {} });
  });
});

describe('award ceremony', () => {
  const at = (n: number, ms: number) => { const { shown, drum } = ceremonyStep(ms, n); return { shown, drum }; };
  it('uncovers places from last to first; equal scores share a place', () => {
    const groups = placeGroups([{ n: 'a', score: 500 }, { n: 'b', score: 900 }, { n: 'c', score: 500 }, { n: 'd', score: -100 }]);
    expect(groups.map((g) => [g.place, g.players.map((p) => p.n).join()])).toEqual([[4, 'd'], [2, 'a,c'], [1, 'b']]);
    expect(placeGroups([])).toEqual([]);
  });
  it('keeps the winner for last, after a drum roll', () => {
    const { openMs, stepMs, finalMs, drumMs } = CEREMONY;
    expect(at(3, 0)).toEqual({ shown: 0, drum: false });
    expect(at(3, openMs)).toEqual({ shown: 1, drum: false });
    expect(at(3, openMs + stepMs)).toEqual({ shown: 2, drum: false });
    expect(at(3, openMs + stepMs + finalMs - drumMs)).toEqual({ shown: 2, drum: true });
    expect(at(3, openMs + stepMs + finalMs)).toEqual({ shown: 3, drum: false });
    expect(at(1, openMs)).toEqual({ shown: 1, drum: false }); // everyone tied, or a single player
    expect(at(2, openMs + finalMs - 1).shown).toBe(1);
  });
  it('totals are secret from the judged finale until the ceremony, which starts at the end of the game', () => {
    const { game, ids: [a, b], now } = setup(2, 'board');
    game.hostAction({ type: 'adjust', pid: a, delta: 900 });
    game.hostAction({ type: 'adjust', pid: b, delta: 300 });
    game.state.plan = [{ kind: 'finale', opts: {}, multiplier: 1, title: 'Finale' }];
    Object.assign(game.state, { phase: 'intro', round: null, roundIndex: 0 });
    game.hostAction({ type: 'next' });
    expect(game.playerView(a)).toMatchObject({ secretScores: false, endedAt: null }); // the totals matter for the bet
    game.hostAction({ type: 'next' });
    game.hostAction({ type: 'next' });
    expect(game.playerView(a).secretScores).toBe(true);
    for (const pid of [a, b]) game.hostAction({ type: 'judge', pid, correct: true });
    expect((game.state.round as any).stage).toBe('reveal');
    expect(game.playerView(a).secretScores).toBe(true);
    game.hostAction({ type: 'next' });
    expect(game.playerView(a)).toMatchObject({ phase: 'end', secretScores: false, endedAt: now() });
  });
});

describe('finale & tiebreak & pause', () => {
  it('wagers are clamped to own score, judged raw, ties trigger a tiebreak', () => {
    let t = 0;
    const game = new Game({ catalog: fakeCatalog(), now: () => t, random: seeded(9) });
    const a = game.join('A', '🙂').id;
    const b = game.join('B', '🙂').id;
    game.hostAction({ type: 'start', settings: { mode: 'ultimate', length: 'short', shuffle: false, disabled: ['blitz', 'board', 'million', 'smart10', 'q1'] } });
    expect(game.state.plan.map((p) => p.kind)).toEqual(['finale']);
    game.hostAction({ type: 'adjust', pid: a, delta: 500 });
    game.hostAction({ type: 'adjust', pid: b, delta: 300 });
    game.hostAction({ type: 'next' });
    game.playerAction(a, { type: 'wager', value: 1000 });
    game.playerAction(b, { type: 'wager', value: 100 });
    expect((game.state.round as any).wagers).toEqual({ [a]: 500, [b]: 100 });
    game.playerAction(a, { type: 'text', value: 'falsch' });
    game.playerAction(b, { type: 'text', value: 'richtig' });
    game.hostAction({ type: 'judge', pid: a, correct: false });
    game.hostAction({ type: 'judge', pid: b, correct: true });
    expect(game.ranking().map((p) => p.score)).toEqual([400, 0]);
    game.hostAction({ type: 'next' });
    expect(game.state.phase).toBe('end');
  });
  it('finale: everyone bets at least a third, so a big lead can still be lost', () => {
    const { game, ids: [lead, second, none, minus] } = setup(4, 'board');
    for (const [pid, delta] of [[lead, 13337], [second, 5444], [minus, -200]] as const) game.hostAction({ type: 'adjust', pid, delta });
    game.state.plan = [{ kind: 'finale', opts: {}, multiplier: 1, title: 'Finale' }];
    Object.assign(game.state, { phase: 'intro', round: null, roundIndex: 0 });
    game.hostAction({ type: 'next' });
    expect(game.playerView(lead).control).toMatchObject({ ui: 'wager', min: 4446, max: 13337 });
    expect(game.playerView(minus).control).toMatchObject({ min: 0, max: 0 });
    for (const value of [NaN, 'alles', undefined, null]) game.playerAction(lead, { type: 'wager', value } as any);
    expect((game.state.round as any).wagers).toEqual({});
    game.playerAction(lead, { type: 'wager', value: 0 });
    game.playerAction(second, { type: 'wager', value: 99999 });
    game.hostAction({ type: 'next' }); // the others never bet: minimum applies
    expect((game.state.round as any).wagers).toEqual({ [lead]: 4446, [second]: 5444, [none]: 0, [minus]: 0 });
    for (const [pid, value] of [[lead, 'falsch'], [second, 'richtig']] as const) game.playerAction(pid, { type: 'text', value });
    game.hostAction({ type: 'next' });
    game.hostAction({ type: 'judge', pid: lead, correct: false });
    game.hostAction({ type: 'judge', pid: second, correct: true });
    expect(game.ranking()[0]).toMatchObject({ id: second, score: 10888 });
  });
  it('tie for first place appends a tiebreak round', () => {
    let t = 0;
    const game = new Game({ catalog: fakeCatalog(), now: () => t, random: seeded(9) });
    const a = game.join('A', '🙂').id;
    const b = game.join('B', '🙂').id;
    game.hostAction({ type: 'start', settings: { mode: 'estimate', length: 'short', shuffle: false, disabled: [] } });
    game.hostAction({ type: 'next' });
    for (let i = 0; i < 5; i++) {
      game.playerAction(a, { type: 'number', value: 1 });
      game.playerAction(b, { type: 'number', value: 1 });
      game.hostAction({ type: 'next' });
    }
    expect(game.state.phase).toBe('scores');
    expect(game.spec?.kind).toBe('estimate');
    game.hostAction({ type: 'next' });
    expect(game.spec?.title).toBe('Stechen');
  });
  it('pause freezes deadlines and shifts them on resume', () => {
    const c = setup(2, 'q1');
    const d = c.r().deadline;
    c.game.hostAction({ type: 'pause' });
    c.advance(60_000);
    expect(c.r().shown).toBe(1);
    c.game.hostAction({ type: 'resume' });
    expect(c.r().deadline).toBe(d + 60_000);
  });
});

describe('host undo', () => {
  function toAnswering(c: ReturnType<typeof setup>) {
    const chooser = c.r().chooser;
    const row = c.r().cells[0][0].dd ? 1 : 0;
    c.game.playerAction(chooser, { type: 'cell', col: 0, row });
    c.advance(c.r().deadline - c.now());
    c.game.playerAction(c.ids[1], { type: 'buzz' });
    return SCORING.board.values[row];
  }
  it('takes back a wrong judgement: score and stage', () => {
    const c = setup(3, 'board');
    const v = toAnswering(c);
    c.game.hostAction({ type: 'judge', correct: false });
    expect(c.score(c.ids[1])).toBe(-v);
    expect(c.game.hostView('', '').undo).toBe(`✗ Falsch (−${v})`);
    c.advance(3000);
    c.game.hostAction({ type: 'undo' });
    expect(c.score(c.ids[1])).toBe(0);
    expect(c.r().buzzed).toBe(c.ids[1]);
    expect(c.r().stage).toBe('answering');
    expect(c.game.state.awards.at(-1)).toMatchObject({ pid: c.ids[1], delta: v });
    c.game.hostAction({ type: 'judge', correct: true });
    expect(c.score(c.ids[1])).toBe(v);
  });
  it('steps back several actions, skips no-ops, refuses while paused', () => {
    const c = setup(2, 'board');
    expect(c.game.hostView('', '').undo).toBe('Runde starten');
    c.game.hostAction({ type: 'judge', correct: true }); // nobody buzzed: no-op
    expect(c.game.hostView('', '').undo).toBe('Runde starten');
    c.game.hostAction({ type: 'adjust', pid: c.ids[0], delta: 450 });
    c.game.hostAction({ type: 'adjust', pid: c.ids[0], delta: -150 });
    expect(c.game.hostView('', '').undo).toBe('-150 Punkte – P0');
    c.game.hostAction({ type: 'pause' });
    c.game.hostAction({ type: 'undo' });
    expect(c.score(c.ids[0])).toBe(300);
    c.game.hostAction({ type: 'resume' });
    c.game.hostAction({ type: 'undo' });
    c.game.hostAction({ type: 'undo' });
    expect(c.score(c.ids[0])).toBe(0);
    expect(c.game.hostView('', '').undo).toBe('Runde starten');
  });
  it('restores the time that was left on the round timer', () => {
    const c = setup(2, 'q1');
    c.advance(4000);
    const left = c.r().deadline - c.now();
    c.game.hostAction({ type: 'next' }); // next hint, fresh timer
    c.advance(3000);
    c.game.hostAction({ type: 'undo' });
    expect(c.r().deadline - c.now()).toBe(left);
  });
  it('reopens a finished round, history resets on a new game', () => {
    const c = setup(2, 'q1');
    for (let i = 0; i < 100 && c.game.state.phase === 'round'; i++) c.game.hostAction({ type: 'next' });
    expect(c.game.state.phase).not.toBe('round');
    c.game.hostAction({ type: 'undo' });
    expect(c.game.state.phase).toBe('round');
    c.game.hostAction({ type: 'start', settings: c.game.state.settings });
    expect(c.game.hostView('', '').undo).toBeNull();
  });
});

describe('malformed input', () => {
  it('a game without any round does not start', () => {
    const { game } = setup(2, 'blitz');
    game.hostAction({ type: 'toLobby' });
    game.hostAction({ type: 'start', settings: { mode: 'ultimate', length: 'short', shuffle: false, disabled: ['blitz', 'board', 'million', 'smart10', 'q1', 'finale'] } });
    expect(game.state.phase).toBe('lobby');
  });
  it('million fastest-finger ignores an order that is not an array of 0-3', () => {
    const c = setup(3, 'million');
    expect(c.r().stage).toBe('fastest');
    for (const order of [5, null, undefined, 'abc', {}, [0, 1, 2], ['0', '1', '2', '3'], [0, 1, 2, 2], [0, 1, 2, NaN]]) {
      expect(() => c.game.playerAction(c.ids[0], { type: 'order', order } as any)).not.toThrow();
    }
    expect(c.r().ffAnswers).toEqual({});
    c.game.playerAction(c.ids[0], { type: 'order', order: [0, 1, 2, 3] });
    expect(Object.keys(c.r().ffAnswers)).toEqual([c.ids[0]]);
  });
  it('music: only known levels count, and the choice outlasts a game', () => {
    const c = setup(2);
    expect(c.game.tvView('', '').music).toBe('low');
    for (const level of [undefined, null, 'loud', 3, {}, []]) c.game.hostAction({ type: 'music', level } as any);
    expect(c.game.tvView('', '').music).toBe('low');
    c.game.hostAction({ type: 'music', level: 'off' });
    c.game.hostAction({ type: 'toLobby' });
    expect(c.game.hostView('', '').music).toBe('off');
  });
  it('the host has the QR code while a game runs, the TV in the lobby', () => {
    const c = setup(2);
    expect([c.game.hostView('', 'qr').qr, c.game.tvView('', 'qr').qr]).toEqual(['qr', '']);
    c.game.hostAction({ type: 'toLobby' });
    expect([c.game.hostView('', 'qr').qr, c.game.tvView('', 'qr').qr]).toEqual(['', 'qr']);
  });
  it('host rename ignores non-string names', () => {
    const c = setup(2);
    for (const name of [undefined, null, false, 7, {}, []]) {
      expect(() => c.game.hostAction({ type: 'rename', pid: c.ids[0], name } as any)).not.toThrow();
    }
    expect(c.game.state.players[0].name).toBe('P0');
    c.game.hostAction({ type: 'rename', pid: c.ids[0], name: ' Jana ' });
    expect(c.game.state.players[0].name).toBe('Jana');
  });
  it('host adjust ignores non-finite deltas instead of poisoning the score', () => {
    const c = setup(2);
    for (const delta of [undefined, null, NaN, Infinity, -Infinity, '50', {}, 1e308]) {
      c.game.hostAction({ type: 'adjust', pid: c.ids[0], delta } as any);
    }
    expect(c.score(c.ids[0])).toBe(0);
    c.game.hostAction({ type: 'adjust', pid: c.ids[0], delta: -150 });
    expect(c.score(c.ids[0])).toBe(-150);
  });
});

describe('ohne Quizmaster', () => {
  const T = SCORING.noHost;
  const solo = (n: number, mode: GameMode) => setup(n, mode, { noHost: true });
  function buzzIn(c: ReturnType<typeof setup>, pid: string) {
    const row = c.r().cells[0][0].dd ? 1 : 0;
    c.game.playerAction(c.r().chooser, { type: 'cell', col: 0, row });
    c.advance(c.r().deadline - c.now());
    c.game.playerAction(pid, { type: 'buzz' });
    return { cell: c.r().cells[0][row], value: SCORING.board.values[row] };
  }

  it('board: buzzer gets four options, game judges and moves on', () => {
    const c = solo(5, 'board');
    const { cell, value } = buzzIn(c, c.ids[1]);
    expect(c.game.playerView(c.ids[1]).control).toMatchObject({ ui: 'choice', locked: false });
    expect(c.game.playerView(c.ids[2]).control?.ui).toBe('buzzer');
    c.game.playerAction(c.ids[2], { type: 'choose', index: cell.correct }); // not the one who buzzed
    for (const index of [-1, 4, 1.5, NaN, '0', null]) c.game.playerAction(c.ids[1], { type: 'choose', index } as any);
    expect(c.r().stage).toBe('answering');
    c.game.playerAction(c.ids[1], { type: 'choose', index: (cell.correct + 1) % 4 });
    expect(c.score(c.ids[1])).toBe(-value);
    expect(c.r().stage).toBe('open');
    c.game.playerAction(c.ids[2], { type: 'buzz' });
    c.game.playerAction(c.ids[2], { type: 'choose', index: cell.correct });
    expect(c.score(c.ids[2])).toBe(value);
    expect(c.r().stage).toBe('reveal');
    c.advance(T.revealSeconds * 1000);
    expect(c.r().stage).toBe('select');
    expect(c.r().chooser).toBe(c.ids[2]);
    c.advance(T.pickSeconds * 1000); // chooser dawdles: random cell
    expect(c.r().stage).not.toBe('select');
  });
  it('board: running out of time counts as wrong', () => {
    const c = solo(3, 'board');
    const { value } = buzzIn(c, c.ids[0]);
    c.advance(T.answerSeconds * 1000);
    expect(c.score(c.ids[0])).toBe(-value);
    expect(c.r().stage).toBe('open');
  });
  it('finale: four options, one shot, judged automatically', () => {
    const c = solo(3, 'board');
    for (const id of c.ids) c.game.hostAction({ type: 'adjust', pid: id, delta: 500 });
    c.game.state.plan = [{ kind: 'finale', opts: {}, multiplier: 1, title: 'Finale' }];
    Object.assign(c.game.state, { phase: 'intro', round: null, roundIndex: 0, auto: null });
    c.game.hostAction({ type: 'next' });
    c.ids.forEach((id, i) => c.game.playerAction(id, { type: 'wager', value: 100 * (i + 1) }));
    const right = c.r().q.correct;
    c.game.playerAction(c.ids[0], { type: 'choose', index: right });
    c.game.playerAction(c.ids[0], { type: 'choose', index: (right + 1) % 4 }); // too late
    c.game.playerAction(c.ids[1], { type: 'choose', index: (right + 1) % 4 });
    c.advance(SCORING.finale.answerSeconds * 1000); // third never answers
    expect(c.r().stage).toBe('reveal');
    expect(c.ids.map(c.score)).toEqual([667, 300, 200]); // 100 was raised to the minimum of 167
    c.advance(T.finaleRevealSeconds * 1000);
    expect(c.game.state.phase).toBe('end');
  });
  it('million: lock reveals by itself, dawdling leaves with the bank', () => {
    const c = solo(5, 'million');
    c.game.playerAction(c.ids[0], { type: 'order', order: [0, 1, 2, 3].map((i) => c.r().ff.shown.indexOf(i)) });
    c.advance(SCORING.million.fastestSeconds * 1000);
    c.advance(T.revealSeconds * 1000);
    expect(c.r().hot).toBe(c.ids[0]);
    c.game.playerAction(c.ids[0], { type: 'lock', index: c.r().q.correct });
    c.advance(T.lockedSeconds * 1000);
    expect(c.r().stage).toBe('reveal');
    c.advance(T.revealSeconds * 1000);
    expect(c.r().stage).toBe('question');
    c.advance(T.hotSeatSeconds * 1000);
    expect(c.r().outcome).toMatchObject({ pid: c.ids[0], reason: 'quit', amount: SCORING.million.ladder[0] });
  });
  it('the panel never carries question data', () => {
    for (const mode of ['board', 'million', 'smart10', 'q1', 'estimate', 'blitz'] as GameMode[]) {
      const c = solo(5, mode);
      if (mode === 'board') buzzIn(c, c.ids[0]);
      const stage = c.game.hostView('', '').stage!;
      expect(stage.answer).toBeUndefined();
      expect(stage.lines).toEqual(['Lösungen sind ausgeblendet, weil alle mitspielen.']);
      expect(stage.buttons.some((b) => b.action.type === 'judge')).toBe(false);
    }
  });
  it('pause freezes the automatic step; other actions do not restart it', () => {
    const c = solo(2, 'estimate');
    c.ids.forEach((id) => c.game.playerAction(id, { type: 'number', value: 5 }));
    const at = c.game.state.auto!.at;
    c.advance(2000);
    c.game.hostAction({ type: 'adjust', pid: c.ids[0], delta: 50 });
    expect(c.game.state.auto!.at).toBe(at);
    c.game.hostAction({ type: 'pause' });
    c.advance(60_000);
    expect(c.r().index).toBe(0);
    c.game.hostAction({ type: 'resume' });
    expect(c.game.state.auto!.at).toBe(at + 60_000);
  });
  it('with a host nothing moves on by itself', () => {
    const c = setup(2, 'estimate');
    c.ids.forEach((id) => c.game.playerAction(id, { type: 'number', value: 5 }));
    expect(c.game.deadline()).toBeNull();
    expect(c.game.tvView('', '').autoNextAt).toBeNull();
  });
});

describe('fairer Buzzer', () => {
  const { buzzWindowMs, earlyBuzzLockMs, rebuzzSeconds } = SCORING.board;
  function green(n = 3) {
    const c = setup(n, 'board');
    c.game.connected = new Set(c.ids);
    c.game.playerAction(c.r().chooser, { type: 'cell', col: 0, row: c.r().cells[0][0].dd ? 1 : 0 });
    const open = () => c.advance(c.r().deadline - c.now());
    const buzz = (i: number, reaction?: unknown) => c.game.playerAction(c.ids[i], { type: 'buzz', reaction } as any);
    return { ...c, open, buzz };
  }

  it('shortest reaction wins even when it arrives later', () => {
    const c = green();
    c.open();
    c.advance(310); c.buzz(0, 305);
    expect(c.r().stage).toBe('open');
    expect(c.game.playerView(c.ids[0]).control).toMatchObject({ state: 'locked', text: 'Gedrückt!' });
    expect(c.game.playerView(c.ids[1]).control).toMatchObject({ state: 'ready' });
    c.advance(200); c.buzz(1, 280); // pressed earlier, slow Wi-Fi
    c.advance(buzzWindowMs - 200);
    expect(c.r().buzzed).toBe(c.ids[1]);
    expect((c.game.tvView('', '').stage as any).buzzes).toEqual([{ pid: c.ids[1], ms: 280 }, { pid: c.ids[0], ms: 305 }]);
  });
  it('decides at once when every connected player has pressed', () => {
    const c = green();
    c.game.connected.delete(c.ids[2]);
    c.open();
    c.advance(400); c.buzz(0, 390); c.buzz(1, 380);
    expect(c.r().buzzed).toBe(c.ids[1]);
  });
  it('a press in the last moment still counts', () => {
    const c = green();
    c.open();
    c.advance(c.r().deadline - c.now() - 10); c.buzz(0, 7900);
    c.advance(buzzWindowMs);
    expect(c.r().buzzed).toBe(c.ids[0]);
  });
  it('pressed before green but arriving after it is a false start', () => {
    const c = green();
    c.open();
    c.advance(40); c.buzz(0, null);
    c.advance(earlyBuzzLockMs); c.buzz(0, earlyBuzzLockMs - 20); // pressed while locked
    expect(c.r().buzzes).toEqual([]);
    c.buzz(0, earlyBuzzLockMs + 10);
    c.advance(buzzWindowMs);
    expect(c.r().buzzed).toBe(c.ids[0]);
  });
  it('a wrong answer opens a fresh race without the first player', () => {
    const c = green();
    c.open();
    c.advance(300); c.buzz(0, 300); c.buzz(1, 310);
    c.advance(buzzWindowMs);
    c.game.hostAction({ type: 'judge', correct: false });
    expect(c.r()).toMatchObject({ stage: 'open', buzzes: [], deadline: c.now() + rebuzzSeconds * 1000 });
    c.advance(200); c.buzz(0, 1); c.buzz(2, 190); c.buzz(1, 150);
    expect(c.r().buzzed).toBe(c.ids[1]);
  });
  it('malformed or implausible reactions fall back to what the server saw', () => {
    for (const bad of [undefined, NaN, Infinity, '1', {}, [], 1e9]) {
      const c = green();
      c.open();
      c.advance(700);
      expect(() => c.buzz(0, bad)).not.toThrow();
      expect(c.r().buzzes).toEqual([{ pid: c.ids[0], ms: 700 }]);
    }
    const c = green();
    c.open();
    c.advance(2000); c.buzz(0, -50);
    expect(c.r().buzzes[0].ms).toBe(2000 - SCORING.lag.claimMinMs);
  });
  it('winner kicked during the window: next one gets it', () => {
    const c = green();
    c.open();
    c.advance(300); c.buzz(0, 200); c.buzz(1, 300);
    c.game.hostAction({ type: 'kick', pid: c.ids[0] });
    c.advance(buzzWindowMs);
    expect(c.r().buzzed).toBe(c.ids[1]);
  });
});

describe('faire Zeiten bei langsamer Leitung', () => {
  const L = SCORING.lag;
  /** Player 0 is far away: 600 ms there and back. */
  function far(mode: GameMode, n = 2) {
    const c = setup(n, mode);
    c.game.connected = new Set(c.ids);
    c.ids.forEach((id, i) => c.game.lag.set(id, i === 0 ? 600 : 0));
    c.game.reachable = () => true;
    c.game.cleared.set(c.ids[0], 0); // the others cannot be asked, so nobody waits for them
    return c;
  }

  it('Tempo: same reaction, same points, no matter when the answer arrives', () => {
    const c = far('blitz');
    c.game.playerAction(c.r().chooser, { type: 'category', index: 0 });
    const index = c.r().q.correct;
    c.advance(3000); c.game.playerAction(c.ids[1], { type: 'choose', index, reaction: 3000 });
    c.advance(600); c.game.playerAction(c.ids[0], { type: 'choose', index, reaction: 3000 });
    expect(c.score(c.ids[0])).toBe(blitzPoints(9000, 12000));
    expect(c.score(c.ids[0])).toBe(c.score(c.ids[1]));
  });
  it('Tempo: an answer sent in the last moment is waited for, but not forever', () => {
    const c = far('blitz');
    c.game.playerAction(c.r().chooser, { type: 'category', index: 0 });
    c.advance(12_000);
    expect(c.r().stage).toBe('question');
    expect(c.game.awaited()).toEqual([c.ids[0]]);
    c.advance(500); c.game.playerAction(c.ids[0], { type: 'choose', index: c.r().q.correct, reaction: 11_900 });
    expect(c.score(c.ids[0])).toBe(0);
    c.advance(100); // nobody left to wait for
    expect(c.r().stage).toBe('reveal');
    expect(c.score(c.ids[0])).toBe(101);
    c.advance(SCORING.revealSeconds * 1000);
    c.advance(12_000 + L.graceMaxMs - 1);
    expect(c.r().stage).toBe('question');
    c.advance(1);
    expect(c.r().stage).toBe('reveal');
  });
  it('a phone that has answered after the end cannot send anything more, and one that left is not waited for', () => {
    const c = far('blitz');
    c.game.playerAction(c.r().chooser, { type: 'category', index: 0 });
    c.game.cleared.set(c.ids[1], 0);
    c.advance(12_000);
    c.game.cleared.set(c.ids[0], c.now());
    expect(c.game.playerAction(c.ids[0], { type: 'choose', index: 0, reaction: 1 })).toBe(false);
    expect(c.game.awaited()).toEqual([c.ids[1]]);
    c.game.reachable = () => false;
    c.advance(0);
    expect(c.r().stage).toBe('reveal');
  });
  it('a pause does not count, and nobody can claim more than the connection explains', () => {
    const c = far('blitz');
    c.game.playerAction(c.r().chooser, { type: 'category', index: 0 });
    c.advance(1000);
    c.game.hostAction({ type: 'pause' }); c.advance(60_000); c.game.hostAction({ type: 'resume' });
    c.advance(4000);
    c.game.playerAction(c.ids[0], { type: 'choose', index: 0, reaction: 1 });
    c.game.playerAction(c.ids[1], { type: 'choose', index: 0, reaction: NaN });
    expect(12_000 - c.r().answers[c.ids[0]].msLeft).toBe(5000 - 1200); // twice the measured delay
    expect(12_000 - c.r().answers[c.ids[1]].msLeft).toBe(5000);
  });
  it('Auswahlfrage: whoever sorted faster gets the seat, even when it arrives later', () => {
    const c = far('million');
    const order = [0, 1, 2, 3].map((pos) => c.r().ff.shown.indexOf(pos));
    c.advance(5000); c.game.playerAction(c.ids[1], { type: 'order', order, reaction: 4990 });
    c.advance(400); c.game.playerAction(c.ids[0], { type: 'order', order, reaction: 4800 });
    expect(c.r().hot).toBe(c.ids[0]);
    expect(c.r().ffAnswers[c.ids[0]].ms).toBe(4800);
  });
  it('Mitraten: a tip on its way when the hot seat locks in still counts, a late one does not', () => {
    const c = far('million', 3);
    c.game.hostAction({ type: 'next' });
    const hot = c.ids[1];
    c.r().hot = hot;
    c.game.hostAction({ type: 'next' });
    c.game.playerAction(hot, { type: 'lock', index: c.r().q.correct });
    c.advance(300);
    c.game.playerAction(c.ids[0], { type: 'choose', index: 1 });
    c.game.playerAction(c.ids[2], { type: 'choose', index: 1 });
    expect(c.r().playAlong).toEqual({ [c.ids[0]]: 1 });
    c.advance(400); c.game.playerAction(c.ids[0], { type: 'choose', index: 2 });
    expect(c.r().playAlong).toEqual({ [c.ids[0]]: 1 });
  });
  it('Q1: the hints this phone was showing decide', () => {
    const lock = (wait: number, shown: unknown) => {
      const c = far('q1');
      c.game.hostAction({ type: 'next' }); // second hint
      c.advance(wait);
      c.game.playerAction(c.ids[0], { type: 'q1', answer: 0, falseHint: null, shown } as any);
      return c.r().locks[c.ids[0]].shown;
    };
    expect(lock(500, 1)).toBe(1);
    expect(lock(500, 2)).toBe(2);
    expect(lock(3000, 1)).toBe(2); // it must have seen the second hint by now
    for (const bad of [undefined, 0, -1, '1', NaN]) expect(lock(500, bad)).toBe(2);
  });
  it('Buzzer: the window waits for the slow phone', () => {
    const c = far('board', 3);
    c.game.playerAction(c.r().chooser, { type: 'cell', col: 0, row: c.r().cells[0][0].dd ? 1 : 0 });
    c.advance(c.r().deadline - c.now());
    expect(c.r().stage).toBe('open'); // nobody can press yet, so nothing to wait for
    c.advance(400); c.game.playerAction(c.ids[1], { type: 'buzz', reaction: 400 });
    c.advance(550);
    expect(c.r().stage).toBe('open');
    expect(c.game.deadline()! - c.r().deadline).toBe(L.graceBuzzerMs);
    c.game.playerAction(c.ids[0], { type: 'buzz', reaction: 350 });
    c.advance(SCORING.board.buzzWindowMs);
    expect(c.r().buzzed).toBe(c.ids[0]);
  });
});

describe('between rounds', () => {
  it('the TV learns where everyone stood before the round, also after an undo', () => {
    const { game, ids: [a, b] } = setup(2);
    const tv = () => game.tvView('http://x/play', '');
    const toScores = () => { for (let i = 0; i < 400 && game.state.phase === 'round'; i++) game.hostAction({ type: 'next' }); };
    expect(tv().before).toBeNull();
    game.hostAction({ type: 'adjust', pid: a, delta: 300 });
    toScores();
    expect(tv()).toMatchObject({ phase: 'scores', before: { [a]: 0, [b]: 0 } });
    game.hostAction({ type: 'next' }); // scores -> intro
    expect(tv().before).toBeNull();
    game.hostAction({ type: 'next' }); // intro -> round
    expect(game.state.roundScores).toMatchObject({ [a]: 300, [b]: 0 });
    game.hostAction({ type: 'undo' });
    game.hostAction({ type: 'undo' });
    expect(tv()).toMatchObject({ phase: 'scores', before: { [a]: 0, [b]: 0 } });
  });
});

describe('gemeinsamer Zeitpunkt', () => {
  const LEAD = 400;
  function shared(n: number, mode: GameMode, extra: Partial<GameSettings> = {}) {
    const g = setup(0, mode, extra);
    g.game.lead = LEAD;
    const ids = Array.from({ length: n }, (_, i) => g.game.join(`P${i}`, '🙂').id);
    ids.forEach((id) => g.game.connected.add(id));
    g.game.hostAction({ type: 'start', settings: { mode, length: 'short', shuffle: false, disabled: [], ...extra } });
    g.game.hostAction({ type: 'next' });
    return { ...g, ids };
  }

  it('TV and phones get the same moment, the host sees everything at once', () => {
    const { game, ids, now } = shared(2, 'estimate');
    expect(game.tvView('', '').showAt).toBe(now() + LEAD);
    for (const id of ids) expect(game.playerView(id).showAt).toBe(now() + LEAD);
    expect(game.hostView('', '').showAt).toBe(0);
  });

  it('the time to answer starts when the question is visible', () => {
    const { game, ids, r, now, advance, score } = shared(2, 'blitz');
    game.playerAction(r().chooser, { type: 'category', index: 0 });
    expect(r().deadline).toBe(now() + LEAD + SCORING.blitz.seconds * 1000);
    advance(LEAD + 1000);
    for (const id of ids) game.playerAction(id, { type: 'choose', index: r().q.correct, reaction: 1000 });
    expect(score(ids[0])).toBe(blitzPoints(11_000, 12_000));
    expect(game.tvView('', '').showAt).toBe(now() + LEAD); // the solution comes together, too
  });

  it('answers that do not change the screen for everybody are shown at once', () => {
    const { game, ids, r, now, advance } = shared(2, 'blitz');
    game.playerAction(r().chooser, { type: 'category', index: 0 });
    advance(LEAD + 1000);
    game.playerAction(ids[0], { type: 'choose', index: 0, reaction: 900 });
    expect(game.playerView(ids[0]).showAt).toBeLessThan(now());
  });

  it('buzzer: pressing between the opening and green is a false start with its full lock', () => {
    const { game, ids, r, now } = shared(2, 'board');
    game.playerAction(r().chooser, { type: 'cell', col: 0, row: 0 });
    game.playerAction(ids[0], { type: 'buzz', reaction: null }); // while reading
    game.hostAction({ type: 'next' }); // open now
    const green = now() + LEAD;
    expect(r().openedAt).toBe(green);
    game.playerAction(ids[1], { type: 'buzz', reaction: null }); // before green
    expect(r().buzzes).toEqual([]);
    for (const id of ids) expect(r().lockedUntil[id]).toBe(green + SCORING.board.earlyBuzzLockMs);
  });
});

describe('Bereit-Check und Vorausschicken', () => {
  const READY = SCORING.ready;
  const TRIP = 100;
  /** Like on the server: devices confirm their screens. The first screen of the round is already visible. */
  function live(n: number, mode: GameMode, extra: Partial<GameSettings> = {}) {
    const g = setup(0, mode, extra);
    g.game.waits = true;
    g.game.trip = TRIP;
    g.game.tvs.add('tv:1');
    const ids = Array.from({ length: n }, (_, i) => g.game.join(`P${i}`, '🙂').id);
    ids.forEach((id) => g.game.connected.add(id));
    const all = ['tv:1', ...ids];
    const arrive = (keys = all) => keys.forEach((k) => g.game.arrived(k, g.game.state.screen!));
    g.game.hostAction({ type: 'start', settings: { mode, length: 'short', shuffle: false, disabled: [], ...extra } });
    g.game.hostAction({ type: 'next' });
    return { ...g, ids, all, arrive };
  }

  it('a new question stays hidden until everybody has it, then the time starts', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'estimate');
    expect(game.playerView(ids[0])).toMatchObject({ held: true });
    advance(700);
    arrive(['tv:1', ids[0]]);
    expect(game.waitingFor()).toEqual(['P1']);
    expect(game.playerView(ids[0]).held).toBe(true);
    arrive([ids[1]]);
    expect(game.playerView(ids[0])).toMatchObject({ held: false, showAt: now() + TRIP });
    expect(r().deadline).toBe(now() + TRIP + SCORING.estimate.seconds * 1000);
  });

  it('waits only so long, and not again for whoever is still missing', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'estimate');
    arrive(['tv:1', ids[0]]);
    advance(READY.question - 1);
    expect(game.state.gate).not.toBeNull();
    advance(1);
    expect(game.playerView(ids[0])).toMatchObject({ held: false, showAt: now() + TRIP });
    expect(r().deadline).toBe(now() + TRIP + SCORING.estimate.seconds * 1000);
    advance(TRIP);
    game.hostAction({ type: 'skip' }); // another question
    expect(game.waitingFor()).toEqual(['P0', 'Fernseher']);
    arrive([ids[1]]); // back again
    arrive(['tv:1', ids[0]]);
    game.hostAction({ type: 'skip' });
    expect(game.waitingFor()).toEqual(['P0', 'P1', 'Fernseher']);
  });

  it('the host can go on without the missing ones; "next" never skips a question nobody has seen', () => {
    for (const type of ['goAhead', 'next'] as const) {
      const { game, r, now } = live(2, 'estimate');
      game.hostAction({ type });
      expect(game.state.gate).toBeNull();
      expect(game.state.showAt).toBe(now() + TRIP);
      expect(r().stage).toBe('question');
    }
  });

  it('a removed player does not hold up the game', () => {
    const { game, ids, arrive } = live(2, 'estimate');
    arrive(['tv:1', ids[0]]);
    game.hostAction({ type: 'kick', pid: ids[1] });
    expect(game.state.gate).toBeNull();
  });

  it('solutions are neither held nor sent ahead', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'estimate');
    arrive();
    advance(TRIP + SCORING.estimate.seconds * 1000 - 1);
    expect(r().stage).toBe('question');
    advance(1);
    expect(r().stage).toBe('reveal');
    expect(game.playerView(ids[0])).toMatchObject({ held: false, showAt: now() });
  });

  it('the buzzer is prepared while everybody reads and turns green at the planned moment', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'board');
    arrive(); advance(TRIP);
    game.playerAction(r().chooser, { type: 'cell', col: 0, row: 0 });
    arrive(); advance(TRIP);
    const green = r().openAt;
    advance(green - READY.aheadMs - now());
    expect(r().stage).toBe('open');
    expect(game.playerView(ids[0])).toMatchObject({ held: true, showAt: green });
    expect(game.hostView('', '').showAt).toBe(green); // nor does the host's panel run ahead
    arrive();
    expect(game.playerView(ids[0])).toMatchObject({ held: false, showAt: green });
    advance(500);
    game.playerAction(ids[0], { type: 'buzz', reaction: 40 }); // much too early, whatever the phone says
    expect(r().buzzes).toEqual([]);
    expect(r().lockedUntil[ids[0]]).toBe(green + SCORING.board.earlyBuzzLockMs);
    advance(green - now() + 300);
    game.playerAction(ids[1], { type: 'buzz', reaction: 290 });
    expect(r().buzzes).toEqual([{ pid: ids[1], ms: 290 }]);
  });

  it('"open the buzzer now" also works once it is prepared', () => {
    const { game, r, now, advance, arrive } = live(2, 'board');
    arrive(); advance(TRIP);
    game.playerAction(r().chooser, { type: 'cell', col: 0, row: 0 });
    arrive(); advance(TRIP);
    advance(r().openAt - READY.aheadMs - now());
    arrive();
    game.hostAction({ type: 'next' });
    expect(r()).toMatchObject({ stage: 'open', openedAt: now() + TRIP, deadline: now() + TRIP + SCORING.board.buzzSeconds * 1000 });
  });

  it('a prepared hint does not lower the points before it appears, nor is it skipped', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'q1');
    arrive(); advance(TRIP);
    advance(SCORING.q1.hintSeconds * 1000 - READY.aheadMs);
    expect(r().shown).toBe(2);
    const visible = game.state.showAt!;
    expect(visible).toBe(now() + READY.aheadMs);
    for (const id of ids) game.playerAction(id, { type: 'q1', answer: 0, falseHint: null, shown: 1 });
    expect(r().locks[ids[0]].shown).toBe(1);
    expect(r().shown).toBe(2);
    expect(r().deadline).toBe(visible + SCORING.q1.fastHintSeconds * 1000);
  });

  it('without a host the next question is there before the solution leaves the screen', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'estimate', { noHost: true });
    arrive(); advance(TRIP);
    for (const id of ids) game.playerAction(id, { type: 'number', value: 5 });
    const due = game.tvView('', '').autoNextAt!;
    expect(due).toBe(now() + SCORING.noHost.revealSeconds * 1000);
    advance(due - READY.aheadMs - now());
    expect(r()).toMatchObject({ stage: 'question', index: 1 });
    arrive();
    expect(game.state.showAt).toBe(due);
    expect(r().deadline).toBe(due + SCORING.estimate.seconds * 1000);
  });

  it('a pause stops the waiting; afterwards everything is as far away as before', () => {
    const { game, ids, now, advance, arrive } = live(2, 'estimate');
    arrive(['tv:1', ids[0]]);
    advance(1000);
    game.hostAction({ type: 'pause' });
    advance(60_000);
    arrive([ids[1]]);
    expect(game.playerView(ids[0])).toMatchObject({ held: true, paused: true });
    game.hostAction({ type: 'resume' });
    expect(game.playerView(ids[0])).toMatchObject({ held: false, paused: false, showAt: now() + TRIP });
  });

  it('a late tap counts for its own question only', () => {
    const { game, ids, r, advance, arrive } = live(2, 'estimate');
    arrive(); advance(TRIP);
    const { ticket } = game.playerView(ids[0]);
    expect(game.playerAction(ids[0], { type: 'number', value: 5 }, ticket)).toBe(true);
    game.hostAction({ type: 'skip' });
    expect(game.playerAction(ids[1], { type: 'number', value: 5 }, ticket)).toBe(false);
    expect(r().guesses).toEqual({});
  });

  it('after a broken connection the time still counts from the tap, as far as the server saw it break', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'blitz');
    arrive(); advance(TRIP);
    game.playerAction(r().chooser, { type: 'category', index: 0 });
    arrive(); advance(game.state.showAt! - now() + 6000);
    game.outage.set(ids[0], 5000);
    for (const id of ids) game.playerAction(id, { type: 'choose', index: 0, reaction: 1200 });
    expect(r().answers[ids[0]].msLeft).toBe(12_000 - 1200);
    expect(r().answers[ids[1]].msLeft).toBe(12_000 - 5500); // was never gone: only the usual allowance
  });

  it('phones get nothing they do not draw', () => {
    const { game, ids, r, now, advance, arrive } = live(3, 'blitz');
    arrive(); advance(TRIP);
    game.playerAction(r().chooser, { type: 'category', index: 0 });
    arrive(); advance(game.state.showAt! - now() + 1000);
    const before = game.playerView(ids[2]);
    game.playerAction(ids[0], { type: 'choose', index: 0 });
    expect(game.playerView(ids[2])).toEqual(before); // others' answers are no news for this phone
    expect(JSON.stringify(before).length).toBeLessThan(900);
  });

  it('without any phone the clock stands still, and nobody loses time', () => {
    const { game, ids, r, now, advance, arrive } = live(2, 'estimate');
    arrive(); advance(TRIP);
    advance(10_000);
    const left = r().deadline - now();
    expect(game.phonesGone()).toBe(true);
    expect(game.tvView('', '')).toMatchObject({ paused: true, noPhones: true });
    advance(60_000);
    expect(r().stage).toBe('question');
    expect(game.phonesBack()).toBe(true);
    expect(r().deadline - now()).toBe(left);
    expect(game.runningSince(now() - 65_000)).toBe(5000); // the pause does not count as being cut off
    expect(game.phonesBack()).toBe(false);
  });

  it('a tap that arrives first ends that pause and counts; a pause by the host stays', () => {
    const { game, ids, r, advance, arrive } = live(2, 'estimate');
    arrive(); advance(TRIP);
    game.phonesGone();
    advance(5000);
    expect(game.playerAction(ids[0], { type: 'number', value: 7 })).toBe(true);
    expect(r().guesses[ids[0]]).toBe(7);
    game.hostAction({ type: 'pause' });
    expect(game.phonesGone()).toBe(false);
    expect(game.phonesBack()).toBe(false);
    expect(game.playerAction(ids[0], { type: 'number', value: 8 })).toBe(false);
  });

  it('nothing to stop where no clock is running', () => {
    const { game } = setup(2);
    game.hostAction({ type: 'toLobby' });
    expect(game.phonesGone()).toBe(false);
  });

  it('asking to join twice with the same key makes one player', () => {
    const { game } = setup(0);
    const key = 'ab'.repeat(12);
    expect(game.join('Tobi', '🦊', key)).toBe(game.join('Tobi', '🦊', key));
    expect(game.byToken(key)?.name).toBe('Tobi');
    expect(game.join('Tobi', '🦊').name).toBe('Tobi 2');
  });

  it('a new phone takes over the seat: same player and points, the old phone is out', () => {
    const c = setup(2, 'estimate');
    const [p] = c.game.state.players;
    p.score = 450;
    const old = p.token;
    const key = 'cd'.repeat(12);
    expect(c.game.named(' p0 ')).toBe(p);
    expect(c.game.takeOver(p, key).id).toBe(c.ids[0]);
    expect(c.game.byToken(old)).toBeUndefined();
    expect(c.game.join('P0', '🙂', key)).toBe(p); // asked again after a broken connection
    expect(c.game.state.players).toHaveLength(2);
    expect(c.game.playerAction(c.ids[0], { type: 'number', value: 7 })).toBe(true);
    expect(p.score).toBe(450);
  });
});

describe('Ultimate Mittel: ausgewogenere Runden', () => {
  /** A medium game that stands at the first round of this kind, with the multiplier that round has there. */
  function medium(kind: string, n = 3, extra: Partial<GameSettings> = {}) {
    let t = 1_000_000;
    const game = new Game({ catalog: fakeCatalog(7), now: () => t, random: seeded(3) });
    const ids = Array.from({ length: n }, (_, i) => game.join(`P${i}`, '🙂').id);
    game.hostAction({ type: 'start', settings: { mode: 'ultimate', length: 'medium', shuffle: false, disabled: [], ...extra } });
    game.state.roundIndex = game.state.plan.findIndex((p) => p.kind === kind);
    const intro = game.tvView('', '').round!;
    game.hostAction({ type: 'next' });
    const score = (pid: string) => game.state.players.find((p) => p.id === pid)!.score;
    return { game, ids, intro, r: () => game.state.round as any, score, mult: game.state.plan[game.state.roundIndex].multiplier, advance: (ms: number) => { t += ms; game.tick(); } };
  }
  const openDoppelpack = (c: ReturnType<typeof medium>) => {
    const col = c.r().cells.findIndex((cl: any[]) => cl.some((x) => x.dd));
    const chooser = c.r().chooser;
    c.game.playerAction(chooser, { type: 'cell', col, row: c.r().cells[col].findIndex((x: any) => x.dd) });
    return chooser;
  };

  it('smaller boards, more short questions', () => {
    const plan = buildPlan({ mode: 'ultimate', length: 'medium', shuffle: false, disabled: [] });
    expect(plan.map((r) => r.opts)).toEqual([{ count: 7 }, { columns: 4 }, { count: 5 }, { seats: 2 }, { count: 3 }, { count: 5 }, { columns: 4 }, {}]);
    expect(medium('board').r().cells).toHaveLength(4);
  });
  it('only medium Ultimate has values of its own, in any order of the rounds', () => {
    for (const mode of ['ultimate', 'board', 'million', 'smart10', 'q1', 'estimate', 'blitz'] as GameMode[]) {
      for (const length of ['short', 'medium', 'long'] as const) {
        for (const shuffle of [false, true]) {
          const rounds = buildPlan({ mode, length, shuffle, disabled: [] }, seeded(4)).filter((r) => r.kind !== 'finale');
          const own = mode === 'ultimate' && length === 'medium';
          expect(rounds.every((r) => (own ? r.points === MEDIUM_POINTS : r.points === undefined))).toBe(true);
          if (!own) expect(rounds.filter((r) => r.kind === 'board').every((r) => r.opts.columns === 6)).toBe(true);
        }
      }
    }
  });
  it('Tempo: 200 plus up to 200', () => {
    const c = medium('blitz');
    c.game.playerAction(c.r().chooser, { type: 'category', index: 0 });
    for (const id of c.ids) c.game.playerAction(id, { type: 'choose', index: c.r().q.correct, reaction: 0 });
    expect(c.score(c.ids[0])).toBe(400 * c.mult);
    expect(c.intro.subtitle).toBe('Bis zu 400 Punkte pro Frage');
    expect(c.intro.rules).toContain('Richtig = 200 Punkte + bis zu 200 Tempo-Bonus.');
  });
  it('Zehn auf einen Streich: a chip is worth 250', () => {
    const c = medium('smart10');
    const pid = c.r().turn;
    c.game.playerAction(pid, { type: 'smart10', item: 0, answer: c.r().q.items[0].answer });
    while (c.r().stage !== 'question-end') c.game.hostAction({ type: 'next' }); // everybody passes
    expect(c.score(pid)).toBe(250 * c.mult);
    expect(c.intro.rules).toContain('Richtig = 1 Chip (250 Punkte). Weitermachen oder passen.');
  });
  it('Die Million: guessing along earns 100, and the phone says so', () => {
    const c = medium('million');
    c.game.hostAction({ type: 'next' });
    c.game.hostAction({ type: 'next' });
    const other = c.ids.find((id) => id !== c.r().hot)!;
    expect(c.game.playerView(other).control).toMatchObject({ hint: `+${100 * c.mult} wenn richtig – geheim` });
    c.game.playerAction(other, { type: 'choose', index: c.r().q.correct });
    c.game.playerAction(c.r().hot, { type: 'lock', index: c.r().q.correct });
    c.game.hostAction({ type: 'next' });
    expect(c.score(other)).toBe(100 * c.mult);
    expect(c.intro.rules).toContain('Alle anderen raten mit: +100 pro richtiger Antwort.');
  });
  it('Doppelpack: at most 1000 × multiplier, however many points somebody has', () => {
    const c = medium('board');
    for (const p of c.game.state.players) p.score = 8000;
    const chooser = openDoppelpack(c);
    expect(c.game.playerView(chooser).control).toMatchObject({ ui: 'wager', max: 1000 * c.mult, limited: true });
    c.game.playerAction(chooser, { type: 'wager', value: 8000 });
    expect(c.r().wager).toBe(1000 * c.mult);
    expect(c.intro.subtitle).toBe('4 Kategorien · 20 Felder');
    expect(c.intro.rules.at(-1)).toMatch(/höchstens 1.?000 Punkte/);
    // twice as much on the board that counts twice; with few points it is still 500 × multiplier
    const late = medium('board', 3, { disabled: ['blitz', 'estimate', 'million', 'smart10', 'q1'] });
    late.game.state.plan[late.game.state.roundIndex].multiplier = 2;
    late.game.state.players.forEach((p) => { p.score = 8000; });
    expect(late.game.tvView('', '').round!.rules.at(-1)).toMatch(/höchstens 2.?000 Punkte/);
    expect(late.game.playerView(openDoppelpack(late)).control).toMatchObject({ max: 2000 });
    const poor = medium('board');
    const control = poor.game.playerView(openDoppelpack(poor)).control;
    expect(control).toMatchObject({ max: 500 * poor.mult });
    expect(control).not.toHaveProperty('limited'); // the button may say "Alles"
  });
  it('a medium game saved before keeps the values it was started with', () => {
    const c = medium('board');
    for (const r of c.game.state.plan) delete r.points; // as older versions saved it
    for (const p of c.game.state.players) p.score = 8000;
    const old = new Game({ catalog: fakeCatalog(7), now: () => 1_000_000 }, JSON.parse(JSON.stringify(c.game.state)));
    const chooser = openDoppelpack({ ...c, game: old, r: () => old.state.round as any });
    expect(old.playerView(chooser).control).toMatchObject({ max: 8000 });
  });
});
