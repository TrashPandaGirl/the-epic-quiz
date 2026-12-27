import { SCORING, boardReadMs } from '../scoring.ts';
import { deviceTime } from '../fairness.ts';
import type { CategoryInfo } from '../questions.ts';
import type { McQuestion } from '../../shared/types.ts';
import { LETTERS, type RoundModule, type RoundStateBase, type RoundCtx, fmt, lastPlace, mcOptions, pick, playerIds, shuffle } from './round.ts';

export interface BoardOpts { columns: number; firstChooser?: 'last' | 'random' }

interface CellQuestion { qid: string; prompt: string; answer: string; note?: string; options: string[]; correct: number }
interface Cell extends CellQuestion { used: boolean; dd: boolean; difficulty: number; slug: string }

export interface BoardState extends RoundStateBase {
  stage: 'select' | 'wager' | 'reading' | 'open' | 'answering' | 'reveal';
  categories: CategoryInfo[];
  cells: Cell[][]; // [col][row]
  chooser: string | null;
  current: { col: number; row: number } | null;
  buzzed: string | null;
  tried: string[];
  lockedUntil: Record<string, number>;
  openAt: number | null;
  /** When the buzzer last turned green, and who pressed since (reaction in ms). */
  openedAt?: number;
  buzzes?: { pid: string; ms: number }[];
  wager: number | null;
  result: { pid: string | null; correct: boolean; delta: number } | null;
}

/** How far a phone's clock may be ahead, so that its press right at green seems to come before it. */
const CLOCK_ERROR_MS = 300;
const ROWS = SCORING.board.values.length;

/** `options` are only shown without a host, when the game has to judge the answer itself. */
function cellQuestion(q: McQuestion, ctx: RoundCtx): CellQuestion {
  return { qid: q.id, prompt: q.prompt, answer: q.answer, note: q.note, ...mcOptions(q, ctx.random) };
}

/** Player decisions are only timed when no host could step in. */
function pickDeadline(ctx: RoundCtx): number | null {
  return ctx.noHost ? ctx.now() + SCORING.noHost.pickSeconds * 1000 : null;
}

function startAnswering(s: BoardState, pid: string, ctx: RoundCtx) {
  s.stage = 'answering';
  s.buzzed = pid;
  // On a Doppelpack the question only appears now, so reading time comes on top.
  const at = s.wager !== null ? ctx.show('question') : ctx.now();
  const read = s.wager !== null ? boardReadMs(cur(s)!.prompt) : 0;
  s.deadline = ctx.noHost ? at + read + SCORING.noHost.answerSeconds * 1000 : null;
}

function openBuzzer(s: BoardState, seconds: number, ctx: RoundCtx) {
  const at = ctx.show('buzzer');
  // False starts while reading are locked from the moment the buzzer really turns green.
  if (s.stage === 'reading') for (const pid of Object.keys(s.lockedUntil)) s.lockedUntil[pid] = at + SCORING.board.earlyBuzzLockMs;
  s.stage = 'open';
  s.openedAt = at;
  s.buzzes = [];
  s.deadline = at + seconds * 1000;
}

/** The phone measures the reaction itself, so a slow connection costs nothing; the server only keeps it plausible. */
function pressBuzzer(s: BoardState, pid: string, reaction: unknown, ctx: RoundCtx) {
  const { earlyBuzzLockMs, buzzWindowMs } = SCORING.board;
  const opened = s.openedAt ?? ctx.now();
  const buzzes = (s.buzzes ??= []);
  if (buzzes.some((b) => b.pid === pid)) return;
  // Pressed before green: the message arrived after it, or the buzzer is prepared but not green yet.
  if (reaction === null || ctx.now() < opened - CLOCK_ERROR_MS) {
    s.lockedUntil[pid] = opened + earlyBuzzLockMs;
    return;
  }
  const ms = deviceTime(ctx, pid, ctx.now() - opened, reaction);
  if (opened + ms < (s.lockedUntil[pid] ?? 0)) return;
  buzzes.push({ pid, ms });
  if (buzzes.length === 1) { s.deadline = ctx.now() + buzzWindowMs; ctx.fx('buzz'); }
  const stillOut = ctx.players().some((p) => p.connected && canBuzz(s, p.id, ctx) && !buzzes.some((b) => b.pid === p.id));
  if (!stillOut) decideBuzz(s, ctx);
}

