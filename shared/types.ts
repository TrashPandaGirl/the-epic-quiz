// Types shared by server and clients.

// ---------- Questions ----------
export type Difficulty = 1 | 2 | 3 | 4 | 5;

interface QBase {
  id: string;
  difficulty: Difficulty;
  category: string; // filled in by the loader from the file
  categorySlug: string;
  own?: boolean; // from eigene-fragen/
}
export interface McQuestion extends QBase { type: 'mc'; prompt: string; answer: string; wrong: string[]; note?: string }
export interface EstimateQuestion extends QBase { type: 'estimate'; prompt: string; answer: number; unit: string }
export interface OrderQuestion extends QBase { type: 'order'; prompt: string; items: string[] }
export interface Smart10Item { label: string; answer: boolean | string | number }
export interface Smart10Question extends QBase {
  type: 'smart10'; prompt: string; answerKind: 'bool' | 'choice' | 'number'; choices?: string[]; items: Smart10Item[];
}
export interface Q1Question extends QBase { type: 'q1'; answer: string; hints: string[]; falseHint: number; wrong: string[] }
export type Question = McQuestion | EstimateQuestion | OrderQuestion | Smart10Question | Q1Question;
export type QuestionType = Question['type'];
/** A question as it is written down: its category comes from the file. */
export type Written<Q = Question> = Q extends Question ? Omit<Q, 'category' | 'categorySlug' | 'own'> : never;
export type OwnQuestion = Written;

// ---------- Game config ----------
export type RoundKind = 'blitz' | 'estimate' | 'board' | 'million' | 'smart10' | 'q1' | 'finale';
export type GameMode = 'ultimate' | 'board' | 'million' | 'smart10' | 'q1' | 'estimate' | 'blitz';
export type GameLength = 'short' | 'medium' | 'long';

export interface GameSettings {
  mode: GameMode;
  length: GameLength;
  shuffle: boolean; // ultimate only: random order (finale stays last)
  disabled: RoundKind[]; // ultimate only: rounds left out
  order?: RoundKind[]; // ultimate only: the host's own order of rounds (ignored when shuffled; finale stays last)
  noHost?: boolean; // everyone plays: the game judges and moves on by itself
  ownFirst?: boolean; // own questions before the built-in ones; on unless switched off
}

/** Background music on the TV. Belongs to the evening, not to one game, so it can be changed at any time. */
export const MUSIC_LEVELS = ['off', 'low', 'high'] as const;
export type MusicLevel = (typeof MUSIC_LEVELS)[number];

// ---------- Players ----------
export interface PlayerInfo {
  id: string;
  name: string;
  emoji: string;
  color: string;
  score: number;
  connected: boolean;
  /** Bad reception: this phone gets its screens late. */
  weak: boolean;
}

/** An award after the winner, e.g. for the fastest buzzer. */
export interface Honor { pid: string; title: string; text: string }

/** Games won, tonight and across all evenings. */
export interface TallyRow { name: string; emoji: string; tonight: number; total: number; games: number }

export interface AwardFx { id: number; pid: string; delta: number; at: number }

// ---------- Actions (client -> server) ----------
/** `reaction`: ms on this phone's own clock since the question appeared, so a slow connection costs nothing. */
export type PlayerAction =
  | { type: 'choose'; index: number; reaction?: number }
  | { type: 'number'; value: number }
  | { type: 'text'; value: string }
  /** `reaction`: ms between green on this phone and the press; null = pressed before this phone turned green. */
  | { type: 'buzz'; reaction?: number | null }
  | { type: 'wager'; value: number }
  | { type: 'order'; order: number[]; reaction?: number }
  | { type: 'cell'; col: number; row: number }
  | { type: 'category'; index: number }
  | { type: 'joker'; joker: 'fifty' | 'audience' | 'phone'; friend?: string }
  | { type: 'lock'; index: number }
  | { type: 'quit' }
  | { type: 'pass' }
  | { type: 'smart10'; item: number; answer: boolean | string | number }
  /** `shown`: how many hints this phone was showing. */
  | { type: 'q1'; answer: number; falseHint: number | null; shown?: number }
  /** Q1: mark (or clear) the false hint after the answer is locked in. */
  | { type: 'falseHint'; hint: number | null }
  /** Picked on this phone but not confirmed: `action` counts when the time runs out. null = nothing picked any more. */
  | { type: 'pick'; action: PlayerAction | null };

