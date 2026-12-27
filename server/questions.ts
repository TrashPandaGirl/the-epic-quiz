import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Question, QuestionType } from '../shared/types.ts';

const difficulty = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);
const base = { id: z.string().min(1), difficulty };

const mc = z.object({ ...base, type: z.literal('mc'), prompt: z.string().min(1), answer: z.string().min(1), wrong: z.array(z.string().min(1)).length(3), note: z.string().optional() });
const estimate = z.object({ ...base, type: z.literal('estimate'), prompt: z.string().min(1), answer: z.number(), unit: z.string() });
const order = z.object({ ...base, type: z.literal('order'), prompt: z.string().min(1), items: z.array(z.string().min(1)).length(4) });
const smart10 = z
  .object({
    ...base, type: z.literal('smart10'), prompt: z.string().min(1),
    answerKind: z.enum(['bool', 'choice', 'number']), choices: z.array(z.string()).optional(),
    items: z.array(z.object({ label: z.string().min(1), answer: z.union([z.boolean(), z.string(), z.number()]) })).length(10),
  })
  .refine((q) => q.items.every((it) =>
    q.answerKind === 'bool' ? typeof it.answer === 'boolean'
      : q.answerKind === 'number' ? typeof it.answer === 'number'
        : typeof it.answer === 'string' && (q.choices ?? []).includes(it.answer)), 'smart10 answers do not match answerKind/choices');
const q1 = z
  .object({ ...base, type: z.literal('q1'), answer: z.string().min(1), hints: z.array(z.string().min(1)).length(4), falseHint: z.number().int().min(0).max(3), wrong: z.array(z.string().min(1)).length(3) });
const SCHEMAS = { mc, estimate, order, smart10, q1 };

const file = z.object({ category: z.string().min(1), slug: z.string().min(1), emoji: z.string().optional(), questions: z.array(z.unknown()) });

export const QUESTION_TYPES: QuestionType[] = ['mc', 'estimate', 'order', 'smart10', 'q1'];

export interface CategoryInfo { slug: string; name: string; emoji: string }

/** What to tell someone who is not a programmer when a field is wrong. */
const FIELD_HELP: Record<string, string> = {
  prompt: 'die Frage als Text',
  answer: 'die richtige Antwort (bei "estimate" eine Zahl ohne Anführungszeichen, sonst Text)',
  wrong: 'genau 3 falsche Antworten, z. B. ["A", "B", "C"]',
  items: 'bei "order" genau 4 Einträge in der richtigen Reihenfolge, bei "smart10" genau 10 mit "label" und "answer"',
  hints: 'genau 4 Hinweise',
  falseHint: 'eine Zahl von 0 bis 3 (0 = der erste Hinweis ist falsch)',
  difficulty: 'eine Zahl von 1 bis 5',
  answerKind: '"bool", "choice" oder "number"',
  choices: 'eine Liste der möglichen Antworten',
  unit: 'die Einheit als Text, z. B. "Jahre"',
  id: 'ein Text',
};

/** Returns the checked question, or what is wrong with it. */
function check(q: unknown): { data: Omit<Question, 'category' | 'categorySlug'> } | { problem: string } {
  const type = (q as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !Object.hasOwn(SCHEMAS, type)) return { problem: `"type" muss ${QUESTION_TYPES.map((t) => `"${t}"`).join(', ')} sein` };
  const r = SCHEMAS[type as QuestionType].safeParse(q);
  if (r.success) return { data: r.data as Omit<Question, 'category' | 'categorySlug'> };
  const issue = r.error.issues[0];
  const field = String(issue.path[0] ?? '');
  return { problem: FIELD_HELP[field] ? `"${field}" fehlt oder ist falsch: ${FIELD_HELP[field]}` : issue.message };
}

/** Own files may leave out "id" and "difficulty" (and "unit"). The id comes from the content, so it survives reordering. */
function completeOwn(q: unknown, slug: string): unknown {
  if (!q || typeof q !== 'object') return q;
  const { id, difficulty, ...content } = q as Record<string, unknown>;
  const hash = createHash('sha1').update(JSON.stringify(content)).digest('hex').slice(0, 10);
  return { ...(content.type === 'estimate' ? { unit: '' } : {}), ...content, difficulty: difficulty ?? 2, id: id ?? `${slug}-${hash}` };
}

/** How the category of an own file is called inside the game. */
const ownSlug = (file: string) => `eigen-${file.replace(/\.json$/, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}`;

/** One question of an own file, exactly as loadCatalog takes it. */
export const parseOwn = (q: unknown, file: string) => check(completeOwn(q, ownSlug(file)));

export interface Loaded { questions: Question[]; categories: CategoryInfo[]; warnings: string[] }

/** Loads every questions/*.json file. Invalid questions are skipped with a warning so one typo never blocks the evening.
 *  With `own`, the folder holds the players' own questions: less to fill in, and files starting with "_" are templates. */
