import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Game } from './game.ts';
import { Catalog, QUESTION_TYPES, loadCatalog } from './questions.ts';
import { fakeQuestions, seeded } from './testing/fakeCatalog.ts';

const dirs: string[] = [];
function folder(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eq-own-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const template = fs.readFileSync(path.resolve(import.meta.dirname, '../eigene-fragen/_vorlage.json'), 'utf8');
const mc = (prompt: string, extra = {}) => ({ type: 'mc', prompt, answer: 'A', wrong: ['B', 'C', 'D'], ...extra });
const json = (questions: unknown[], head = {}) => JSON.stringify({ ...head, questions });

describe('own questions', () => {
  it('the template loads as it is, once copied', () => {
    const r = loadCatalog(folder({ 'meine.json': template }), { own: true });
    expect(r.warnings).toEqual([]);
    expect(r.questions.map((q) => q.type).sort()).toEqual([...QUESTION_TYPES].sort());
    expect(r.questions.every((q) => q.own && q.id.startsWith('eigen-meine-'))).toBe(true);
  });

  it('skips templates, fills in what may be left out, survives a byte order mark', () => {
    const r = loadCatalog(folder({ '_vorlage.json': template, 'Oma Feier.json': '\uFEFF' + json([mc('X?')]) }), { own: true });
    expect(r.warnings).toEqual([]);
    expect(r.categories).toEqual([{ slug: 'eigen-oma-feier', name: 'Oma Feier', emoji: '⭐' }]);
    expect(r.questions).toHaveLength(1);
    expect(r.questions[0].difficulty).toBe(2);
  });

  it('ids follow the content, not the position', () => {
    const ids = (qs: unknown[]) => loadCatalog(folder({ 'a.json': json(qs) }), { own: true }).questions.map((q) => q.id);
    expect(ids([mc('1?'), mc('2?')])).toEqual(ids([mc('2?'), mc('1?')]).reverse());
  });

  it('says which question and which field is wrong, and keeps the rest', () => {
    const r = loadCatalog(folder({ 'a.json': json([mc('Gut?'), mc('Schlecht?', { wrong: ['B'] }), { type: 'quatsch' }, mc('Gut?')]), 'kaputt.json': '{ "questions": [' }), { own: true });
    expect(r.questions).toHaveLength(1);
    expect(r.warnings).toHaveLength(4);
    expect(r.warnings[0]).toMatch(/a\.json: Frage 2 \(„Schlecht\?“\).*"wrong".*genau 3/);
    expect(r.warnings[1]).toMatch(/Frage 3 – "type" muss/);
    expect(r.warnings[2]).toMatch(/doppelt/);
    expect(r.warnings[3]).toMatch(/kaputt\.json: kein gültiges JSON/);
  });

  it('a missing folder is fine', () => {
    expect(loadCatalog('/gibt/es/nicht', { own: true }).warnings).toEqual([]);
  });

  it('come first only when wanted', () => {
    const builtIn = folder({ 'b.json': json(Array.from({ length: 50 }, (_, i) => mc(`B${i}?`, { id: `b${i}`, difficulty: 2 })), { category: 'B', slug: 'b' }) });
    const loaded = loadCatalog(folder({ 'a.json': json([mc('1?'), mc('2?')]) }), { own: true, into: loadCatalog(builtIn) });
    const draw = (ownFirst: boolean) => {
      const c = new Catalog(loaded.questions, loaded.categories, new Set(), new Set(), seeded(5));
      c.ownFirst = ownFirst;
      return [1, 2, 3].map(() => !!c.take('mc')!.own);
    };
    expect(draw(true)).toEqual([true, true, false]);
    expect(draw(false)).not.toEqual([true, true, false]);
  });

  it('in the game: own column on the board, own questions in Tempo without a category choice', () => {
    const own = folder({ 'a.json': json([1, 2, 3, 4, 5].flatMap((d) => [1, 2, 3].map((i) => mc(`Eigen ${d}/${i}?`, { difficulty: d })))) });
    for (const mode of ['board', 'blitz'] as const) {
      const fake = fakeQuestions(10);
      const loaded = loadCatalog(own, { own: true, into: { ...fake, warnings: [] } });
      const game = new Game({ catalog: new Catalog(loaded.questions, loaded.categories, new Set(), new Set(), seeded(2)), now: () => 1000, random: seeded(4) });
      game.join('P', '🙂');
      game.hostAction({ type: 'start', settings: { mode, length: 'short', shuffle: false, disabled: [] } });
      game.hostAction({ type: 'next' });
      const round = game.state.round as any;
      if (mode === 'board') expect(round.categories[0].slug).toBe('eigen-a');
      else {
        expect(round.stage).toBe('question');
        expect(round.q.prompt).toMatch(/^Eigen/);
      }
    }
  });
});