export type HostAction =
  | { type: 'next' }
  | { type: 'skip' }
  | { type: 'judge'; correct: boolean; pid?: string }
  | { type: 'random' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'adjust'; pid: string; delta: number }
  | { type: 'flag' }
  | { type: 'start'; settings: GameSettings }
  | { type: 'toLobby' }
  | { type: 'resetScores' }
  | { type: 'kick'; pid: string }
  | { type: 'rename'; pid: string; name: string }
  | { type: 'resetUsed' }
  /** Takes the last finished game out of the tally (a test game, for example). */
  | { type: 'dropGame' }
  | { type: 'music'; level: MusicLevel }
  | { type: 'undo' }
  /** Do not wait any longer for devices that lack the next screen. */
  | { type: 'goAhead' };

// ---------- Views (server -> client) ----------
/** Die Million: points the hot seat leaves with after a right answer, when quitting now, after a wrong answer. */
export interface Stakes { right: number; quit: number; wrong: number }

/** What a phone should render. Rounds describe controls; the phone just draws them. */
export type PlayerControl =
  | { ui: 'wait'; title: string; text?: string }
  | { ui: 'choice'; title: string; act?: 'choose' | 'category'; prompt?: string; options: { label: string; disabled?: boolean }[]; selected?: number | null; locked: boolean; hint?: string; /** A tap counts at once (changeable until `locked`). Without it: pick first, then lock in. */ live?: boolean }
  | { ui: 'number'; title: string; prompt: string; unit: string; submitted: number | null }
  | { ui: 'text'; title: string; prompt: string; submitted: string | null }
  | { ui: 'wager'; title: string; text: string; min: number; max: number; /** The stake if the time runs out and nothing was chosen. */ untouched: number; submitted: number | null; /** `max` is less than all of the own points. */ limited?: boolean }
  | { ui: 'buzzer'; title: string; state: 'waiting' | 'ready' | 'locked' | 'won' | 'out'; text?: string; lockedUntil?: number }
  | { ui: 'order'; title: string; prompt: string; items: string[]; submitted: boolean }
  | { ui: 'board'; title: string; categories: string[]; cells: { value: number; used: boolean }[][] }
  | {
      ui: 'hotseat'; title: string; prompt: string; options: { label: string; disabled?: boolean; /** Joker result for this answer. */ note?: string }[];
      jokers: { fifty: boolean; audience: boolean; phone: boolean }; friends: { id: string; name: string }[];
      locked: number | null; stakes: Stakes; busy?: string;
    }
  | {
      ui: 'smart10'; title: string; prompt: string; answerKind: 'bool' | 'choice' | 'number'; choices: string[];
      items: { label: string; open: boolean }[]; myTurn: boolean; chips: number; status: string; canPass: boolean;
    }
  | { ui: 'q1'; title: string; options: string[]; hints: string[]; submitted: { answer: number; falseHint: number | null } | null; value: number; bonus: number; /** No more hints to come: the timer now ends the question. */ last: boolean };

export interface HostButton { label: string; action: HostAction; tone?: 'good' | 'bad' | 'main' }
export interface HostRoundView { title: string; lines: string[]; answer?: string; buttons: HostButton[] }

/** Round-specific TV payload; each round kind has its own shape (see client/src/tv). */
export interface TvRoundView { kind: RoundKind; [k: string]: unknown }

/** The one player everybody is waiting for. White on every device: all of this player's phone, a bar on the others, a tile on the TV. */
export interface Turn { pid: string; name: string; emoji: string; color: string; you: string; others: string; over: boolean }

