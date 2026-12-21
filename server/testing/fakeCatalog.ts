import type { Question } from '../../shared/types.ts';
import { Catalog, type CategoryInfo } from '../questions.ts';

/** Deterministic pseudo-random generator for tests and simulations. */
export function seeded(seed = 1): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A synthetic catalog with enough questions of every type for several full games. Answers are recognisable for bots. */
export function fakeQuestions(categoryCount = 10): { questions: Question[]; categories: CategoryInfo[] } {
  const questions: Question[] = [];
  const categories: CategoryInfo[] = [];
  for (let c = 0; c < categoryCount; c++) {
    const slug = `kat${c}`;
    const category = `Kategorie ${c}`;
    categories.push({ slug, name: category, emoji: '🎲' });
    const base = { category, categorySlug: slug };
    for (let d = 1 as 1 | 2 | 3 | 4 | 5; d <= 5; d++) {
      for (let i = 0; i < 6; i++) {
        questions.push({ ...base, id: `${slug}-mc-${d}${i}`, type: 'mc', difficulty: d as 1, prompt: `Frage ${slug}/${d}/${i}?`, answer: `R${d}${i}`, wrong: [`F1`, `F2`, `F3`] });
      }
    }
    for (let i = 0; i < 4; i++) questions.push({ ...base, id: `${slug}-est-${i}`, type: 'estimate', difficulty: 3, prompt: `Wie viele ${i}?`, answer: 100 * (i + 1), unit: 'Stück' });
    for (let i = 0; i < 2; i++) questions.push({ ...base, id: `${slug}-ord-${i}`, type: 'order', difficulty: 3, prompt: 'Sortiere!', items: ['eins', 'zwei', 'drei', 'vier'] });
    for (let i = 0; i < 2; i++) {
      questions.push({
        ...base, id: `${slug}-s10-${i}`, type: 'smart10', difficulty: 3, prompt: 'Gerade Zahl?', answerKind: 'bool',
        items: Array.from({ length: 10 }, (_, k) => ({ label: String(k), answer: k % 2 === 0 })),
      });
    }
    for (let i = 0; i < 3; i++) {
      questions.push({ ...base, id: `${slug}-q1-${i}`, type: 'q1', difficulty: 3, answer: 'Lösung', hints: ['h1', 'h2', 'h3', 'h4'], falseHint: 2, wrong: ['X', 'Y', 'Z'] });
    }
  }
  return { questions, categories };
}

export function fakeCatalog(seed = 1, categoryCount = 10): Catalog {
  const { questions, categories } = fakeQuestions(categoryCount);
  return new Catalog(questions, categories, new Set(), new Set(), seeded(seed));
}
