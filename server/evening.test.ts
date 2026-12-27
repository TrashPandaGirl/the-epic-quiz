import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CEREMONY, ceremonyStep } from '../shared/ceremony.ts';
import type { GameSettings } from '../shared/types.ts';
import { Game } from './game.ts';
import { type FinishedGame, tally } from './history.ts';
import { type Story, guessError, honors } from './honors.ts';
import { PANEL_FILE, PanelQuestions } from './ownQuestions.ts';
import { buildPlan, freshGames, minutesLabel, planMinutes } from './plan.ts';
import { Catalog, loadCatalog } from './questions.ts';
import { fakeCatalog, fakeQuestions, seeded } from './testing/fakeCatalog.ts';

const settings = (s: Partial<GameSettings> = {}): GameSettings => ({ mode: 'estimate', length: 'short', shuffle: false, disabled: [], ...s });
const at = (iso: string) => new Date(iso).getTime();

describe('tally across evenings', () => {
  const game = (id: string, scores: Record<string, number>): FinishedGame => ({ id: at(id), endedAt: at(id) + 1000, mode: 'ultimate', length: 'medium', players: Object.entries(scores).map(([name, score]) => ({ name, emoji: '🙂', score })) });

  it('counts wins tonight and in total; the evening ends at six, names ignore case', () => {
    const games = [game('2026-12-20T21:00', { Toni: 500, Kim: 900 }), game('2026-12-27T21:00', { toni: 900, Kim: 100 }), game('2026-12-28T01:30', { Toni: 700, Kim: 100, Sam: 50 })];
    expect(tally(games, at('2026-12-28T02:00'))).toEqual([
      { name: 'Toni', emoji: '🙂', tonight: 2, total: 2, games: 3 }, { name: 'Kim', emoji: '🙂', tonight: 0, total: 1, games: 3 }, { name: 'Sam', emoji: '🙂', tonight: 0, total: 0, games: 1 },
    ]);
    expect(tally(games, at('2026-12-28T20:00')).every((r) => r.tonight === 0)).toBe(true);
  });

  it('a tie counts for both, a game played alone for nobody', () => {
    expect(tally([game('2026-12-27T21:00', { A: 5, B: 5 }), game('2026-12-27T22:00', { A: 9 })], 0).map((r) => [r.name, r.total, r.games])).toEqual([['A', 1, 1], ['B', 1, 1]]);
  });

  function played() {
    let now = at('2026-12-27T21:00');
    const games: FinishedGame[] = [];
    const g = new Game({ catalog: fakeCatalog(3), now: () => now, random: seeded(3), games });
    const [a, b] = ['A', 'B'].map((n) => g.join(n, '🙂').id);
    const play = () => {
      g.hostAction({ type: 'start', settings: settings() });
      g.hostAction({ type: 'next' });
      while (g.state.phase === 'round') {
        now += 1000;
        const answer = (g.state.round as any).q.answer;
        g.playerAction(a, { type: 'number', value: answer });
        g.playerAction(b, { type: 'number', value: answer * 2 });
        g.hostAction({ type: 'next' });
      }
    };
    return { g, a, b, games, play };
  }

  it('a finished game is counted once, corrections included, and taken back with undo', () => {
    const { g, a, b, games, play } = played();
    play();
    expect(g.state.phase).toBe('end');
    expect(games).toHaveLength(1);
    expect(g.tvView('', '').wins).toEqual({ [a]: { tonight: 1, total: 1 }, [b]: { tonight: 0, total: 0 } });
    g.hostAction({ type: 'adjust', pid: b, delta: 100_000 });
    expect(games).toHaveLength(1);
    expect(g.tvView('', '').wins[b].total).toBe(1);
    g.hostAction({ type: 'undo' });
    expect(g.tvView('', '').wins[b].total).toBe(0);
    g.hostAction({ type: 'undo' }); // back into the last question
    expect(g.state.phase).toBe('round');
    expect(games).toHaveLength(0);
    g.hostAction({ type: 'next' });
    expect(games).toHaveLength(1);
    g.hostAction({ type: 'toLobby' });
    play();
    expect(games).toHaveLength(2);
  });

  it('only finished games count, and the last one can be dropped, but only in the lobby', () => {
    const { g, games, play } = played();
    g.hostAction({ type: 'start', settings: settings() });
    g.hostAction({ type: 'toLobby' });
    expect(games).toHaveLength(0);
    play();
    g.hostAction({ type: 'dropGame' });
    expect(games).toHaveLength(1);
    expect(g.hostView('', '').lastGame).toBeNull();
    expect(g.hostView('', '').tally).toEqual([]); // would give the winner away
    g.hostAction({ type: 'toLobby' });
    expect(g.hostView('', '').tally[0]).toMatchObject({ name: 'A', total: 1 });
    expect(g.hostView('', '').lastGame).toEqual({ endedAt: games[0].endedAt, winners: ['A'] });
    g.hostAction({ type: 'dropGame' });
    expect(games).toHaveLength(0);
    expect(g.hostView('', '').lastGame).toBeNull();
  });

  it('a game saved before there was a tally still ends', () => {
    const { g, games, play } = played();
    g.hostAction({ type: 'start', settings: settings() });
    delete g.state.gameId; delete g.state.story;
    g.hostAction({ type: 'next' });
    while (g.state.phase === 'round') g.hostAction({ type: 'next' });
    expect(g.tvView('', '')).toMatchObject({ honors: [], wins: {} });
    expect(games).toHaveLength(0);
    void play;
  });
});

