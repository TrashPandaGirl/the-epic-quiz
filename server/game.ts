import { randomBytes } from 'node:crypto';
import {
  type AwardFx, type CommonView, type FxEvent, type GameSettings, type HostAction, type HostView, MUSIC_LEVELS, type MusicLevel,
  type PlayerAction, type PlayerInfo, type PlayerView, type Turn, type TvView,
} from '../shared/types.ts';
import type { Catalog } from './questions.ts';
import { buildPlan, type RoundSpec } from './plan.ts';
import { BASE_POINTS, SCORING } from './scoring.ts';
import { canStillAct } from './fairness.ts';
import { type FinishedGame, lastGame, tally, winsOf } from './history.ts';
import { type Story, guessError, honors } from './honors.ts';
import { roundInfo, type RoundCtx, type RoundModule, type RoundStateBase, shiftTimes } from './rounds/round.ts';
import { blitz } from './rounds/blitz.ts';
import { estimate } from './rounds/estimate.ts';
import { board } from './rounds/board.ts';
import { million } from './rounds/million.ts';
import { smart10 } from './rounds/smart10.ts';
import { q1 } from './rounds/q1.ts';
import { finale } from './rounds/finale.ts';

export const ROUNDS: Record<RoundSpec['kind'], RoundModule> = { blitz, estimate, board, million, smart10, q1, finale };

/** No red (wrong) and no white: that belongs to whoever is on turn (--turn in styles.css). */
export const PLAYER_COLORS = ['#ffb347', '#ffe066', '#7bd389', '#4dd4e8', '#6c8cff', '#b388ff', '#ff8ad8', '#c9f26b', '#e6d3b3', '#c99a6e'];

interface Player { id: string; token: string; name: string; emoji: string; color: string; score: number }

export interface GameState {
  roomCode: string;
  phase: CommonView['phase'];
  settings: GameSettings;
  players: Player[];
  plan: RoundSpec[];
  roundIndex: number;
  round: RoundStateBase | null;
  pausedAt: number | null;
  /** Paused by itself, because no phone can be reached. */
  noPhones?: boolean;
  awards: AwardFx[];
  awardSeq: number;
  /** When all devices show the current screen, see RoundCtx.show. */
  showAt?: number;
  /** Counts shared screens. */
  screen?: number;
  /** The current screen was sent before its time: until `showAt` everybody still sees the one before. */
  ahead?: boolean;
  /** The current screen stays hidden until the devices in `missing` have it, at the latest at `max`. */
  gate?: { planned: number; max: number; missing: string[] } | null;
  tiebreakDone: boolean;
  /** Without a host: when the current screen moves on; `key` identifies that screen. */
  auto?: { key: string; at: number } | null;
  /** When the phase became 'end'. */
  endedAt?: number;
  /** Questions per category in this game, see Catalog.heard. */
  heard?: Record<string, number>;
  /** When this game was started; names it in the tally. Gone once it is over and done with. */
  gameId?: number;
  story?: Story;
  /** Scores when the current round began. */
  roundScores?: Record<string, number>;
  /** What each player has picked but not confirmed, and on which screen (`at`). */
  picks?: Record<string, { at: string; action: PlayerAction }>;
  music?: MusicLevel;
}

export const DEFAULT_SETTINGS: GameSettings = { mode: 'ultimate', length: 'medium', shuffle: false, disabled: [], noHost: false };

/** The game as it was right before one host action, so a misclick can be taken back. */
interface UndoStep {
  label: string;
  phase: GameState['phase'];
  plan: RoundSpec[];
  roundIndex: number;
  round: RoundStateBase | null;
  /** Time left on the round timer at that moment (restored relative to "now"). */
  remaining: number | null;
  tiebreakDone: boolean;
  roundScores: Record<string, number> | undefined;
  story: Story | undefined;
  scores: Record<string, number>;
}
const UNDOABLE = new Set<HostAction['type']>(['judge', 'next', 'skip', 'random', 'adjust']);
const UNDO_DEPTH = 10;

/** What may count without being confirmed. Not on the hot seat ('lock'): there, running out of time leaves with the bank. */
const PICKABLE = new Set<PlayerAction['type']>(['choose', 'number', 'text', 'wager', 'order', 'cell', 'category', 'smart10', 'q1']);

