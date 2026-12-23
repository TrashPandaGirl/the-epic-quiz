import { randomBytes } from 'node:crypto';
import type {
  AwardFx, CommonView, FxEvent, GameSettings, HostAction, HostView, PlayerAction, PlayerInfo, PlayerView, TvView,
} from '../shared/types.ts';
import type { Catalog } from './questions.ts';
import { buildPlan, type RoundSpec } from './plan.ts';
import { SCORING } from './scoring.ts';
import { canStillAct } from './fairness.ts';
import { ROUND_INFO, type RoundCtx, type RoundModule, type RoundStateBase } from './rounds/round.ts';
import { blitz } from './rounds/blitz.ts';
import { estimate } from './rounds/estimate.ts';
import { board } from './rounds/board.ts';
import { million } from './rounds/million.ts';
import { smart10 } from './rounds/smart10.ts';
import { q1 } from './rounds/q1.ts';
import { finale } from './rounds/finale.ts';

export const ROUNDS: Record<RoundSpec['kind'], RoundModule> = { blitz, estimate, board, million, smart10, q1, finale };

export const PLAYER_COLORS = ['#ff5d73', '#ffb347', '#ffe066', '#7bd389', '#4dd4e8', '#6c8cff', '#b388ff', '#ff8ad8', '#c9f26b', '#ff9e7a'];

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
  awards: AwardFx[];
  awardSeq: number;
  tiebreakDone: boolean;
  /** Without a host: when the current screen moves on; `key` identifies that screen. */
  auto?: { key: string; at: number } | null;
  /** When the phase became 'end'. */
  endedAt?: number;
  /** Scores when the current round began. */
  roundScores?: Record<string, number>;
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
  scores: Record<string, number>;
}
const UNDOABLE = new Set<HostAction['type']>(['judge', 'next', 'skip', 'random', 'adjust']);
const UNDO_DEPTH = 10;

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
}

export class Game {
  state: GameState;
  connected = new Set<string>();
  /** Measured delay (there and back) per player in ms; kept up to date by the server. */
  readonly lag = new Map<string, number>();
  readonly catalog: Catalog;
  readonly now: () => number;
  readonly random: () => number;
  private fxSink: (sound: FxEvent['sound']) => void;
  private undoStack: UndoStep[] = [];

  constructor(deps: GameDeps, saved?: GameState) {
    this.catalog = deps.catalog;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.fxSink = deps.fx ?? (() => {});
    this.state = saved ?? {
      roomCode: newRoomCode(this.random), phase: 'lobby', settings: { ...DEFAULT_SETTINGS }, players: [], plan: [],
      roundIndex: 0, round: null, pausedAt: null, awards: [], awardSeq: 0, tiebreakDone: false,
    };
    this.catalog.ownFirst = this.state.settings.ownFirst !== false;
  }

  // ---------- players ----------
  join(name: string, emoji: string): Player {
    const clean = name.trim().slice(0, 16) || 'Spieler';
    let unique = clean;
    for (let i = 2; this.state.players.some((p) => p.name.toLowerCase() === unique.toLowerCase()); i++) unique = `${clean} ${i}`;
    const used = new Set(this.state.players.map((p) => p.color));
    const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[this.state.players.length % PLAYER_COLORS.length];
    const p: Player = { id: id(), token: id(16), name: unique, emoji: emoji.slice(0, 8) || '🙂', color, score: 0 };
    this.state.players.push(p);
    this.fxSink('join');
    return p;
  }

  byToken(token: string): Player | undefined {
    return this.state.players.find((p) => p.token === token);
  }

  private player(pid: string) {
    return this.state.players.find((p) => p.id === pid);
  }

