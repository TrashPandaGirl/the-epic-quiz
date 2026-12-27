import { SCORING, blitzPoints } from '../scoring.ts';
import { deviceTime } from '../fairness.ts';
import { type RoundModule, type RoundStateBase, type RoundCtx, LETTERS, fmt, lastPlace, mcOptions, playerIds, shuffle } from './round.ts';

export interface BlitzOpts { count: number }

interface BlitzQ { id: string; prompt: string; options: string[]; correct: number; category: string }

export interface BlitzState extends RoundStateBase {
  stage: 'category' | 'question' | 'reveal';
  count: number;
  index: number;
  chooser: string | null;
  categoryOptions: string[]; // slugs
  category: string | null;
  q: BlitzQ | null;
  answers: Record<string, { choice: number; msLeft: number }>;
  gained: Record<string, number>;
}

const CATEGORY_SECONDS = 20;
const MAX_DIFFICULTY = 3;

function nextQuestion(s: BlitzState, ctx: RoundCtx) {
  const own = ctx.catalog.takeOwn('mc', (q) => q.difficulty <= MAX_DIFFICULTY);
  const fromCat = !own && s.category ? ctx.catalog.take('mc', (q) => q.categorySlug === s.category && q.difficulty <= MAX_DIFFICULTY) : null;
  const q = own ?? fromCat ?? ctx.catalog.take('mc', (q) => q.difficulty <= MAX_DIFFICULTY) ?? ctx.catalog.take('mc');
  if (!q) { s.done = true; s.deadline = null; return; }
  const { options, correct } = mcOptions(q, ctx.random);
  s.q = { id: q.id, prompt: q.prompt, options, correct, category: q.category };
  s.answers = {};
  s.gained = {};
  s.stage = 'question';
  s.deadline = ctx.show('question') + SCORING.blitz.seconds * 1000;
  ctx.fx('whoosh');
}

function chooseCategory(s: BlitzState, slug: string, ctx: RoundCtx) {
  s.category = slug;
  nextQuestion(s, ctx);
}

function reveal(s: BlitzState, ctx: RoundCtx) {
  if (!s.q) return;
  const at = ctx.show();
  const total = SCORING.blitz.seconds * 1000;
  for (const [pid, a] of Object.entries(s.answers)) {
    if (a.choice === s.q.correct) s.gained[pid] = ctx.award(pid, blitzPoints(a.msLeft, total, ctx.points));
  }
  s.stage = 'reveal';
  s.deadline = at + SCORING.revealSeconds * 1000;
  ctx.fx('reveal');
}

function advance(s: BlitzState, ctx: RoundCtx) {
  s.index++;
  if (s.index >= s.count) { s.done = true; s.deadline = null; return; }
  nextQuestion(s, ctx);
}