const cleanName = (name: string) => name.trim().slice(0, 16) || 'Spieler';

const id = (n = 6) => randomBytes(n).toString('base64url');

export function newRoomCode(random: () => number = Math.random): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => letters[Math.floor(random() * letters.length)]).join('');
}

export interface GameDeps {
  catalog: Catalog;
  now?: () => number;
  random?: () => number;
  fx?: (sound: FxEvent['sound']) => void;
  /** Finished games of all evenings; the game adds to it. */
  games?: FinishedGame[];
}

export class Game {
  state: GameState;
  connected = new Set<string>();
  /** Players whose phones have bad reception; kept up to date by the server. */
  weak = new Set<string>();
  /** How far ahead a screen is announced that nobody waits for, in ms; kept up to date by the server. */
  lead = 0;
  /** How long "show it now" needs to reach every device, in ms; kept up to date by the server. */
  trip = 0;
  /** Whether there are devices that confirm their screens. Without (tests, simulation) nothing is held or sent ahead. */
  waits = false;
  /** TVs that confirm their screens, as device keys; players go by their id. */
  tvs = new Set<string>();
  /** Devices nobody waits for any more until they confirm a screen again. */
  readonly absent = new Set<string>();
  /** How long a player's phone was cut off before the message now handled. */
  readonly outage = new Map<string, number>();
  /** Everything this phone did before this time has arrived; unknown for pages that cannot be asked. */
  readonly cleared = new Map<string, number>();
  /** Whether it is worth waiting for this phone. Kept up to date by the server. */
  reachable: (pid: string) => boolean = () => false;
  private lastPause = { from: 0, to: 0 };
  /** Set while a step runs ahead of its time: when it is really due. */
  private planned: number | null = null;
  /** Measured delay (there and back) per player in ms; kept up to date by the server. */
  readonly lag = new Map<string, number>();
  readonly catalog: Catalog;
  readonly games: FinishedGame[];
  readonly now: () => number;
  readonly random: () => number;
  private fxSink: (sound: FxEvent['sound']) => void;
  private undoStack: UndoStep[] = [];

  constructor(deps: GameDeps, saved?: GameState) {
    this.catalog = deps.catalog;
    this.games = deps.games ?? [];
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.fxSink = deps.fx ?? (() => {});
    this.state = saved ?? {
      roomCode: newRoomCode(this.random), phase: 'lobby', settings: { ...DEFAULT_SETTINGS }, players: [], plan: [],
      roundIndex: 0, round: null, pausedAt: null, awards: [], awardSeq: 0, tiebreakDone: false,
    };
    this.catalog.ownFirst = this.state.settings.ownFirst !== false;
    this.catalog.heard = this.state.heard ??= {};
    for (const p of this.state.players) if (!PLAYER_COLORS.includes(p.color)) p.color = this.freeColor(); // saved with an older palette
  }

  private freeColor(): string {
    const used = new Set(this.state.players.map((p) => p.color));
    return PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[this.state.players.length % PLAYER_COLORS.length];
  }

  // ---------- players ----------
  /** `key`: chosen by the phone, so that asking again after a broken connection does not make a second player. */
  join(name: string, emoji: string, key?: string): Player {
    const known = key && this.byToken(key);
    if (known) return known;
    const clean = cleanName(name);
    let unique = clean;
    for (let i = 2; this.named(unique); i++) unique = `${clean} ${i}`;
    const p: Player = { id: id(), token: key ?? id(16), name: unique, emoji: emoji.slice(0, 8) || '🙂', color: this.freeColor(), score: 0 };
    this.state.players.push(p);
    this.fxSink('join');
    return p;
  }

  named(name: string): Player | undefined {
    const wanted = cleanName(name).toLowerCase();
    return this.state.players.find((p) => p.name.toLowerCase() === wanted);
  }

  /** Same person, other phone: only the new one can play from now on. */
  takeOver(p: Player, key?: string): Player {
    p.token = key ?? id(16);
    return p;
  }

  byToken(token: string): Player | undefined {
    return this.state.players.find((p) => p.token === token);
  }

  private player(pid: string) {
    return this.state.players.find((p) => p.id === pid);
  }