export interface CommonView {
  serverNow: number;
  /** Server time at which every device switches to this screen; in the past = at once. */
  showAt: number;
  /** Not everybody has this screen yet: keep it hidden until the next message says when. */
  held: boolean;
  /** Should that message never come: show it this long after `showAt`. */
  holdMs: number;
  /** Counts shared screens, so the server knows which one a device has. */
  screen: number;
  /** Comes back with every action: says which question it was meant for. */
  ticket: string;
  phase: 'lobby' | 'intro' | 'round' | 'scores' | 'end';
  paused: boolean;
  /** Paused by itself, because no phone can be reached. */
  noPhones: boolean;
  roomCode: string;
  joinUrl: string;
  players: PlayerInfo[];
  roundIndex: number;
  roundCount: number;
  round: { kind: RoundKind; title: string; subtitle: string; rules: string[]; multiplier: number } | null;
  plan: { kind: RoundKind; title: string; multiplier: number }[];
  deadline: number | null;
  noHost: boolean;
  music: MusicLevel;
  /** Without a host: when the game moves on by itself, or null. */
  autoNextAt: number | null;
  awards: AwardFx[];
  turn: Turn | null;
  /** When the game ended; the ceremony runs from here (shared/ceremony.ts). Null before the end. */
  endedAt: number | null;
  /** Totals stay hidden between the judged finale and the ceremony, so nobody can read the winner early. */
  secretScores: boolean;
}

export interface TvView extends CommonView {
  role: 'tv';
  qr: string;
  stage: TvRoundView | null;
  /** Between rounds: everyone's score when the last round began, so the TV can show who moved. */
  before: Record<string, number> | null;
  /** After the ceremony; empty before the end. `wins` by player id. */
  honors: Honor[];
  wins: Record<string, { tonight: number; total: number }>;
}
/** Only what a phone draws: it is sent again whenever it changes, and small messages survive bad reception. */
export interface PlayerView extends Pick<CommonView, 'serverNow' | 'showAt' | 'held' | 'holdMs' | 'screen' | 'ticket' | 'phase' | 'paused' | 'roundIndex' | 'roundCount' | 'deadline' | 'turn' | 'endedAt' | 'secretScores'> {
  role: 'player';
  /** `rules` only while the round is introduced. */
  round: { kind: RoundKind; title: string; multiplier: number; rules: string[] } | null;
  me: Omit<PlayerInfo, 'connected' | 'weak'> | null;
  /** All scores, best first. */
  scores: number[];
  control: PlayerControl | null;
  /** Your own awards, once the game is over. */
  honors: Omit<Honor, 'pid'>[];
}
export interface HostView extends CommonView {
  role: 'host';
  /** Way back in for whoever lost the page; empty in the lobby, where the TV shows it. */
  qr: string;
  settings: GameSettings;
  stage: HostRoundView | null;
  /** Label of the host action that 'undo' would take back, or null. */
  undo: string | null;
  /** Everybody who ever won or played; only in the lobby, so it never gives the winner away. */
  tally: TallyRow[];
  /** The game 'dropGame' would take out; only in the lobby. */
  lastGame: { endedAt: number; winners: string[] } | null;
  catalog: { categories: number; questions: Record<QuestionType, number>; unused: Record<QuestionType, number>; /** Unused mc questions of difficulty 1 to 5. */ unusedMc: number[]; own: { total: number; unused: number } };
}
export type AnyView = TvView | PlayerView | HostView;

/**
 * Client -> server: joining. `key` is chosen by the phone and makes asking twice harmless.
 * `claim`: what to do if somebody of this name is in the game but offline. 'ask' = send 'join-taken' back,
 * 'yes' = that is me, give me the seat, 'no' = that is somebody else. Pages opened before an update leave it out.
 */
export interface JoinRequest { name: string; emoji: string; room: string; key?: string; claim?: 'ask' | 'yes' | 'no' }

/** Host -> server: own questions made in the panel, answered with an OwnReply. Only in the lobby. */
export type OwnRequest = { op: 'list' } | { op: 'save'; question: unknown; /** Id of the question it takes the place of. */ replace?: string } | { op: 'remove'; id: string };
export interface OwnReply { ok: boolean; problem?: string; questions: OwnQuestion[] }

/** Client -> server: an action with everything needed to repeat it safely after the connection broke. */
export interface Sent<A> { id: string; action: A; ticket?: string; /** Sent before, no answer came. */ again?: boolean }

/** `at`: server time, so the sound comes together with its screen. */
export interface FxEvent { at: number; sound: 'buzz' | 'correct' | 'wrong' | 'reveal' | 'tick' | 'fanfare' | 'lock' | 'join' | 'whoosh' }