export const blitz: RoundModule<BlitzState, BlitzOpts> = {
  kind: 'blitz',
  create(ctx, opts) {
    const cats = ctx.catalog.categories.filter((c) => ctx.catalog.count('mc', (q) => q.categorySlug === c.slug && q.difficulty <= MAX_DIFFICULTY) >= opts.count);
    const s: BlitzState = {
      deadline: null, done: false, stage: 'category', count: opts.count, index: 0, chooser: lastPlace(ctx),
      categoryOptions: shuffle(cats, ctx.random).sort((a, b) => ctx.catalog.timesHeard(a.slug) - ctx.catalog.timesHeard(b.slug)).slice(0, 3).map((c) => c.slug), category: null, q: null, answers: {}, gained: {},
    };
    // Enough own questions to fill the round: a category choice would have no effect, so skip it.
    const ownFills = ctx.catalog.ownFirst && ctx.catalog.count('mc', (q) => !!q.own && q.difficulty <= MAX_DIFFICULTY) >= opts.count;
    if (s.categoryOptions.length === 0 || !s.chooser || ownFills) nextQuestion(s, ctx);
    else s.deadline = ctx.now() + CATEGORY_SECONDS * 1000;
    return s;
  },
  onPlayer(s, pid, a, ctx) {
    if (s.stage === 'category' && a.type === 'category' && pid === s.chooser) {
      const slug = s.categoryOptions[a.index];
      if (slug) chooseCategory(s, slug, ctx);
    } else if (s.stage === 'question' && a.type === 'choose' && !(pid in s.answers) && s.q && a.index >= 0 && a.index < s.q.options.length) {
      const total = SCORING.blitz.seconds * 1000;
      const elapsed = total - ((s.deadline ?? 0) - ctx.now()); // from the deadline, because a pause moves it
      s.answers[pid] = { choice: a.index, msLeft: Math.max(0, total - deviceTime(ctx, pid, elapsed, a.reaction)) };
      ctx.fx('lock');
      if (playerIds(ctx).every((id) => id in s.answers)) reveal(s, ctx);
    }
  },
  onHost(s, a, ctx) {
    if (a.type === 'next' || a.type === 'random') {
      if (s.stage === 'category') chooseCategory(s, s.categoryOptions[Math.floor(ctx.random() * s.categoryOptions.length)], ctx);
      else if (s.stage === 'question') reveal(s, ctx);
      else advance(s, ctx);
    } else if (a.type === 'skip' && s.stage === 'question') {
      nextQuestion(s, ctx);
    }
  },
  onTimeout(s, ctx) {
    blitz.onHost(s, { type: 'next' }, ctx);
  },
  tv(s, ctx) {
    return {
      kind: 'blitz', stage: s.stage, index: s.index, count: s.count,
      chooser: s.chooser ? ctx.name(s.chooser) : null,
      categoryOptions: s.categoryOptions.map((slug) => ctx.catalog.category(slug)),
      category: s.q?.category ?? null, prompt: s.q?.prompt ?? null, options: s.q?.options ?? [],
      answered: Object.keys(s.answers),
      correct: s.stage === 'reveal' ? s.q?.correct : null,
      results: s.stage === 'reveal' ? Object.fromEntries(Object.entries(s.answers).map(([pid, a]) => [pid, { choice: a.choice, gained: s.gained[pid] ?? 0 }])) : {},
    };
  },
  player(s, pid, ctx) {
    const title = `Tempo · Frage ${Math.min(s.index + 1, s.count)}/${s.count}`;
    if (s.stage === 'category') {
      if (pid !== s.chooser) return { ui: 'wait', title: 'Tempo', text: `${ctx.name(s.chooser!)} wählt die Kategorie …` };
      return { ui: 'choice', title: 'Du wählst die Kategorie', act: 'category', options: s.categoryOptions.map((slug) => ({ label: `${ctx.catalog.category(slug).emoji} ${ctx.catalog.category(slug).name}` })), locked: false };
    }
    if (!s.q) return { ui: 'wait', title };
    if (s.stage === 'question') {
      const mine = s.answers[pid];
      return { ui: 'choice', title, prompt: s.q.prompt, options: s.q.options.map((label, i) => ({ label: `${LETTERS[i]}  ${label}` })), selected: mine?.choice ?? null, live: true, locked: !!mine };
    }
    const mine = s.answers[pid];
    const text = !mine ? `Keine Antwort. Richtig war: ${s.q.options[s.q.correct]}`
      : mine.choice === s.q.correct ? `Richtig! +${fmt(s.gained[pid] ?? 0)}` : `Leider falsch. Richtig war: ${s.q.options[s.q.correct]}`;
    return { ui: 'wait', title, text };
  },
  host(s, ctx) {
    if (s.stage === 'category') {
      return { title: 'Kategorie-Wahl', lines: [`${s.chooser ? ctx.name(s.chooser) : '—'} wählt.`], buttons: [{ label: 'Zufällig wählen', action: { type: 'random' }, tone: 'main' }] };
    }
    const q = s.q!;
    return {
      title: `Tempo ${s.index + 1}/${s.count} · ${q.category}`,
      lines: [q.prompt, `${Object.keys(s.answers).length}/${ctx.players().length} haben geantwortet`],
      answer: q.options[q.correct],
      buttons: s.stage === 'question'
        ? [{ label: 'Auflösen', action: { type: 'next' }, tone: 'main' }, { label: 'Frage ersetzen', action: { type: 'skip' } }]
        : [{ label: 'Weiter', action: { type: 'next' }, tone: 'main' }],
    };
  },
  upNext: (s) => s.stage === 'reveal' && s.index + 1 < s.count,
  onTurn: (s) => (s.stage === 'category' && s.chooser ? { pid: s.chooser, you: 'Wähl die Kategorie', others: 'wählt die Kategorie' } : null),
  questionId: (s) => s.q?.id ?? null,
};