  private info(p: Player): PlayerInfo {
    return { id: p.id, name: p.name, emoji: p.emoji, color: p.color, score: p.score, connected: this.connected.has(p.id), weak: this.weak.has(p.id) };
  }

  // ---------- round plumbing ----------
  get spec(): RoundSpec | null {
    return this.state.plan[this.state.roundIndex] ?? null;
  }

  private get module(): RoundModule | null {
    return this.spec ? ROUNDS[this.spec.kind] : null;
  }

  ctx(): RoundCtx {
    const g = this;
    return {
      now: this.now,
      random: this.random,
      catalog: this.catalog,
      multiplier: this.spec?.multiplier ?? 1,
      points: this.spec?.points ?? BASE_POINTS,
      noHost: !!this.state.settings.noHost,
      players: () => g.state.players.map((p) => g.info(p)),
      ranking: () => g.ranking(),
      score: (pid) => g.player(pid)?.score ?? 0,
      name: (pid) => g.player(pid)?.name ?? '?',
      lag: (pid) => g.lag.get(pid) ?? 0,
      outage: (pid) => g.outage.get(pid) ?? 0,
      award(pid, base, opts) {
        const p = g.player(pid);
        if (!p) return 0;
        const delta = opts?.raw ? Math.round(base) : Math.round(base * (g.spec?.multiplier ?? 1));
        if (delta === 0) return 0;
        p.score += delta;
        g.state.awards = [...g.state.awards.slice(-29), { id: ++g.state.awardSeq, pid, delta, at: Math.max(g.now(), g.state.showAt ?? 0) }];
        return delta;
      },
      show: (wait) => g.show(wait),
      fx: (s) => this.fxSink(s),
      buzzed(pid, ms) {
        const story = g.state.story;
        if (story && ms < (story.buzz?.ms ?? Infinity)) story.buzz = { pid, ms };
      },
      guessed(pid, guess, answer, unit) {
        const story = g.state.story;
        const off = guessError(guess, answer, unit);
        if (story && off < (story.guess?.off ?? Infinity)) story.guess = { pid, off, guess, answer, unit };
      },
    };
  }

  ranking(): PlayerInfo[] {
    return this.state.players.map((p) => this.info(p)).sort((a, b) => b.score - a.score);
  }

  // ---------- shared screens ----------
  private show(wait?: 'question' | 'buzzer'): number {
    const s = this.state;
    const now = this.now();
    s.screen = (s.screen ?? 0) + 1;
    s.ahead = this.planned !== null && this.planned > now;
    if (!wait || !this.waits) {
      s.gate = null;
      return (s.showAt = Math.max(now + this.lead, this.planned ?? 0));
    }
    const planned = Math.max(now, this.planned ?? 0);
    const missing = [...s.players.map((p) => p.id), ...this.tvs].filter((key) => !this.absent.has(key));
    s.gate = { planned, max: planned + SCORING.ready[wait], missing };
    return (s.showAt = planned);
  }

  /** A device confirmed that it has this screen. Returns whether that lets the game go on. */
  arrived(key: string, screen: number): boolean {
    this.absent.delete(key);
    const gate = this.state.gate;
    if (!gate || screen !== this.state.screen || !gate.missing.includes(key)) return false;
    gate.missing = gate.missing.filter((k) => k !== key);
    return this.settle();
  }

  /** Who the game is waiting for, by name. */
  waitingFor(): string[] {
    const names = (this.state.gate?.missing ?? []).map((key) => this.player(key)?.name ?? 'Fernseher');
    return [...new Set(names)];
  }

  /** Everybody has the hidden screen: decide when it appears. */
  private settle(): boolean {
    const gate = this.state.gate;
    if (!gate || gate.missing.length > 0 || this.state.pausedAt !== null) return false;
    this.appear(Math.max(gate.planned, this.now() + this.trip));
    return true;
  }

  private appear(at: number) {
    const s = this.state;
    const late = at - (s.showAt ?? at);
    s.gate = null;
    s.showAt = at;
    if (s.round) shiftTimes(s.round, late);
    if (s.auto) s.auto.at += late;
  }

  /** Shows the hidden or prepared screen without waiting any longer. */
  private hurry() {
    for (const key of this.state.gate?.missing ?? []) this.absent.add(key);
    this.appear(this.now() + this.trip);
  }

