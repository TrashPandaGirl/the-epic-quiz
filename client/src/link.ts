import { io, type Socket } from 'socket.io-client';
import type { ServerClock } from '../../shared/clock.ts';
import type { AnyView, FxEvent, HostAction, PlayerAction, Sent } from '../../shared/types.ts';

/** The connection is taken for dead when the server owes an answer and nothing at all has come for this long … */
const SILENT_MS = 5000;
/** … or for this long while a tap is waiting to be confirmed. */
const SILENT_WITH_TAP_MS = 3000;
/** How quickly the server must answer after the phone was asleep. */
const SILENT_AFTER_SLEEP_MS = 1500;
/** On a slow line an answer is only overdue after several times its usual delay. */
const PATIENCE = 3;
/** How long one attempt to connect may take. Mostly short, because a new attempt often gets through where the old one
 *  hangs; in between long, for lines so slow that a short one never succeeds. */
const CONNECT_MS = [4000, 8000, 4000, 15_000];
/** Connecting takes several trips. Once the usual delay is known, no attempt is given up before that. */
const CONNECT_TRIPS = 6;
const ASK_EVERY_MS = 3000;
const CHECK_EVERY_MS = 500;
/** Shorter breaks are not worth a word: the page just carries on. */
const QUIET_BREAK_MS = 1500;
/** Safety net for a completely wrong clock. */
const LONGEST_WAIT_MS = 15_000;

interface Waiting { kind: 'action' | 'host'; msg: Sent<PlayerAction | HostAction>; since: number | null; answer: (counted: boolean) => void }

export interface LinkEvents<V> {
  view(v: V): void;
  connected(on: boolean): void;
  fx?(e: FxEvent): void;
  /** Everything else the server says. */
  other?(event: string, msg: any): void;
  /** Who this page is; null = not known yet. Sent on every (re)connect. */
  hello(): Record<string, unknown> | null;
}

/**
 * One page's connection to the server, made for bad reception: taps are repeated until the server has confirmed them,
 * dead connections are replaced within seconds, and shared screens appear at the moment the server names.
 */
export class Link<V extends AnyView> {
  readonly socket: Socket;
  private outbox: Waiting[] = [];
  private ready = false; // the server knows who this page is
  private heardAt = Date.now();
  private askedAt: number | null = null;
  private patience = SILENT_MS;
  private trips: number[] = []; // the last delays, there and back
  private failed = 0; // attempts to connect in a row
  private began = Date.now(); // the present one
  private took = 0; // connecting, the first hint at how slow the line is
  private checkedAt = Date.now();
  private shown: V | null = null;
  private forget = () => {}; // drops the screen that is waiting for its moment
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private timers: ReturnType<typeof setInterval>[];

  constructor(private readonly on: LinkEvents<V>, private readonly clock: ServerClock, url?: string) {
    const options = {
      transports: ['websocket', 'polling'], tryAllTransports: true, forceNew: true,
      auth: { confirmsViews: true, page: newId() },
      reconnectionDelay: 300, reconnectionDelayMax: 1000, timeout: CONNECT_MS[0],
    };
    const socket = (this.socket = url ? io(url, options) : io(options));
    socket.on('connect_error', () => {
      this.failed++;
      this.allowConnecting();
      // Some networks swallow WebSockets without a word: begin every other attempt with plain requests.
      socket.io.opts.transports = this.failed % 2 ? ['polling', 'websocket'] : ['websocket', 'polling'];
    });
    socket.io.on('reconnect_attempt', () => { this.began = Date.now(); });
    socket.on('connect', () => {
      this.took = Date.now() - this.began;
      clearTimeout(this.quiet);
      this.on.connected(true);
      this.heard();
      this.ask(SILENT_MS);
      const hello = this.on.hello();
      if (hello) socket.emit('hello', hello);
    });
    socket.on('disconnect', () => {
      this.ready = false;
      this.askedAt = null;
      clearTimeout(this.quiet);
      this.quiet = setTimeout(() => this.on.connected(false), QUIET_BREAK_MS);
    });
    socket.onAny(() => this.heard());
    socket.on('view', (v: V, arrived?: () => void) => { arrived?.(); this.receive(v); });
    socket.on('lag', (answer: () => void) => answer()); // the server measures this page's delay
    socket.on('fx', (e: FxEvent) => { this.at(e.at, () => this.on.fx?.(e)); });
    for (const event of ['auth', 'joined', 'need-join', 'join-error', 'join-taken', 'waiting']) {
      socket.on(event, (msg) => {
        if (event === 'joined' || (event === 'auth' && msg.ok)) this.identified();
        if (event === 'need-join') this.outbox.splice(0).forEach((w) => w.answer(false));
        this.on.other?.(event, msg);
      });
    }
    this.timers = [setInterval(() => this.ask(SILENT_MS), ASK_EVERY_MS), setInterval(() => this.check(), CHECK_EVERY_MS)];
  }

