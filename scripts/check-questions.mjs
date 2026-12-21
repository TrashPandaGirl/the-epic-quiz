#!/usr/bin/env node
// Prüft den Fragenkatalog in questions/*.json gegen das Schema (siehe shared/types.ts).
// Aufruf: node scripts/check-questions.mjs [ordner]   → Exit-Code 1 bei Fehlern.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.resolve(process.argv[2] ?? path.join(root, 'questions'));

const TYPES = ['mc', 'estimate', 'order', 'smart10', 'q1'];
const TARGET = { mc: 30, estimate: 4, order: 2, smart10: 2, q1: 3 };
const MC_PER_DIFFICULTY = 6;
const KEYS = {
  mc: { req: ['id', 'type', 'difficulty', 'prompt', 'answer', 'wrong'], opt: ['note'] },
  estimate: { req: ['id', 'type', 'difficulty', 'prompt', 'answer', 'unit'], opt: [] },
  order: { req: ['id', 'type', 'difficulty', 'prompt', 'items'], opt: [] },
  smart10: { req: ['id', 'type', 'difficulty', 'prompt', 'answerKind', 'items'], opt: ['choices'] },
  q1: { req: ['id', 'type', 'difficulty', 'answer', 'hints', 'falseHint', 'wrong'], opt: [] },
};

const errors = [];
const warnings = [];
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
const strArray = (v, n) => Array.isArray(v) && v.length === n && v.every(isStr);
const distinct = (arr) => new Set(arr.map(norm)).size === arr.length;

const ids = new Map(); // id -> file
const prompts = new Map(); // normalized prompt -> id
const summary = [];