  /** What happens next by itself brings something new for everybody, so it may be sent ahead. */
  private upNext(): boolean {
    const s = this.state;
    if (!this.waits) return false;
    if (s.phase === 'intro') return true;
    return s.phase === 'round' && !!s.round && !!this.module!.upNext?.(s.round);
  }

  /** No phone can be reached any more: stops a running clock until they are back. Returns whether there was one. */
  phonesGone(): boolean {
    if (this.deadline() === null) return false;
    this.state.pausedAt = this.now();
    return (this.state.noPhones = true);
  }

  phonesBack(): boolean {
    if (!this.state.noPhones) return false;
    this.resume();
    this.settle();
    return true;
  }

  private resume() {
    const s = this.state;
    if (s.pausedAt === null) return;
    const paused = this.now() - s.pausedAt;
    if (s.round) shiftTimes(s.round, paused);
    if (s.auto) s.auto.at += paused;
    if (s.gate) Object.assign(s.gate, { planned: s.gate.planned + paused, max: s.gate.max + paused });
    if (s.gate || (s.showAt ?? 0) > s.pausedAt) s.showAt = (s.showAt ?? 0) + paused;
    this.lastPause = { from: s.pausedAt, to: this.now() };
    s.pausedAt = null;
    s.noPhones = false;
  }

  /** How long the game was running since then. */
  runningSince(time: number): number {
    const { from, to } = this.lastPause;
    return this.now() - time - Math.max(0, to - Math.max(from, time));
  }

  /** The time the engine should call tick(); null while paused or nothing is timed. */
  deadline(): number | null {
    const s = this.state;
    if (s.pausedAt !== null) return null;
    if (s.gate) return s.gate.max;
    const early = this.upNext() ? SCORING.ready.aheadMs : 0;
    // Never prepare the next screen before the current one has appeared.
    const ahead = (due: number) => (early ? Math.max(Math.min(due, s.showAt ?? 0), due - early) : due);
    if (s.round && s.round.deadline !== null) return early ? ahead(s.round.deadline) : s.round.deadline + Math.max(0, ...this.stillOut().values());
    return s.auto ? ahead(s.auto.at) : null;
  }

  /** Time is up, but these phones may have sent something before that has not arrived yet. */
  awaited(): string[] { return [...this.stillOut().keys()]; }

  /** The same, with how long they are waited for. */
  private stillOut(): Map<string, number> {
    const { round, pausedAt } = this.state;
    const due = round?.deadline ?? null;
    if (!round || due === null || pausedAt !== null || this.now() < due) return new Map();
    const { graceMaxMs, graceBuzzerMs } = SCORING.lag;
    const ctx = this.ctx();
    return new Map(this.state.players.flatMap((p) => {
      const cleared = this.cleared.get(p.id);
      if (cleared === undefined || cleared >= due || !this.reachable(p.id)) return [];
      const control = this.module!.player(round, p.id, ctx);
      return canStillAct(control) ? [[p.id, control.ui === 'buzzer' ? graceBuzzerMs : graceMaxMs] as const] : [];
    }));
  }

  tick() {
    const d = this.deadline();
    if (d === null || this.now() < d) return;
    if (this.state.gate) { this.hurry(); return; }
    const round = this.state.round;
    this.planned = (round?.deadline ?? this.state.auto?.at) ?? null;
    if (round && round.deadline !== null) {
      if (!this.countPicks()) {
        round.deadline = null; // the round sets a new one if it wants
        this.module!.onTimeout(round, this.ctx());
      }
      this.afterRoundChange();
    } else {
      this.state.auto = null;
      this.undoStack = []; // undoing across an automatic step would wipe what was played since
      this.applyHost({ type: 'next' });
    }
    this.planned = null;
    this.armAuto();
    this.settle();
  }

  /** The question closes: whatever is picked but not confirmed counts, for better or worse. Returns whether the round has moved on by that. */
  private countPicks(): boolean {
    const round = this.state.round!;
    if (this.module!.staysOpen?.(round)) return false;
    const at = this.hostTicket();
    const picks = Object.entries(this.state.picks ?? {});
    this.state.picks = {};
    for (const [pid, pick] of picks) {
      if (pick.at !== at || !this.player(pid)) continue;
      try { this.module!.onPlayer(round, pid, pick.action, this.ctx()); } catch (err) { console.error('⚠️  Auswahl nicht gewertet:', err); }
      if (this.hostTicket() !== at) return true;
    }
    return false;
  }