function decideBuzz(s: BoardState, ctx: RoundCtx) {
  s.buzzes!.sort((a, b) => a.ms - b.ms); // stable: on a tie the first arrival wins
  const winner = s.buzzes!.find((b) => canBuzz(s, b.pid, ctx)); // may have been kicked meanwhile
  if (!winner) { reveal(s, ctx); return; }
  ctx.buzzed(winner.pid, winner.ms);
  startAnswering(s, winner.pid, ctx);
}

function cellValue(row: number, ctx: RoundCtx) {
  return Math.round(SCORING.board.values[row] * ctx.multiplier);
}

function cur(s: BoardState): Cell | null {
  return s.current ? s.cells[s.current.col][s.current.row] : null;
}

function wagerMax(s: BoardState, ctx: RoundCtx) {
  const { maxWager } = ctx.points;
  const own = Math.max(ctx.score(s.chooser!), Math.round(SCORING.board.dailyDoubleMinMax * ctx.multiplier));
  return maxWager === null ? own : Math.min(own, Math.round(maxWager * ctx.multiplier));
}

function startReading(s: BoardState, ctx: RoundCtx) {
  const c = cur(s)!;
  s.stage = 'reading';
  s.buzzed = null;
  s.tried = [];
  s.lockedUntil = {};
  s.buzzes = [];
  s.result = null;
  s.openAt = ctx.show('question') + boardReadMs(c.prompt);
  s.deadline = s.openAt;
  ctx.fx('whoosh');
}

function selectCell(s: BoardState, col: number, row: number, ctx: RoundCtx) {
  const c = s.cells[col]?.[row];
  if (!c || c.used) return;
  c.used = true;
  s.current = { col, row };
  s.buzzes = [];
  if (c.dd && s.chooser) {
    s.stage = 'wager';
    s.wager = null;
    s.result = null;
    s.deadline = pickDeadline(ctx);
    ctx.fx('fanfare');
  } else {
    s.wager = null;
    startReading(s, ctx);
  }
}

function reveal(s: BoardState, ctx: RoundCtx) {
  ctx.show();
  s.stage = 'reveal';
  s.deadline = null;
  if (!s.result) { s.result = { pid: null, correct: false, delta: 0 }; ctx.fx('reveal'); }
}

function canBuzz(s: BoardState, pid: string, ctx: RoundCtx) {
  return !s.tried.includes(pid) && playerIds(ctx).includes(pid);
}

function judge(s: BoardState, correct: boolean, ctx: RoundCtx) {
  const pid = s.buzzed;
  const c = cur(s);
  if (!pid || !c) return;
  const value = s.wager ?? cellValue(s.current!.row, ctx);
  const delta = ctx.award(pid, correct ? value : -value, { raw: true });
  ctx.fx(correct ? 'correct' : 'wrong');
  if (correct) {
    s.chooser = pid;
    s.result = { pid, correct, delta };
    reveal(s, ctx);
    return;
  }
  s.tried.push(pid);
  s.buzzed = null;
  s.result = { pid, correct, delta };
  const left = playerIds(ctx).filter((id) => !s.tried.includes(id));
  if (s.wager !== null || left.length === 0) { reveal(s, ctx); return; }
  openBuzzer(s, SCORING.board.rebuzzSeconds, ctx);
}

function remaining(s: BoardState) {
  const out: { col: number; row: number }[] = [];
  s.cells.forEach((col, ci) => col.forEach((c, ri) => { if (!c.used) out.push({ col: ci, row: ri }); }));
  return out;
}

