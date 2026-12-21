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
const question = z.union([mc, estimate, order, smart10, q1]);

const file = z.object({ category: z.string().min(1), slug: z.string().min(1), emoji: z.string().optional(), questions: z.array(z.unknown()) });

export const QUESTION_TYPES: QuestionType[] = ['mc', 'estimate', 'order', 'smart10', 'q1'];

export interface CategoryInfo { slug: string; name: string; emoji: string }

/** Loads every questions/*.json file. Invalid questions are skipped with a warning so one typo never blocks the evening. */
export function loadCatalog(dir: string): { questions: Question[]; categories: CategoryInfo[]; warnings: string[] } {
  const warnings: string[] = [];
  const questions: Question[] = [];
  const categories: CategoryInfo[] = [];
  if (!fs.existsSync(dir)) return { questions, categories, warnings: [`Fragenordner ${dir} fehlt`] };
  const seen = new Set<string>();
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (e) {
      warnings.push(`${name}: kein gültiges JSON (${(e as Error).message})`);
      continue;
    }
    const f = file.safeParse(raw);
    if (!f.success) { warnings.push(`${name}: Dateikopf ungültig`); continue; }
    categories.push({ slug: f.data.slug, name: f.data.category, emoji: f.data.emoji ?? '❓' });
    for (const q of f.data.questions) {
      const r = question.safeParse(q);
      if (!r.success) {
        warnings.push(`${name}: ${(q as { id?: string })?.id ?? '?'} ungültig – ${r.error.issues[0]?.message}`);
        continue;
      }
      if (seen.has(r.data.id)) { warnings.push(`${name}: doppelte ID ${r.data.id}`); continue; }
      seen.add(r.data.id);
      questions.push({ ...r.data, category: f.data.category, categorySlug: f.data.slug } as Question);
    }
  }
  return { questions, categories, warnings };
}

type ByType<T extends QuestionType> = Extract<Question, { type: T }>;

/** Hands out questions that have not been used yet (across games), never ones flagged by the host. */
export class Catalog {
  constructor(
    public readonly questions: Question[],
    public readonly categories: CategoryInfo[],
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
    let pool = this.pool(type, filter);
    if (pool.length === 0) pool = this.pool(type, filter, true);
    if (pool.length === 0) return null;
    const q = pool[Math.floor(this.random() * pool.length)];
    this.used.add(q.id);
    return q;
  }

  count<T extends QuestionType>(type: T, filter?: (q: ByType<T>) => boolean, unusedOnly = true): number {
    return this.pool(type, filter, !unusedOnly).length;
  }

  /** Categories that can still fill a whole board column (one unused mc question per difficulty 1–5). */
  boardCategories(): CategoryInfo[] {
    return this.categories.filter((c) =>
      ([1, 2, 3, 4, 5] as const).every((d) => this.count('mc', (q) => q.categorySlug === c.slug && q.difficulty === d, false) > 0));
  }

  category(slug: string): CategoryInfo {
    return this.categories.find((c) => c.slug === slug) ?? { slug, name: slug, emoji: '❓' };
  }

  stats() {
    const questions = {} as Record<QuestionType, number>;
    const unused = {} as Record<QuestionType, number>;
    for (const t of QUESTION_TYPES) { questions[t] = this.count(t, undefined, false); unused[t] = this.count(t); }
    return { categories: this.categories.length, questions, unused };
  }
}