  /** Without a host, every screen that waits for the host's main "next" button gets a timer instead. */
  private autoDelaySeconds(): number | null {
    const s = this.state;
    const T = SCORING.noHost;
    if (!s.settings.noHost) return null;
    if (s.phase === 'intro') return T.introSeconds;
    if (s.phase === 'scores') return T.scoresSeconds;
    if (s.phase !== 'round' || !s.round || s.round.deadline !== null) return null;
    const waits = this.module!.host(s.round, this.ctx()).buttons.some((b) => b.tone === 'main' && b.action.type === 'next');
    if (!waits) return null;
    if (this.roundStage() === 'locked') return T.lockedSeconds;
    return this.spec!.kind === 'finale' ? T.finaleRevealSeconds : T.revealSeconds;
  }

  private roundStage(): string | undefined {
    return (this.state.round as { stage?: string } | null)?.stage;
  }

  private armAuto() {
    const s = this.state;
    const delay = this.autoDelaySeconds();
    if (delay === null) { s.auto = null; return; }
    const key = [s.phase, s.roundIndex, this.roundStage(), s.round && this.module!.questionId(s.round)].join('|');
    if (s.auto?.key !== key) s.auto = { key, at: Math.max(this.now(), s.showAt ?? 0) + delay * 1000 };
  }

  private startRound() {
    const spec = this.spec!;
    // A round begins when its first screen appears, whatever that is.
    const at = this.show('question');
    this.state.round = ROUNDS[spec.kind].create({ ...this.ctx(), now: () => at, show: () => at }, spec.opts);
    this.state.phase = 'round';
    this.state.roundScores = this.scores();
    this.afterRoundChange();
  }

  private afterRoundChange() {
    if (!this.state.round?.done) return;
    const { kind, title } = this.spec!;
    this.state.story?.rounds.push({ kind, title, before: this.state.roundScores ?? {}, scores: this.scores() });
    this.state.round = null;
    this.state.gate = null;
    const last = this.state.roundIndex >= this.state.plan.length - 1;
    if (last) this.maybeAddTiebreak();
    this.state.phase = this.state.roundIndex >= this.state.plan.length - 1 ? 'end' : 'scores';
    if (this.state.phase === 'end') { this.state.endedAt = this.now(); this.record(); }
    this.fxSink(this.state.phase === 'end' ? 'whoosh' : 'reveal'); // the TV plays the fanfare when it uncovers the winner
  }

  private scores(): Record<string, number> {
    return Object.fromEntries(this.state.players.map((p) => [p.id, p.score]));
  }

  /** Keeps the tally in line with the game: in once it is over, out again if the host takes the end back. */
  private record() {
    const { gameId, phase, players, settings, endedAt } = this.state;
    if (gameId === undefined) return; // started before there was a tally
    const i = this.games.findIndex((g) => g.id === gameId);
    if (phase !== 'end') { if (i >= 0) this.games.splice(i, 1); return; }
    const game: FinishedGame = { id: gameId, endedAt: endedAt!, mode: settings.mode, length: settings.length, players: players.map(({ name, emoji, score }) => ({ name, emoji, score })) };
    if (i >= 0) this.games[i] = game; else this.games.push(game);
  }

  private maybeAddTiebreak() {
    const r = this.ranking();
    if (this.state.tiebreakDone || r.length < 2 || r[0].score !== r[1].score) return;
    const tied = r.filter((p) => p.score === r[0].score).map((p) => p.id);
    this.state.tiebreakDone = true;
    this.state.plan.push({ kind: 'estimate', opts: { count: 1, participants: tied }, multiplier: 1, title: 'Stechen' });
  }

  // ---------- actions ----------
  /** Names the question (and turn) on screen. An action that comes with another ticket was meant for an earlier one. */
  private ticket(): string {
    const { round, roundIndex } = this.state;
    return round ? [roundIndex, this.module!.questionId(round), this.module!.turn?.(round)].join('|') : '';
  }

  private hostTicket(): string {
    return [this.state.phase, this.roundStage(), this.ticket()].join('|');
  }