export const board: RoundModule<BoardState, BoardOpts> = {
  kind: 'board',
  create(ctx, opts) {
    const shuffled = shuffle(ctx.catalog.boardCategories(), ctx.random);
    const mine = (slug: string) => Number(ctx.catalog.ownFirst && ctx.catalog.hasUnusedOwn(slug));
    const cats = shuffled.sort((a, b) => mine(b.slug) - mine(a.slug) || ctx.catalog.timesHeard(a.slug) - ctx.catalog.timesHeard(b.slug)).slice(0, opts.columns);
    const cells: Cell[][] = cats.map((cat) => Array.from({ length: ROWS }, (_, row) => {
      const q = ctx.catalog.take('mc', (q) => q.categorySlug === cat.slug && q.difficulty === row + 1)!;
      return { ...cellQuestion(q, ctx), used: false, dd: false, difficulty: row + 1, slug: cat.slug };
    }));
    if (cells.length) {
      const col = Math.floor(ctx.random() * cells.length);
      const row = 2 + Math.floor(ctx.random() * (ROWS - 2));
      cells[col][row].dd = true;
    }
    const ids = playerIds(ctx);
    return {
      deadline: cells.length ? pickDeadline(ctx) : null, done: cells.length === 0, stage: 'select', categories: cats, cells,
      chooser: opts.firstChooser === 'random' && ids.length ? pick(ids, ctx.random) : lastPlace(ctx),
      current: null, buzzed: null, tried: [], lockedUntil: {}, openAt: null, wager: null, result: null,
    };
  },
  onPlayer(s, pid, a, ctx) {
    if (s.stage === 'select' && a.type === 'cell' && pid === s.chooser) selectCell(s, a.col, a.row, ctx);
    else if (s.stage === 'wager' && a.type === 'wager' && pid === s.chooser && Number.isFinite(a.value)) {
      s.wager = Math.max(0, Math.min(wagerMax(s, ctx), Math.round(a.value)));
      s.tried = [];
      startAnswering(s, pid, ctx);
      ctx.fx('whoosh');
    } else if (ctx.noHost && s.stage === 'answering' && a.type === 'choose' && pid === s.buzzed && Number.isInteger(a.index) && a.index >= 0 && a.index < 4) {
      judge(s, a.index === cur(s)!.correct, ctx);
    } else if (a.type === 'buzz' && canBuzz(s, pid, ctx)) {
      if (s.stage === 'reading') {
        s.lockedUntil[pid] = (s.openAt ?? ctx.now()) + SCORING.board.earlyBuzzLockMs;
      } else if (s.stage === 'open') pressBuzzer(s, pid, a.reaction, ctx);
    }
  },
  onHost(s, a, ctx) {
    if (a.type === 'random' && s.stage === 'select') {
      const r = remaining(s);
      if (r.length) { const c = pick(r, ctx.random); selectCell(s, c.col, c.row, ctx); }
    } else if (a.type === 'judge' && s.stage === 'answering') {
      judge(s, a.correct, ctx);
    } else if (a.type === 'next') {
      if (s.stage === 'reading') board.onTimeout(s, ctx);
      else if (s.stage === 'open') reveal(s, ctx);
      else if (s.stage === 'wager') board.onPlayer(s, s.chooser!, { type: 'wager', value: cellValue(s.current!.row, ctx) }, ctx);
      else if (s.stage === 'reveal') {
        s.current = null;
        s.result = null;
        s.wager = null;
        if (remaining(s).length === 0) { s.done = true; s.deadline = null; } else { s.stage = 'select'; s.deadline = pickDeadline(ctx); }
      }
    } else if (a.type === 'skip' && s.current && ['reading', 'open', 'answering'].includes(s.stage)) {
      const c = cur(s)!;
      const q = ctx.catalog.take('mc', (q) => q.categorySlug === c.slug && q.difficulty === c.difficulty) ?? ctx.catalog.take('mc', (q) => q.difficulty === c.difficulty);
      if (q) Object.assign(c, cellQuestion(q, ctx));
      if (s.wager !== null) startAnswering(s, s.chooser!, ctx); else startReading(s, ctx);
    }
  },
  onTimeout(s, ctx) {
    if (s.stage === 'reading') {
      openBuzzer(s, SCORING.board.buzzSeconds, ctx);
      ctx.fx('tick');
    } else if (s.stage === 'open') { if (s.buzzes?.length) decideBuzz(s, ctx); else reveal(s, ctx); }
    else if (s.stage === 'select') board.onHost(s, { type: 'random' }, ctx);
    else if (s.stage === 'wager') board.onHost(s, { type: 'next' }, ctx);
    else if (s.stage === 'answering') judge(s, false, ctx); // time is up
  },
  tv(s, ctx) {
    const c = cur(s);
    const showQ = c && s.stage !== 'select' && s.stage !== 'wager';
    return {
      kind: 'board', stage: s.stage,
      categories: s.categories,
      cells: s.cells.map((col, ci) => col.map((cell, ri) => ({ value: cellValue(ri, ctx), used: cell.used, current: s.current?.col === ci && s.current?.row === ri }))),
      chooser: s.chooser ? ctx.name(s.chooser) : null,
      current: s.current, category: c ? ctx.catalog.category(c.slug) : null,
      value: s.current ? s.wager ?? cellValue(s.current.row, ctx) : null,
      dd: !!c?.dd, wager: s.wager,
      prompt: showQ ? c.prompt : null,
      buzzed: s.buzzed, tried: s.tried, buzzes: s.buzzes ?? [],
      answer: s.stage === 'reveal' ? c?.answer : null,
      note: s.stage === 'reveal' ? c?.note : null,
      result: s.result,
    };
  },
  player(s, pid, ctx) {
    const title = 'Das Board';
    const c = cur(s);
    if (s.stage === 'select') {
      if (pid !== s.chooser) return { ui: 'wait', title, text: `${s.chooser ? ctx.name(s.chooser) : 'Der Zufall'} wählt ein Feld …` };
      return {
        ui: 'board', title: 'Du wählst ein Feld',
        categories: s.categories.map((k) => `${k.emoji} ${k.name}`),
        cells: s.cells.map((col) => col.map((cell, ri) => ({ value: cellValue(ri, ctx), used: cell.used }))),
      };
    }
    if (s.stage === 'wager') {
      if (pid !== s.chooser) return { ui: 'wait', title: 'Doppelpack!', text: `${ctx.name(s.chooser!)} setzt einen Einsatz …` };
      const max = wagerMax(s, ctx);
      const limited = max < ctx.score(pid);
      return {
        ui: 'wager', title: 'Doppelpack!', text: `Kategorie: ${ctx.catalog.category(c!.slug).name}. Wie viel setzt du?${limited ? ` Höchstens ${fmt(max)}.` : ''}`,
        min: 0, max, untouched: Math.min(max, cellValue(s.current!.row, ctx)), submitted: null, ...(limited && { limited }),
      };
    }
    if (s.stage === 'reveal') {
      const r = s.result;
      const text = r?.pid === pid ? (r.correct ? `Richtig! +${fmt(r.delta)}` : `Falsch: ${fmt(r.delta)}`) : `Lösung: ${c?.answer}`;
      return { ui: 'wait', title, text };
    }
    if (ctx.noHost && s.stage === 'answering' && pid === s.buzzed) {
      return { ui: 'choice', title: s.wager !== null ? 'Doppelpack – du bist dran' : 'Du bist dran', prompt: c!.prompt, options: c!.options.map((o, i) => ({ label: `${LETTERS[i]}  ${o}` })), selected: null, locked: false };
    }
    if (s.wager !== null) {
      return pid === s.chooser ? { ui: 'buzzer', title: 'Doppelpack', state: 'won', text: 'Antworte laut!' } : { ui: 'wait', title: 'Doppelpack', text: `${ctx.name(s.chooser!)} antwortet …` };
    }
    if (s.tried.includes(pid)) return { ui: 'buzzer', title, state: 'out', text: 'Für diese Frage gesperrt' };
    if (s.stage === 'reading') return { ui: 'buzzer', title, state: 'waiting', text: s.lockedUntil[pid] ? 'Fehlstart! Kurz gesperrt …' : 'Warte auf Grün …', lockedUntil: s.lockedUntil[pid] };
    if (s.stage === 'open' && s.buzzes?.some((b) => b.pid === pid)) return { ui: 'buzzer', title, state: 'locked', text: 'Gedrückt!' };
    if (s.stage === 'open') return { ui: 'buzzer', title, state: 'ready', lockedUntil: s.lockedUntil[pid] };
    if (s.buzzed === pid) return { ui: 'buzzer', title, state: 'won', text: 'Antworte laut!' };
    return { ui: 'buzzer', title, state: 'locked', text: 'Buzzer gesperrt' };
  },
  host(s, ctx) {
    const c = cur(s);
    if (s.stage === 'select') {
      return { title: 'Das Board', lines: [`${s.chooser ? ctx.name(s.chooser) : 'Niemand'} wählt ein Feld (${remaining(s).length} übrig).`], buttons: [{ label: 'Zufälliges Feld', action: { type: 'random' } }] };
    }
    const value = s.wager ?? (s.current ? cellValue(s.current.row, ctx) : 0);
    const head = `${ctx.catalog.category(c!.slug).name} · ${fmt(value)}${c!.dd ? ' · DOPPELPACK' : ''}`;
    const lines = [c!.prompt];
    if (c!.note) lines.push(`ℹ️ ${c!.note}`);
    if (s.stage === 'wager') return { title: head, lines: [`${ctx.name(s.chooser!)} setzt …`, ...lines], answer: c!.answer, buttons: [{ label: 'Einsatz = Feldwert', action: { type: 'next' } }] };
    if (s.stage === 'answering') {
      return {
        title: head, lines: [`🔔 ${ctx.name(s.buzzed!)} antwortet`, ...lines], answer: c!.answer,
        buttons: [
          { label: `✓ Richtig (+${fmt(value)})`, action: { type: 'judge', correct: true }, tone: 'good' },
          { label: `✗ Falsch (−${fmt(value)})`, action: { type: 'judge', correct: false }, tone: 'bad' },
          { label: 'Frage ersetzen', action: { type: 'skip' } },
        ],
      };
    }
    if (s.stage === 'reveal') return { title: head, lines, answer: c!.answer, buttons: [{ label: 'Weiter', action: { type: 'next' }, tone: 'main' }] };
    return {
      title: head, lines: [s.stage === 'reading' ? 'Lesezeit …' : 'Buzzer offen', ...lines], answer: c!.answer,
      buttons: [
        { label: s.stage === 'reading' ? 'Buzzer sofort öffnen' : 'Keiner weiß es → Auflösen', action: { type: 'next' }, tone: 'main' },
        { label: 'Frage ersetzen', action: { type: 'skip' } },
      ],
    };
  },
  onTurn(s, ctx) {
    if (s.stage === 'select' && s.chooser) return { pid: s.chooser, you: 'Wähl ein Feld', others: 'wählt ein Feld' };
    if (s.stage === 'wager' && s.chooser) return { pid: s.chooser, you: 'Setz deinen Einsatz', others: 'setzt einen Einsatz' };
    if (s.stage === 'answering' && s.buzzed) return { pid: s.buzzed, you: ctx.noHost ? 'Tipp deine Antwort an' : 'Antworte laut', others: 'antwortet' };
    return null;
  },
  upNext: (s) => s.stage === 'reading',
  turn: (s) => `${s.cells.flat().filter((c) => c.used).length}.${s.tried.length}`,
  questionId: (s) => cur(s)?.qid ?? null,
};