  /** Resolves once the server has it: whether it counted. Survives any number of broken connections until then. */
  send(kind: 'action', a: PlayerAction): Promise<boolean>;
  send(kind: 'host', a: HostAction): Promise<boolean>;
  send(kind: 'action' | 'host', action: PlayerAction | HostAction): Promise<boolean> {
    return new Promise((answer) => {
      const w: Waiting = { kind, msg: { id: newId(), action, ticket: this.shown?.ticket }, since: null, answer };
      // Only the latest pick matters: older ones need not be repeated.
      if (action.type === 'pick') this.outbox = this.outbox.filter((x) => x.msg.action.type !== 'pick' || (x.answer(false), false));
      this.outbox.push(w);
      this.deliver(w);
    });
  }

  /** The page is visible again: phones lose their connection while asleep, often without noticing. */
  wake() {
    if (!this.socket.connected) this.reconnect();
    else { this.askedAt = null; this.heard(); this.ask(SILENT_AFTER_SLEEP_MS); }
  }

  close() {
    this.forget();
    clearTimeout(this.quiet);
    this.timers.forEach(clearInterval);
    this.socket.removeAllListeners();
    this.socket.offAny();
    this.socket.disconnect();
  }

  private identified() {
    this.ready = true;
    for (const w of [...this.outbox]) this.deliver(w);
  }

  private deliver(w: Waiting) {
    if (!this.ready || !this.socket.connected) return; // follows as soon as the server knows us again
    const again = w.since !== null;
    w.since = Date.now();
    this.socket.emit(w.kind, { ...w.msg, again }, (counted: boolean) => {
      this.heard();
      if (!this.outbox.includes(w)) return;
      this.outbox = this.outbox.filter((x) => x !== w);
      w.answer(counted);
    });
  }

  private heard() { this.heardAt = Date.now(); }

  /** Asks for the server's time, which also shows whether the connection is still alive. */
  private ask(patience: number) {
    if (!this.socket.connected || this.askedAt !== null) return;
    const askedAt = (this.askedAt = Date.now());
    this.patience = patience;
    this.socket.emit('clock', (now: number) => {
      this.heard();
      this.failed = 0; // only now it is certain that this way works
      this.clock.answered(now, askedAt, Date.now());
      this.trips = [...this.trips, Date.now() - askedAt].slice(-3);
      this.allowConnecting();
      this.askedAt = null;
    });
  }

  private allowConnecting() {
    const needed = this.trips.length ? CONNECT_TRIPS * Math.min(...this.trips) : 0;
    this.socket.io.timeout(Math.min(Math.max(...CONNECT_MS), Math.max(CONNECT_MS[this.failed % CONNECT_MS.length], needed)));
  }

  private check() {
    const now = Date.now();
    const slept = now - this.checkedAt > 4 * CHECK_EVERY_MS;
    this.checkedAt = now;
    if (slept) { this.wake(); return; } // the browser had stopped this page: its silence means nothing
    if (!this.socket.connected) return;
    const usual = PATIENCE * (this.trips.length ? Math.min(...this.trips) : this.took);
    const silent = (since: number | null, limit: number) => since !== null && now - Math.max(since, this.heardAt) > Math.max(limit, usual);
    const tap = this.outbox.find((w) => w.since !== null);
    if (silent(this.askedAt, this.patience) || silent(tap?.since ?? null, SILENT_WITH_TAP_MS)) this.reconnect();
  }

  private reconnect() {
    this.socket.disconnect();
    this.began = Date.now();
    this.socket.connect();
  }

  private at(time: number, fn: () => void): () => void {
    const wait = Math.min(LONGEST_WAIT_MS, time - (Date.now() + this.clock.offset));
    if (wait <= 0) { fn(); return () => {}; }
    const t = setTimeout(fn, wait);
    return () => clearTimeout(t);
  }

  private receive(v: V) {
    this.clock.heard(v.serverNow, Date.now());
    this.forget();
    this.forget = () => {};
    const show = () => { this.shown = v; this.on.view(v); };
    const due = v.showAt + (v.held ? v.holdMs : 0);
    if (due <= Date.now() + this.clock.offset) { show(); return; }
    // The new screen has to wait, but a pause is for now.
    if (this.shown && this.shown.paused !== v.paused) this.on.view((this.shown = { ...this.shown, paused: v.paused }));
    if (!v.paused) this.forget = this.at(due, show); // after a pause the server names a new moment
  }
}

export function newId(): string {
  // crypto.randomUUID only exists on https pages; the quiz usually runs on plain http in the Wi-Fi.
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
}