describe('awards', () => {
  const three = (scores: number[]) => ['a', 'b', 'c'].map((id, i) => ({ id, score: scores[i] }));
  const round = (title: string, before: number[], scores: number[]): Story['rounds'][number] => ({ kind: 'blitz', title, before: { a: before[0], b: before[1], c: before[2] }, scores: { a: scores[0], b: scores[1], c: scores[2] } });

  it('fastest buzzer, best guess, comeback, strongest round', () => {
    const story: Story = {
      rounds: [round('Tempo', [0, 0, 0], [100, 300, 500]), round('Das Board', [100, 300, 500], [200, 1400, 600]), round('Finale', [200, 1400, 600], [2000, 1400, 0])],
      buzz: { pid: 'c', ms: 214 }, guess: { pid: 'b', off: 0.02, guess: 98, answer: 100, unit: 'km' },
    };
    expect(honors(story, three([2000, 1400, 0]))).toEqual([
      { pid: 'c', title: 'Schnellster Buzzer', text: '0,21 Sekunden' },
      { pid: 'b', title: 'Beste Schätzung', text: '98 geschätzt, richtig 100 km' },
      { pid: 'a', title: 'Größte Aufholjagd', text: 'Von Platz 3 auf Platz 1' },
      { pid: 'a', title: 'Stärkste Runde', text: expect.stringMatching(/^\+1.?800 bei „Finale“$/) },
    ]);
  });

  it('none for bad guesses, small climbs, people who left, or a game alone', () => {
    const story: Story = { rounds: [round('X', [0, 0, 0], [1, 2, 3])], buzz: { pid: 'gone', ms: 100 }, guess: { pid: 'a', off: 0.5, guess: 1, answer: 2, unit: '' } };
    expect(honors(story, three([1, 2, 3]))).toEqual([]);
    expect(honors({ ...story, buzz: { pid: 'a', ms: 100 } }, [{ id: 'a', score: 1 }])).toEqual([]);
    expect(honors(undefined, three([1, 2, 3]))).toEqual([]);
  });

  it('ten years off is no better than ten percent off', () => {
    expect(guessError(1890, 1900, '')).toBeCloseTo(0.1);
    expect(guessError(90, 100, 'kg')).toBeCloseTo(0.1);
    expect(guessError(0, 0, 'kg')).toBe(0);
  });

  it('the closing screen follows the winner after a while', () => {
    const revealed = CEREMONY.openMs + 1 * CEREMONY.stepMs + CEREMONY.finalMs;
    expect(ceremonyStep(revealed, 3)).toMatchObject({ shown: 3, closing: false });
    expect(ceremonyStep(revealed + CEREMONY.cheerMs, 3)).toMatchObject({ shown: 3, closing: true });
    expect(ceremonyStep(1e9, 0).closing).toBe(false);
  });
});