  /** Returns whether the action counted. */
  playerAction(pid: string, a: PlayerAction, ticket?: string): boolean {
    this.phonesBack(); // one of them at least
    if (this.state.phase !== 'round' || this.state.pausedAt !== null || !this.state.round || !this.player(pid)) return false;
    const due = this.state.round.deadline;
    if (due !== null && this.now() >= due && (this.cleared.get(pid) ?? 0) >= due) return false; // tapped after the end
    if (ticket !== undefined && ticket !== this.ticket()) return false;
    const picks = (this.state.picks ??= {});
    if (a.type === 'pick') {
      if (a.action && PICKABLE.has(a.action.type)) picks[pid] = { at: this.hostTicket(), action: a.action };
      else delete picks[pid];
      return true;
    }
    const before = JSON.stringify(this.state.round);
    this.module!.onPlayer(this.state.round, pid, a, this.ctx());
    const counted = JSON.stringify(this.state.round) !== before;
    if (counted) delete picks[pid];
    this.afterRoundChange();
    this.armAuto();
    this.settle();
    return counted;
  }

  hostAction(a: HostAction) {
    const { gate, ahead, showAt, pausedAt } = this.state;
    const hidden = pausedAt === null && (!!gate || (!!ahead && (showAt ?? 0) > this.now()));
    // "Next" while the next screen is already prepared means that one, not the one after it.
    if (a.type === 'goAhead' || (a.type === 'next' && hidden)) { if (hidden) this.hurry(); return; }
    this.runHost(a);
    this.armAuto();
    this.settle();
  }

  /** A repeated host click only counts if nothing has moved on since. */
  stillFits(ticket: string | undefined): boolean {
    return ticket === undefined || ticket === this.hostTicket();
  }

  private runHost(a: HostAction) {
    if (a.type === 'undo') { this.undo(); return; }
    if (!UNDOABLE.has(a.type) || this.state.phase === 'lobby') { this.applyHost(a); return; }
    const before = this.snapshot(this.undoLabel(a));
    this.applyHost(a);
    // Only remember actions that actually changed something.
    if (JSON.stringify(this.snapshot(before.label)) !== JSON.stringify(before)) {
      this.undoStack = [...this.undoStack.slice(1 - UNDO_DEPTH), before];
    }
  }

  private snapshot(label: string): UndoStep {
    const s = this.state;
    const deadline = s.round?.deadline ?? null;
    return structuredClone({
      label, phase: s.phase, plan: s.plan, roundIndex: s.roundIndex, round: s.round,
      remaining: deadline === null ? null : deadline - (s.pausedAt ?? this.now()),
      tiebreakDone: s.tiebreakDone,
      roundScores: s.roundScores,
      story: s.story,
      scores: this.scores(),
    });
  }

  /** The host button's own label when the action came from one, so the undo button reads like what was pressed. */
  private undoLabel(a: HostAction): string {
    const s = this.state;
    if (a.type === 'adjust') return `${a.delta > 0 ? '+' : ''}${a.delta} Punkte – ${this.player(a.pid)?.name ?? '?'}`;
    const key = JSON.stringify(a);
    const button = s.phase === 'round' && s.round ? this.module!.host(s.round, this.ctx()).buttons.find((b) => JSON.stringify(b.action) === key) : undefined;
    return button?.label ?? (s.phase === 'intro' ? 'Runde starten' : s.phase === 'scores' ? 'Nächste Runde' : 'Weiter');
  }

  /** Puts round, phase and scores back to before the last undoable host action. */
  private undo() {
    const s = this.state;
    const step = this.undoStack.at(-1);
    if (!step || s.pausedAt !== null) return;
    this.undoStack.pop();
    Object.assign(s, { phase: step.phase, plan: step.plan, roundIndex: step.roundIndex, round: step.round, tiebreakDone: step.tiebreakDone, roundScores: step.roundScores, story: step.story });
    s.gate = null;
    s.showAt = 0;
    s.auto = null; // give the restored screen its full time again
    if (s.round) s.round.deadline = step.remaining === null ? null : this.now() + step.remaining;
    // Score corrections go through award() so the TV shows them like any other change.
    const award = this.ctx().award;
    for (const p of s.players) if (p.id in step.scores) award(p.id, step.scores[p.id] - p.score, { raw: true });
    this.record();
    this.fxSink('whoosh');
  }