if (!fs.existsSync(dir)) {
  console.error(`Ordner ${dir} fehlt`);
  process.exit(1);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
if (files.length === 0) errors.push(`${dir}: keine .json-Dateien`);

for (const file of files) {
  const err = (msg) => errors.push(`${file}: ${msg}`);
  const warn = (msg) => warnings.push(`${file}: ${msg}`);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch (e) {
    err(`kein gültiges JSON (${e.message})`);
    continue;
  }
  const { category, slug, emoji, questions } = data ?? {};
  if (!isStr(category)) err('"category" fehlt');
  if (!isStr(slug) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) err(`"slug" ungültig: ${slug}`);
  else if (file !== `${slug}.json`) err(`Dateiname passt nicht zum slug "${slug}"`);
  if (!isStr(emoji)) err('"emoji" fehlt');
  for (const k of Object.keys(data ?? {})) if (!['category', 'slug', 'emoji', 'questions'].includes(k)) err(`unbekannter Schlüssel "${k}" im Dateikopf`);
  if (!Array.isArray(questions)) {
    err('"questions" ist kein Array');
    continue;
  }

  const count = Object.fromEntries(TYPES.map((t) => [t, 0]));
  const mcByDiff = [0, 0, 0, 0, 0];

  questions.forEach((q, i) => {
    const where = q?.id ?? `#${i}`;
    const e = (msg) => err(`${where}: ${msg}`);
    if (!q || typeof q !== 'object') return e('keine Frage');
    if (!TYPES.includes(q.type)) return e(`unbekannter type "${q.type}"`);
    count[q.type]++;

    const { req, opt } = KEYS[q.type];
    for (const k of req) if (!(k in q)) e(`Feld "${k}" fehlt`);
    for (const k of Object.keys(q)) if (!req.includes(k) && !opt.includes(k)) e(`unbekanntes Feld "${k}"`);

    // id
    if (!isStr(q.id)) e('id fehlt');
    else {
      if (!new RegExp(`^${slug}-${q.type}-\\d{3}$`).test(q.id)) e(`id sollte "${slug}-${q.type}-nnn" sein`);
      if (ids.has(q.id)) e(`doppelte id (auch in ${ids.get(q.id)})`);
      ids.set(q.id, file);
    }
    if (![1, 2, 3, 4, 5].includes(q.difficulty)) e(`difficulty ${q.difficulty} nicht in 1–5`);

    // prompt (alle außer q1)
    if (q.type !== 'q1') {
      if (!isStr(q.prompt)) e('prompt fehlt');
      else {
        const p = norm(q.prompt);
        if (prompts.has(p)) e(`doppelter prompt (auch ${prompts.get(p)})`);
        prompts.set(p, q.id);
      }
    }

    switch (q.type) {
      case 'mc': {
        mcByDiff[q.difficulty - 1]++;
        if (!isStr(q.answer)) e('answer fehlt');
        else if (q.answer.length > 40) e(`answer länger als 40 Zeichen (${q.answer.length})`);
        if (!strArray(q.wrong, 3)) e('wrong muss genau 3 Strings haben');
        else {
          if (!distinct(q.wrong)) e('wrong enthält Duplikate');
          if (isStr(q.answer) && q.wrong.some((w) => norm(w) === norm(q.answer))) e('answer steht in wrong');
          if (q.wrong.some((w) => w.length > 40)) warn(`${where}: falsche Option länger als 40 Zeichen`);
        }
        if (isStr(q.prompt) && /folgend|diese[rn]? (antwort|option)|keine der/i.test(q.prompt)) e('prompt setzt Antwortoptionen voraus');
        if ('note' in q && !isStr(q.note)) e('note ist leer');
        break;
      }
      case 'estimate':
        if (typeof q.answer !== 'number' || !Number.isFinite(q.answer)) e('answer muss eine Zahl sein');
        if (typeof q.unit !== 'string') e('unit muss ein String sein');
        break;
      case 'order':
        if (!strArray(q.items, 4)) e('items muss genau 4 Strings haben');
        else if (!distinct(q.items)) e('items enthält Duplikate');
        break;
      case 'smart10': {
        if (!['bool', 'choice', 'number'].includes(q.answerKind)) { e(`answerKind "${q.answerKind}" ungültig`); break; }
        if (q.answerKind === 'choice') {
          if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 6 || !q.choices.every(isStr)) e('choices braucht 2–6 Strings');
          else if (!distinct(q.choices)) e('choices enthält Duplikate');
        } else if ('choices' in q) e('choices nur bei answerKind "choice"');
        if (!Array.isArray(q.items) || q.items.length !== 10) { e('items muss genau 10 Einträge haben'); break; }
        q.items.forEach((it, j) => {
          const ie = (msg) => e(`item ${j + 1}: ${msg}`);
          if (!it || !isStr(it.label)) return ie('label fehlt');
          for (const k of Object.keys(it)) if (!['label', 'answer'].includes(k)) ie(`unbekanntes Feld "${k}"`);
          if (q.answerKind === 'bool' && typeof it.answer !== 'boolean') ie('answer muss true/false sein');
          if (q.answerKind === 'number' && !Number.isInteger(it.answer)) ie('answer muss eine ganze Zahl sein');
          if (q.answerKind === 'choice' && !(Array.isArray(q.choices) && q.choices.includes(it.answer))) ie(`answer "${it.answer}" nicht in choices`);
        });
        if (!distinct(q.items.map((it) => it?.label ?? ''))) e('items enthalten doppelte labels');
        if (q.answerKind === 'bool') {
          const t = q.items.filter((it) => it?.answer === true).length;
          if (t < 3 || t > 7) e(`${t}× true – bitte mischen (ca. 4–7 true)`);
        }
        if (q.answerKind === 'choice' && Array.isArray(q.choices)) {
          const used = new Set(q.items.map((it) => it?.answer));
          if (used.size < 2) e('alle items haben dieselbe Antwort');
        }
        break;
      }
      case 'q1':
        if (!isStr(q.answer)) e('answer fehlt');
        if (!strArray(q.hints, 4)) e('hints muss genau 4 Strings haben');
        if (!Number.isInteger(q.falseHint) || q.falseHint < 0 || q.falseHint > 3) e('falseHint muss 0–3 sein');
        if (!strArray(q.wrong, 3)) e('wrong muss genau 3 Strings haben');
        else {
          if (!distinct(q.wrong)) e('wrong enthält Duplikate');
          if (isStr(q.answer) && q.wrong.some((w) => norm(w) === norm(q.answer))) e('answer steht in wrong');
        }
        if (strArray(q.hints, 4) && isStr(q.answer) && q.hints.some((h) => norm(h).includes(norm(q.answer)))) warn(`${where}: ein Hinweis verrät die Antwort`);
        break;
    }
  });

  for (const t of TYPES) if (count[t] !== TARGET[t]) err(`${count[t]} × ${t}, Ziel ${TARGET[t]}`);
  mcByDiff.forEach((n, d) => { if (n !== MC_PER_DIFFICULTY) err(`${n} × mc mit difficulty ${d + 1}, Ziel ${MC_PER_DIFFICULTY}`); });
  summary.push({ file, emoji: emoji ?? '', category: category ?? '?', ...count, mcByDiff: mcByDiff.join('/') });
}

// Zusammenfassung
const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);
console.log(`${pad('Kategorie', 30)}${TYPES.map((t) => padL(t, 9)).join('')}   mc je Stufe 1–5`);
const total = Object.fromEntries(TYPES.map((t) => [t, 0]));
for (const s of summary) {
  for (const t of TYPES) total[t] += s[t];
  console.log(`${pad(`${s.emoji} ${s.category}`, 30)}${TYPES.map((t) => padL(s[t], 9)).join('')}   ${s.mcByDiff}`);
}
console.log('-'.repeat(30 + 9 * TYPES.length + 20));
console.log(`${pad(`Summe (${summary.length} Kategorien)`, 30)}${TYPES.map((t) => padL(total[t], 9)).join('')}   = ${Object.values(total).reduce((a, b) => a + b, 0)} Fragen`);

if (warnings.length) {
  console.log(`\n${warnings.length} Warnung(en):`);
  for (const w of warnings) console.log(`  ⚠ ${w}`);
}
if (errors.length) {
  console.log(`\n${errors.length} Fehler:`);
  for (const e of errors) console.log(`  ✗ ${e}`);
  process.exit(1);
}
console.log('\n✓ Keine Fehler.');