describe('what the panel says about a game', () => {
  const minutes = (s: Partial<GameSettings>, players = 4) => planMinutes(buildPlan(settings(s), () => 0.5), players);

  // Measured with bots on the simulated clock, 12 games each.
  it.each([
    ['ultimate', 'short', 4, 29.0], ['ultimate', 'medium', 4, 43.6], ['ultimate', 'medium', 7, 44.4], ['ultimate', 'long', 4, 62.6], ['ultimate', 'long', 2, 58.3], ['board', 'long', 4, 34.2],
    ['million', 'long', 7, 21.7], ['million', 'short', 2, 5.6], ['smart10', 'long', 4, 16.7], ['q1', 'long', 4, 10.3], ['estimate', 'short', 4, 1.8], ['blitz', 'long', 4, 6.4],
  ] as const)('%s %s with %i players takes about %d minutes', (mode, length, players, measured) => {
    expect(Math.abs(minutes({ mode, length }, players) - measured)).toBeLessThan(2.5);
  });

  it('rounds the minutes', () => {
    expect([43.6, 29, 62, 11.4, 1.8, 0.4].map(minutesLabel)).toEqual(['ca. 45 Min.', 'ca. 30 Min.', 'ca. 60 Min.', 'ca. 11 Min.', 'ca. 2 Min.', 'ca. 1 Min.']);
  });

  it('knows for how many games there are new questions', () => {
    const plan = buildPlan(settings({ mode: 'board', length: 'short' }), () => 0.5);
    const stock = { unused: { mc: 999, estimate: 0, order: 0, smart10: 0, q1: 0 }, unusedMc: [60, 60, 60, 60, 13] };
    expect(freshGames(plan, 4, stock)).toBe(2); // six of each difficulty per board
    expect(freshGames(buildPlan(settings(), () => 0.5), 4, stock)).toBe(0);
  });
});

describe('when all questions were used', () => {
  it('those asked longest ago come back first', () => {
    const { questions, categories } = fakeQuestions(3);
    const all = questions.filter((q) => q.type === 'q1').map((q) => q.id); // nine
    const c = new Catalog(questions, categories, new Set(all), new Set(), seeded(1));
    const again = [1, 2, 3].map(() => c.take('q1')!.id);
    expect(new Set(again).size).toBe(3);
    for (const id of again) expect(all.indexOf(id)).toBeLessThan(5);
    expect([...c.used].slice(-3)).toEqual(again); // now at the end of the line
  });
});

describe('own questions from the panel', () => {
  const dirs: string[] = [];
  const setup = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eq-panel-')); dirs.push(dir); return { dir, panel: new PanelQuestions(dir) }; };
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const mc = (prompt: string, extra = {}) => ({ type: 'mc', difficulty: 3, prompt, answer: 'A', wrong: ['B', 'C', 'D'], ...extra });

  it('are saved so that the game loads exactly the same', () => {
    const { dir, panel } = setup();
    panel.save(mc('  Wer?  ', { unknown: 1 }));
    panel.save({ type: 'estimate', difficulty: 2, prompt: 'Wie weit?', answer: 12.5, unit: '' });
    const loaded = loadCatalog(dir, { own: true });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.questions).toMatchObject([{ prompt: 'Wer?', own: true, difficulty: 3 }, { answer: 12.5 }]);
    expect(panel.list().map((q) => q.id)).toEqual(loaded.questions.map((q) => q.id).reverse());
    expect(fs.readFileSync(path.join(dir, PANEL_FILE), 'utf8')).not.toContain('unknown');
  });

  it('can be changed and deleted', () => {
    const { panel } = setup();
    panel.save(mc('1?')); panel.save(mc('2?')); panel.save(mc('3?'));
    const [, two] = panel.list();
    panel.save(mc('2 neu?'), two.id);
    expect(panel.list().map((q) => (q as any).prompt)).toEqual(['3?', '2 neu?', '1?']);
    const now = panel.list()[1];
    panel.save(mc('2 neu?', { difficulty: 5 }), now.id); // the same text is fine for the question itself
    panel.remove(now.id);
    expect(panel.list()).toHaveLength(2);
    expect(() => panel.remove(now.id)).toThrow(/nicht mehr/);
    expect(() => panel.save(mc('4?'), now.id)).toThrow(/nicht mehr/);
  });

  it('refuses what the game could not use', () => {
    const { dir, panel } = setup();
    panel.save(mc('1?'));
    for (const bad of [null, 'x', 5, [], {}, { type: 'mc' }, mc(''), mc('   '), mc('2?', { wrong: ['B', 'C'] }), mc('2?', { wrong: ['a', 'C', 'D'] }), mc('1?'), mc('x'.repeat(301)), { type: 'estimate', prompt: '?', answer: null }, { type: 'order', prompt: '?', items: ['a', 'a', 'b', 'c'] }, { type: '__proto__' }]) {
      expect(() => panel.save(bad)).toThrow();
    }
    expect(panel.list()).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([PANEL_FILE]);
  });

  it('never writes over a damaged file', () => {
    const { dir, panel } = setup();
    fs.writeFileSync(path.join(dir, PANEL_FILE), '{ "questions": [');
    expect(() => panel.save(mc('1?'))).toThrow(/beschädigt/);
    expect(fs.readFileSync(path.join(dir, PANEL_FILE), 'utf8')).toBe('{ "questions": [');
  });
});