export function loadCatalog(dir: string, { own = false, into }: { own?: boolean; into?: Loaded } = {}): Loaded {
  const loaded: Loaded = into ?? { questions: [], categories: [], warnings: [] };
  const { questions, categories, warnings } = loaded;
  if (!fs.existsSync(dir)) {
    if (!own) warnings.push(`Fragenordner ${dir} fehlt`);
    return loaded;
  }
  const seen = new Set(questions.map((q) => q.id));
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !(own && /^[._]/.test(f))).sort()) {
    let raw: unknown;
    try {
      // Windows editors like to put an invisible byte order mark in front.
      raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      warnings.push(`${name}: kein gültiges JSON, meist fehlt ein Komma oder ein gerades Anführungszeichen " (${(e as Error).message})`);
      continue;
    }
    const stem = name.slice(0, -'.json'.length);
    if (own && raw && typeof raw === 'object') raw = { category: stem, ...raw, slug: ownSlug(name) };
    const f = file.safeParse(raw);
    if (!f.success) { warnings.push(`${name}: Dateikopf ungültig, es braucht "category" und eine Liste "questions"`); continue; }
    categories.push({ slug: f.data.slug, name: f.data.category, emoji: f.data.emoji ?? (own ? '⭐' : '❓') });
    f.data.questions.forEach((q, i) => {
      const r = own ? parseOwn(q, name) : check(q);
      if ('problem' in r) {
        const { id, prompt } = (q ?? {}) as { id?: string; prompt?: string };
        warnings.push(`${name}: Frage ${i + 1}${id ? ` (${id})` : prompt ? ` („${String(prompt).slice(0, 40)}“)` : ''} – ${r.problem}`);
        return;
      }
      if (seen.has(r.data.id)) { warnings.push(`${name}: Frage ${i + 1} ist doppelt (ID ${r.data.id})`); return; }
      seen.add(r.data.id);
      questions.push({ ...r.data, category: f.data.category, categorySlug: f.data.slug, ...(own ? { own: true } : {}) } as Question);
    });
  }
  return loaded;
}

type ByType<T extends QuestionType> = Extract<Question, { type: T }>;

/** Hands out questions that have not been used yet (across games), never ones flagged by the host. */
export class Catalog {
  /** Hand out own questions before the built-in ones (set from the game settings). */
  ownFirst = false;
  /** Questions per category in the current game. The ones heard least come first, so topics do not repeat across rounds. */
  heard: Record<string, number> = {};

  constructor(
    public questions: Question[],
    public categories: CategoryInfo[],
    public used: Set<string> = new Set(),
    public flagged: Set<string> = new Set(),
    private random: () => number = Math.random,
  ) {}

  private pool<T extends QuestionType>(type: T, filter?: (q: ByType<T>) => boolean, ignoreUsed = false): ByType<T>[] {
    return this.questions.filter((q): q is ByType<T> =>
      q.type === type && !this.flagged.has(q.id) && (ignoreUsed || !this.used.has(q.id)) && (!filter || filter(q as ByType<T>)));
  }

  /** Takes one question; when every matching question was used already, used ones are allowed again. */
  take<T extends QuestionType>(type: T, filter?: (q: ByType<T>) => boolean): ByType<T> | null {
    const own = this.takeOwn(type, filter);
    if (own) return own;
    let pool = this.pool(type, filter);
    if (pool.length === 0) pool = this.oldest(this.pool(type, filter, true));
    return this.draw(pool);
  }

  /** The third that was asked longest ago; `used` keeps the order. */
  private oldest<T extends Question>(pool: T[]): T[] {
    const order = new Map([...this.used].map((id, i) => [id, i]));
    return pool.sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1)).slice(0, Math.ceil(pool.length / 3));
  }

  /** The files have changed. Not during a game: rounds and the board hold on to their questions. */
  replace(loaded: Pick<Loaded, 'questions' | 'categories'>) {
    this.questions = loaded.questions;
    this.categories = loaded.categories;
  }

  /** An unused own question, if own ones are wanted first and one matches. */
  takeOwn<T extends QuestionType>(type: T, filter?: (q: ByType<T>) => boolean): ByType<T> | null {
    return this.ownFirst ? this.draw(this.pool(type, filter).filter((q) => q.own)) : null;
  }

  private draw<T extends Question>(pool: T[]): T | null {
    if (pool.length === 0) return null;
    const least = Math.min(...pool.map((q) => this.timesHeard(q.categorySlug)));
    const fresh = pool.filter((q) => this.timesHeard(q.categorySlug) === least);
    const q = fresh[Math.floor(this.random() * fresh.length)];
    this.used.delete(q.id); // to the end of the line
    this.used.add(q.id);
    this.heard[q.categorySlug] = least + 1;
    return q;
  }

  timesHeard(slug: string): number {
    return this.heard[slug] ?? 0;
  }

  count<T extends QuestionType>(type: T, filter?: (q: ByType<T>) => boolean, unusedOnly = true): number {
    return this.pool(type, filter, !unusedOnly).length;
  }

  /** Categories that can still fill a whole board column (one unused mc question per difficulty 1–5). */
  boardCategories(): CategoryInfo[] {
    return this.categories.filter((c) =>
      ([1, 2, 3, 4, 5] as const).every((d) => this.count('mc', (q) => q.categorySlug === c.slug && q.difficulty === d, false) > 0));
  }

  /** Whether this category still has an own question that was not used. */
  hasUnusedOwn(slug: string): boolean {
    return this.questions.some((q) => q.own && q.categorySlug === slug && !this.used.has(q.id) && !this.flagged.has(q.id));
  }

  category(slug: string): CategoryInfo {
    return this.categories.find((c) => c.slug === slug) ?? { slug, name: slug, emoji: '❓' };
  }

  stats() {
    const questions = {} as Record<QuestionType, number>;
    const unused = {} as Record<QuestionType, number>;
    for (const t of QUESTION_TYPES) { questions[t] = this.count(t, undefined, false); unused[t] = this.count(t); }
    const mine = this.questions.filter((q) => q.own && !this.flagged.has(q.id));
    const own = { total: mine.length, unused: mine.filter((q) => !this.used.has(q.id)).length };
    const unusedMc = [1, 2, 3, 4, 5].map((d) => this.count('mc', (q) => q.difficulty === d));
    return { categories: this.categories.length, questions, unused, unusedMc, own };
  }
}