  private info(p: Player): PlayerInfo {
    return { id: p.id, name: p.name, emoji: p.emoji, color: p.color, score: p.score, connected: this.connected.has(p.id) };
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
      noHost: !!this.state.settings.noHost,
      players: () => g.state.players.map((p) => g.info(p)),
      ranking: () => g.ranking(),
      score: (pid) => g.player(pid)?.score ?? 0,
      name: (pid) => g.player(pid)?.name ?? '?',
      lag: (pid) => g.lag.get(pid) ?? 0,
      award(pid, base, opts) {
        const p = g.player(pid);
        if (!p) return 0;
        const delta = opts?.raw ? Math.round(base) : Math.round(base * (g.spec?.multiplier ?? 1));
        if (delta === 0) return 0;
        p.score += delta;
        g.state.awards = [...g.state.awards.slice(-29), { id: ++g.state.awardSeq, pid, delta, at: g.now() }];
        return delta;
      },
      fx: (s) => this.fxSink(s),
    };
  }

  ranking(): PlayerInfo[] {
    return this.state.players.map((p) => this.info(p)).sort((a, b) => b.score - a.score);
  }

  /** The time the engine should call tick(); null while paused or nothing is timed. */
  deadline(): number | null {
    if (this.state.pausedAt !== null) return null;
    const round = this.state.round;
    if (round && round.deadline !== null) return round.deadline + this.grace(round);
    return this.state.auto?.at ?? null;
  }

  /** Answers sent just in time may still be on their way: wait for the slowest phone that can still act. */
  private grace(round: RoundStateBase): number {
    if (this.lag.size === 0) return 0;
    const ctx = this.ctx();
    const waiting = this.state.players.filter((p) => this.connected.has(p.id) && this.lag.get(p.id) && canStillAct(this.module!.player(round, p.id, ctx)));
    return Math.min(SCORING.lag.graceMaxMs, Math.max(0, ...waiting.map((p) => this.lag.get(p.id)!)));
  }

  tick() {
    const d = this.deadline();
    if (d === null || this.now() < d) return;
    const round = this.state.round;
    if (round && round.deadline !== null) {
      round.deadline = null; // the round sets a new one if it wants
      this.module!.onTimeout(round, this.ctx());
      this.afterRoundChange();
    } else {
      this.state.auto = null;
      this.undoStack = []; // undoing across an automatic step would wipe what was played since
      this.applyHost({ type: 'next' });
    }
    this.armAuto();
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
    if (s.auto?.key !== key) s.auto = { key, at: this.now() + delay * 1000 };
  }

  private startRound() {
    const spec = this.spec!;
    this.state.round = ROUNDS[spec.kind].create(this.ctx(), spec.opts);
    this.state.phase = 'round';
    this.state.roundScores = this.scores();
    this.afterRoundChange();
  }

  private afterRoundChange() {
    if (!this.state.round?.done) return;
    this.state.round = null;
    const last = this.state.roundIndex >= this.state.plan.length - 1;
    if (last) this.maybeAddTiebreak();
    this.state.phase = this.state.roundIndex >= this.state.plan.length - 1 ? 'end' : 'scores';
    if (this.state.phase === 'end') this.state.endedAt = this.now();
    this.fxSink(this.state.phase === 'end' ? 'whoosh' : 'reveal'); // the TV plays the fanfare when it uncovers the winner
  }

  private scores(): Record<string, number> {
    return Object.fromEntries(this.state.players.map((p) => [p.id, p.score]));
  }

  private maybeAddTiebreak() {
    const r = this.ranking();
    if (this.state.tiebreakDone || r.length < 2 || r[0].score !== r[1].score) return;
    const tied = r.filter((p) => p.score === r[0].score).map((p) => p.id);
    this.state.tiebreakDone = true;
    this.state.plan.push({ kind: 'estimate', opts: { count: 1, participants: tied }, multiplier: 1, title: 'Stechen' });
  }

  // ---------- actions ----------
  playerAction(pid: string, a: PlayerAction) {
    if (this.state.phase !== 'round' || this.state.pausedAt !== null || !this.state.round || !this.player(pid)) return;
    this.module!.onPlayer(this.state.round, pid, a, this.ctx());
    this.afterRoundChange();
    this.armAuto();
  }

  hostAction(a: HostAction) {
    this.runHost(a);
    this.armAuto();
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
    Object.assign(s, { phase: step.phase, plan: step.plan, roundIndex: step.roundIndex, round: step.round, tiebreakDone: step.tiebreakDone, roundScores: step.roundScores });
    s.auto = null; // give the restored screen its full time again
    if (s.round) s.round.deadline = step.remaining === null ? null : this.now() + step.remaining;
    // Score corrections go through award() so the TV shows them like any other change.
    const award = this.ctx().award;
    for (const p of s.players) if (p.id in step.scores) award(p.id, step.scores[p.id] - p.score, { raw: true });
    this.fxSink('whoosh');
  }

  private applyHost(a: Exclude<HostAction, { type: 'undo' }>) {
    const s = this.state;
    switch (a.type) {
      case 'start': {
        if (s.players.length === 0) return;
        const plan = buildPlan(a.settings, this.random);
        if (plan.length === 0) return; // every round left out: nothing to play
        s.settings = a.settings;
        this.catalog.ownFirst = a.settings.ownFirst !== false;
        s.plan = plan;
        s.roundIndex = 0;
        s.round = null;
        s.tiebreakDone = false;
        s.awards = [];
        s.pausedAt = null;
        for (const p of s.players) p.score = 0;
        this.undoStack = [];
        s.phase = 'intro';
        this.fxSink('fanfare');
        return;
      }
      case 'toLobby':
        Object.assign(s, { phase: 'lobby', round: null, plan: [], roundIndex: 0, pausedAt: null });
        this.undoStack = [];
        return;
      case 'resetScores':
        for (const p of s.players) p.score = 0;
        return;
      case 'kick':
        s.players = s.players.filter((p) => p.id !== a.pid);
        this.connected.delete(a.pid);
        this.undoStack = []; // older snapshots may still reference the removed player
        if (s.round) this.afterRoundChange();
        return;
      case 'rename': {
        const p = this.player(a.pid);
        if (p && typeof a.name === 'string' && a.name.trim()) p.name = a.name.trim().slice(0, 16);
        return;
      }
      case 'adjust': {
        const p = this.player(a.pid);
        if (p && typeof a.delta === 'number' && Number.isFinite(a.delta) && Math.abs(a.delta) <= 1_000_000) this.ctx().award(p.id, a.delta, { raw: true });
        return;
      }
      case 'resetUsed':
        this.catalog.used.clear();
        return;
      case 'pause':
        if (s.pausedAt === null) s.pausedAt = this.now();
        return;
      case 'resume':
        if (s.pausedAt !== null) {
          if (s.round?.deadline) s.round.deadline += this.now() - s.pausedAt;
          if (s.auto) s.auto.at += this.now() - s.pausedAt;
          s.pausedAt = null;
        }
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
      this.module!.onHost(s.round, a, this.ctx());
      this.afterRoundChange();
    }
  }

  // ---------- views ----------
  private common(): CommonView {
    const s = this.state;
    const spec = this.spec;
    const noHost = !!s.settings.noHost;
    const info = spec && ROUND_INFO[spec.kind];
    const showRound = spec && s.phase !== 'lobby' && s.phase !== 'end';
    return {
      serverNow: this.now(),
      phase: s.phase,
      paused: s.pausedAt !== null,
      roomCode: s.roomCode,
      joinUrl: '',
      players: s.players.map((p) => this.info(p)),
      roundIndex: s.roundIndex,
      roundCount: s.plan.length,
      round: showRound && info ? { kind: spec.kind, title: spec.title, subtitle: info.subtitle, rules: (noHost && info.rulesNoHost) || info.rules, multiplier: spec.multiplier } : null,
      plan: s.plan.map((r) => ({ kind: r.kind, title: r.title, multiplier: r.multiplier })),
      deadline: s.phase === 'round' ? s.round?.deadline ?? null : null,
      noHost,
      autoNextAt: s.auto?.at ?? null,
      awards: s.awards,
      endedAt: s.phase === 'end' ? s.endedAt ?? 0 : null,
      secretScores: s.phase === 'round' && spec?.kind === 'finale' && ['judging', 'reveal'].includes(this.roundStage() ?? ''),
    };
  }

  tvView(joinUrl: string, qr: string): TvView {
    const s = this.state;
    const stage = s.phase === 'round' && s.round ? this.module!.tv(s.round, this.ctx()) : null;
    return { ...this.common(), joinUrl, role: 'tv', qr, stage, before: s.phase === 'scores' ? s.roundScores ?? null : null };
  }

  playerView(pid: string): PlayerView {
    const s = this.state;
    const p = this.player(pid);
    let control: PlayerView['control'] = null;
    if (p && s.phase === 'round' && s.round) control = this.module!.player(s.round, pid, this.ctx());
    return { ...this.common(), role: 'player', me: p ? this.info(p) : null, control };
  }

  hostView(joinUrl: string): HostView {
    const s = this.state;
    let stage = s.phase === 'round' && s.round ? this.module!.host(s.round, this.ctx()) : null;
    // Whoever holds the panel is playing too: no question data, no answers.
    if (stage && s.settings.noHost) stage = { title: stage.title, lines: ['Lösungen sind ausgeblendet, weil alle mitspielen.'], buttons: stage.buttons.filter((b) => b.action.type !== 'judge') };
    return { ...this.common(), joinUrl, role: 'host', settings: s.settings, stage, undo: this.undoStack.at(-1)?.label ?? null, catalog: this.catalog.stats() };
  }
}
