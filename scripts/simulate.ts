// Bots play every mode to the end – catches stuck states and broken transitions.
// Usage: npm run simulate            (synthetic catalog)
//        npm run simulate -- --real  (questions/ folder)
import path from 'node:path';
import type { GameMode, GameLength, PlayerAction, PlayerControl } from '../shared/types.ts';
import { Game } from '../server/game.ts';
import { Catalog, loadCatalog } from '../server/questions.ts';
import { fakeCatalog, seeded } from '../server/testing/fakeCatalog.ts';

const real = process.argv.includes('--real');

function botAction(c: PlayerControl, rnd: () => number): PlayerAction | null {
  const r = (n: number) => Math.floor(rnd() * n);
  switch (c.ui) {
    case 'choice': {
      if (c.locked) return null;
      const ok = c.options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
      return ok.length ? (c.act === 'category' ? { type: 'category', index: ok[r(ok.length)] } : { type: 'choose', index: ok[r(ok.length)] }) : null;
    }
    case 'number': return c.submitted === null ? { type: 'number', value: r(1000) } : null;
    case 'text': return c.submitted === null ? { type: 'text', value: rnd() < 0.5 ? 'Antwort' : '' } : null;
    case 'wager': return c.submitted === null ? { type: 'wager', value: r(c.max + 1) } : null;
    case 'buzzer': return c.state === 'ready' || c.state === 'waiting' ? { type: 'buzz', reaction: c.state === 'ready' ? r(800) : null } : null;
    case 'order': return c.submitted ? null : { type: 'order', order: [0, 1, 2, 3].sort(() => rnd() - 0.5) };
    case 'board': {
      const free = c.cells.flatMap((col, ci) => col.map((cell, row) => ({ ci, row, used: cell.used }))).filter((x) => !x.used);
      const p = free[r(free.length)];
      return p ? { type: 'cell', col: p.ci, row: p.row } : null;
    }
    case 'hotseat': {
      if (c.busy || c.locked !== null) return null;
      const x = rnd();
      if (x < 0.05) return { type: 'quit' };
      if (x < 0.1 && c.jokers.fifty) return { type: 'joker', joker: 'fifty' };
      if (x < 0.15 && c.jokers.audience) return { type: 'joker', joker: 'audience' };
      if (x < 0.2 && c.jokers.phone && c.friends.length) return { type: 'joker', joker: 'phone', friend: c.friends[r(c.friends.length)].id };
      const ok = c.options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
      return { type: 'lock', index: ok[r(ok.length)] };
    }
    case 'smart10': {
      if (!c.myTurn) return null;
      if (rnd() < 0.2) return { type: 'pass' };
      const open = c.items.map((it, i) => (it.open ? -1 : i)).filter((i) => i >= 0);
      const answer = c.answerKind === 'bool' ? rnd() < 0.5 : c.answerKind === 'choice' ? c.choices[r(c.choices.length)] : r(100);
      return { type: 'smart10', item: open[r(open.length)], answer };
    }
    case 'q1': return c.submitted ? { type: 'falseHint', hint: r(c.hints.length) } : { type: 'q1', answer: r(4), falseHint: rnd() < 0.5 ? r(c.hints.length) : null };
    default: return null;
  }
}

/** host: random host clicks · auto: nobody moderates · idle: nobody moderates and nobody touches a phone */
type Variant = 'host' | 'auto' | 'idle';

function run(mode: GameMode, length: GameLength, seed: number, variant: Variant): { ok: boolean; steps: number; scores: number[]; rounds: string } {
  let t = 0;
  const rnd = seeded(seed);
  let catalog: Catalog;
  if (real) {
    const { questions, categories } = loadCatalog(path.resolve(import.meta.dirname, '../questions'));
    catalog = new Catalog(questions, categories, new Set(), new Set(), rnd);
  } else catalog = fakeCatalog(seed);
  const game = new Game({ catalog, now: () => t, random: rnd });
  const ids = Array.from({ length: variant === 'host' ? 6 : 5 }, (_, i) => game.join(`Bot${i}`, '🤖').id);
  game.connected = new Set(ids);
  game.hostAction({ type: 'start', settings: { mode, length, shuffle: rnd() < 0.5, disabled: [], noHost: variant !== 'host' } });
  let steps = 0;
  for (; steps < 50_000 && game.state.phase !== 'end'; steps++) {
    const roll = variant === 'idle' ? 1 : variant === 'auto' && game.state.phase !== 'round' ? 1 : rnd();
    if (variant === 'host' && game.state.phase !== 'round') { game.hostAction({ type: 'next' }); continue; }
    if (roll < 0.55) {
      const pid = ids[Math.floor(rnd() * ids.length)];
      const c = game.playerView(pid).control;
      const a = c && botAction(c, rnd);
      if (a) game.playerAction(pid, a);
    } else if (roll < 0.8 && variant === 'host') {
      const st = game.hostView('', '').stage;
      const buttons = st?.buttons ?? [];
      if (buttons.length) game.hostAction(buttons[Math.floor(rnd() * buttons.length)].action);
    } else {
      t += 1000 + Math.floor(rnd() * 8000);
      game.tick();
    }
    if (variant !== 'host' && game.deadline() === null) break; // finished, or nothing scheduled = stuck
    if (rnd() < 0.002) { game.hostAction({ type: 'pause' }); t += 5000; game.hostAction({ type: 'resume' }); }
    // views must always render without throwing
    game.tvView('', '');
    for (const id of ids) game.playerView(id);
  }
  return { ok: game.state.phase === 'end', steps, scores: game.ranking().map((p) => p.score), rounds: game.state.plan.map((r) => r.title).join(' → ') };
}

const modes: GameMode[] = ['ultimate', 'board', 'million', 'smart10', 'q1', 'estimate', 'blitz'];
const lengths: GameLength[] = ['short', 'medium', 'long'];
let failed = 0;
for (const variant of ['host', 'auto', 'idle'] as Variant[]) {
console.log(`\n— ${{ host: 'Mit Quizmaster', auto: 'Ohne Quizmaster', idle: 'Ohne Quizmaster, niemand tippt' }[variant]} —`);
for (const mode of modes) {
  for (const length of lengths) {
    for (const seed of [1, 2, 3]) {
      const r = run(mode, length, seed * 101 + modes.indexOf(mode), variant);
      if (!r.ok) failed++;
      console.log(`${r.ok ? '✅' : '❌'} ${mode.padEnd(9)} ${length.padEnd(6)} seed ${seed}  ${String(r.steps).padStart(5)} Schritte  Punkte ${r.scores.join('/')}${mode === 'ultimate' && seed === 1 ? `\n     ${r.rounds}` : ''}`);
    }
  }
}
}
console.log(failed ? `\n${failed} Spiele hängen geblieben!` : '\nAlle Spiele sauber zu Ende gespielt.');
process.exit(failed ? 1 : 0);
