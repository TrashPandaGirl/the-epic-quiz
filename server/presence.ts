/** Phones send something at least every 3 s. Quiet for longer than this means: cannot be reached right now. */
export const GONE_MS = 4500;
/** Quiet for longer than this: probably left, nobody waits for it when the time is up. */
export const LEFT_MS = 10_000;
/** Once the first phone is back, the others get this long before the game goes on. */
const GATHER_MS = 4000;

/**
 * Keeps an eye on when every phone was last heard. If none can be reached any more, it is the network and not a player,
 * and the game should stop its clock. All times are the server's.
 */
export class Presence {
  private readonly last = new Map<string, number>();
  private checkedAt: number;
  private halted = false;
  private expected: string[] = [];
  private firstBack: number | null = null;
  private overruled = false;

  constructor(private start: number) { this.checkedAt = start; }

  hear(pid: string, now: number) { this.last.set(pid, now); }
  lastHeard(pid: string): number | undefined { return this.last.get(pid); }
  quietFor(pid: string, now: number): number { return now - (this.last.get(pid) ?? this.start); }

  /** Call often. `halted`: the game's clock stands still because of an earlier 'gone'. */
  check(pids: string[], halted: boolean, now: number): 'gone' | 'back' | null {
    const pause = now - this.checkedAt;
    this.checkedAt = now;
    if (pause > 2000) { // the laptop itself was asleep: nobody could be heard
      this.start += pause;
      for (const [pid, at] of this.last) this.last.set(pid, at + pause);
    }
    const here = pids.filter((pid) => this.quietFor(pid, now) < GONE_MS);
    const was = this.halted;
    this.halted = halted;
    if (!halted) {
      if (was && !here.length) this.overruled = true; // the host goes on without phones: leave it at that
      if (here.length) this.overruled = false;
      return pids.length && !here.length && !this.overruled ? 'gone' : null;
    }
    if (!was) {
      this.expected = pids.filter((pid) => this.quietFor(pid, now) < LEFT_MS);
      this.firstBack = null;
    }
    if (!here.length) { this.firstBack = null; return null; }
    this.firstBack ??= now;
    const all = this.expected.every((pid) => here.includes(pid) || !pids.includes(pid));
    if (!all && now - this.firstBack < GATHER_MS) return null;
    this.halted = false;
    return 'back';
  }
}