  private applyHost(a: Exclude<HostAction, { type: 'undo' }>) {
    if (a.type === 'start' || a.type === 'toLobby') Object.assign(this.state, { gate: null, showAt: 0 });
    const s = this.state;
    switch (a.type) {
      case 'start': {
        if (s.players.length === 0) return;
        const plan = buildPlan(a.settings, this.random);
        if (plan.length === 0) return; // every round left out: nothing to play
        s.settings = a.settings;
        this.catalog.ownFirst = a.settings.ownFirst !== false;
        s.plan = plan;
        this.catalog.heard = s.heard = {};
        s.roundIndex = 0;
        s.round = null;
        s.tiebreakDone = false;
        s.gameId = this.now();
        s.story = { rounds: [] };
        s.awards = [];
        s.pausedAt = null;
        s.noPhones = false;
        for (const p of s.players) p.score = 0;
        this.undoStack = [];
        s.phase = 'intro';
        this.fxSink('fanfare');
        return;
      }
      case 'toLobby':
        Object.assign(s, { phase: 'lobby', round: null, plan: [], roundIndex: 0, pausedAt: null, noPhones: false });
        this.undoStack = [];
        return;
      case 'resetScores':
        for (const p of s.players) p.score = 0;
        return;
      case 'kick':
        s.players = s.players.filter((p) => p.id !== a.pid);
        this.connected.delete(a.pid);
        if (s.gate) s.gate.missing = s.gate.missing.filter((k) => k !== a.pid);
        this.undoStack = []; // older snapshots may still reference the removed player
        if (s.round) this.afterRoundChange();
        return;
      case 'rename': {
        const p = this.player(a.pid);
        if (p && typeof a.name === 'string' && a.name.trim()) p.name = a.name.trim().slice(0, 16);
        if (s.phase === 'end') this.record();
        return;
      }
      case 'adjust': {
        const p = this.player(a.pid);
        if (p && typeof a.delta === 'number' && Number.isFinite(a.delta) && Math.abs(a.delta) <= 1_000_000) this.ctx().award(p.id, a.delta, { raw: true });
        if (s.phase === 'end') this.record();
        return;
      }
      case 'resetUsed':
        this.catalog.used.clear();
        return;
      case 'dropGame':
        if (s.phase === 'lobby') this.games.pop();
        return;
      case 'music':
        if (MUSIC_LEVELS.includes(a.level)) s.music = a.level;
        return;
      case 'pause':
        if (s.pausedAt === null) s.pausedAt = this.now();
        s.noPhones = false;
        return;
      case 'resume':
        this.resume();
        return;
      case 'flag': {
        const qid = s.round && this.module ? this.module.questionId(s.round) : null;
        if (!qid) return;
        this.catalog.flagged.add(qid);
        this.module!.onHost(s.round!, { type: 'skip' }, this.ctx());
        this.afterRoundChange();
        return;
      }
    }
    if (s.pausedAt !== null) return;
    if (a.type === 'next' && s.phase === 'intro') { this.startRound(); return; }
    if (a.type === 'next' && s.phase === 'scores') { s.roundIndex++; s.phase = 'intro'; this.fxSink('whoosh'); return; }
    if (s.phase === 'round' && s.round) {
      // Closing a question for everybody is like the end of its time. Skipping a single player's turn is the host's own decision.
      if (a.type !== 'next' || this.turn() || !this.countPicks()) this.module!.onHost(s.round, a, this.ctx());
      this.afterRoundChange();
    }
  }

  // ---------- views ----------
  private turn(): Turn | null {
    const s = this.state;
    const t = s.phase === 'round' && s.round ? this.module!.onTurn?.(s.round, this.ctx()) : null;
    const p = t && this.player(t.pid);
    return t && p ? { pid: p.id, name: p.name, emoji: p.emoji, color: p.color, you: t.you, others: t.others, over: !!t.over } : null;
  }

