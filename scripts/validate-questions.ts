// Checks the catalog exactly the way the server loads it and prints what a game can draw from.
// Usage: npm run validate   (QUESTIONS_DIR=… to check another folder)
import path from 'node:path';
import { Catalog, QUESTION_TYPES, loadCatalog } from '../server/questions.ts';

const dir = path.resolve(import.meta.dirname, '..', process.env.QUESTIONS_DIR ?? 'questions');
const ownDir = path.resolve(import.meta.dirname, '..', process.env.OWN_QUESTIONS_DIR ?? 'eigene-fragen');
const { questions, categories, warnings } = loadCatalog(ownDir, { own: true, into: loadCatalog(dir) });
const catalog = new Catalog(questions, categories);

for (const w of warnings) console.warn('⚠️ ', w);
console.log(`\n${questions.length} gültige Fragen in ${categories.length} Kategorien (${dir})\n`);
console.log(['Kategorie'.padEnd(28), ...QUESTION_TYPES.map((t) => t.padStart(8)), '  Board?'].join(''));
for (const c of categories) {
  const counts = QUESTION_TYPES.map((t) => String(catalog.count(t, (q) => q.categorySlug === c.slug, false)).padStart(8));
  const board = catalog.boardCategories().some((b) => b.slug === c.slug) ? '  ✔︎' : '  ✘ (je 1 mc pro Schwierigkeit 1–5 fehlt)';
  console.log([`${c.emoji} ${c.name}`.padEnd(28), ...counts, board].join(''));
}
const stats = catalog.stats();
console.log(`\nEigene Fragen (${ownDir}): ${stats.own.total}`);
console.log('\nGesamt:', QUESTION_TYPES.map((t) => `${t} ${stats.questions[t]}`).join(' · '));
const boardCats = catalog.boardCategories().length;
if (boardCats < 6) console.warn(`⚠️  Nur ${boardCats} Kategorien taugen fürs Board (6 nötig).`);
process.exit(warnings.length ? 1 : 0);