  private common(): CommonView {
    const s = this.state;
    const spec = this.spec;
    const noHost = !!s.settings.noHost;
    const info = spec && roundInfo(spec.kind, spec.points, spec.multiplier, spec.opts.columns as number | undefined);
    const showRound = spec && s.phase !== 'lobby' && s.phase !== 'end';
    return {
      serverNow: this.now(),
      showAt: s.showAt ?? 0,
      held: !!s.gate,
      holdMs: s.gate ? s.gate.max - s.gate.planned + 1000 : 0,
      screen: s.screen ?? 0,
      ticket: this.ticket(),
      phase: s.phase,
      paused: s.pausedAt !== null,
      noPhones: !!s.noPhones,
      roomCode: s.roomCode,
      joinUrl: '',
      players: s.players.map((p) => this.info(p)),
      roundIndex: s.roundIndex,
      roundCount: s.plan.length,
      round: showRound && info ? { kind: spec.kind, title: spec.title, subtitle: info.subtitle, rules: (noHost && info.rulesNoHost) || info.rules, multiplier: spec.multiplier } : null,
      plan: s.plan.map((r) => ({ kind: r.kind, title: r.title, multiplier: r.multiplier })),
      deadline: s.phase === 'round' ? s.round?.deadline ?? null : null,
      noHost,
      music: s.music ?? 'low',
      autoNextAt: s.auto?.at ?? null,
      awards: s.awards.slice(-12),
      turn: this.turn(),
      endedAt: s.phase === 'end' ? s.endedAt ?? 0 : null,
      secretScores: s.phase === 'round' && spec?.kind === 'finale' && ['judging', 'reveal'].includes(this.roundStage() ?? ''),
    };
  }

  tvView(joinUrl: string, qr: string): TvView {
    const s = this.state;
    const stage = s.phase === 'round' && s.round ? this.module!.tv(s.round, this.ctx()) : null;
    const ended = s.phase === 'end';
    const rows = ended ? tally(this.games, this.now()) : [];
    const wins = Object.fromEntries(s.players.flatMap((p) => { const w = winsOf(rows, p.name); return w ? [[p.id, { tonight: w.tonight, total: w.total }]] : []; }));
    return { ...this.common(), joinUrl, role: 'tv', qr: s.phase === 'lobby' ? qr : '', stage, before: s.phase === 'scores' ? s.roundScores ?? null : null, honors: ended ? honors(s.story, s.players) : [], wins };
  }

  playerView(pid: string): PlayerView {
    const s = this.state;
    const p = this.player(pid);
    let control: PlayerView['control'] = null;
    if (p && s.phase === 'round' && s.round) control = this.module!.player(s.round, pid, this.ctx());
    const { serverNow, showAt, held, holdMs, screen, ticket, phase, paused, roundIndex, roundCount, round, deadline, turn, endedAt, secretScores } = this.common();
    return {
      role: 'player', serverNow, showAt, held, holdMs, screen, ticket, phase, paused, roundIndex, roundCount, deadline, turn, endedAt, secretScores,
      round: round && { kind: round.kind, title: round.title, multiplier: round.multiplier, rules: phase === 'intro' ? round.rules : [] },
      me: p ? { id: p.id, name: p.name, emoji: p.emoji, color: p.color, score: p.score } : null,
      scores: s.players.map((x) => x.score).sort((a, b) => b - a),
      control,
      honors: phase === 'end' ? honors(s.story, s.players).filter((h) => h.pid === pid).map(({ title, text }) => ({ title, text })) : [],
    };
  }

  hostView(joinUrl: string, qr: string): HostView {
    const s = this.state;
    let stage = s.phase === 'round' && s.round ? this.module!.host(s.round, this.ctx()) : null;
    // Whoever holds the panel is playing too: no question data, no answers.
    if (stage && s.settings.noHost) stage = { title: stage.title, lines: ['Lösungen sind ausgeblendet, weil alle mitspielen.'], buttons: stage.buttons.filter((b) => b.action.type !== 'judge') };
    // The host's own clicks answer at once; what comes by itself appears together with everybody else's.
    const now = s.ahead ? {} : { showAt: 0, held: false };
    return { ...this.common(), ...now, ticket: this.hostTicket(), joinUrl, qr: s.phase === 'lobby' ? '' : qr, role: 'host', settings: s.settings, stage, undo: this.undoStack.at(-1)?.label ?? null, tally: s.phase === 'lobby' ? tally(this.games, this.now()) : [], lastGame: s.phase === 'lobby' ? lastGame(this.games) : null, catalog: this.catalog.stats() };
  }
}
