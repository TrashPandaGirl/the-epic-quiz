// Fair timing on slow connections: phones measure their own time, the server keeps the claims plausible.
import type { PlayerControl } from '../shared/types.ts';
import { SCORING } from './scoring.ts';
import type { RoundCtx } from './rounds/round.ts';

/** How much of the elapsed time a phone may put down to its connection. */
function maxLag(ctx: RoundCtx, pid: string): number {
  const { claimMinMs, claimMaxMs } = SCORING.lag;
  // An answer that had to wait for a new connection counts from the tap: the server saw for itself how long the phone was gone.
  return Math.max(ctx.outage(pid), Math.min(claimMaxMs, Math.max(claimMinMs, 2 * ctx.lag(pid))));
}

/** How long a player really took. `elapsed` = on the server's clock until the message arrived, `claimed` = on the phone's. */
export function deviceTime(ctx: RoundCtx, pid: string, elapsed: number, claimed: unknown): number {
  elapsed = Math.max(0, elapsed);
  const c = typeof claimed === 'number' && Number.isFinite(claimed) ? claimed : elapsed;
  return Math.round(Math.min(elapsed, Math.max(c, elapsed - maxLag(ctx, pid), 0)));
}

/** Whether something that happened `ago` ms ago may not have been on this phone yet when it sent its message. */
export function mayHaveMissed(ctx: RoundCtx, pid: string, ago: number): boolean {
  return ago < maxLag(ctx, pid);
}

/** Whether this phone could still send something that counts, so a deadline has to wait for its connection. */
export function canStillAct(c: PlayerControl): boolean {
  switch (c.ui) {
    case 'wait': return false;
    case 'choice': return !c.locked;
    case 'buzzer': return c.state === 'ready';
    case 'order': return !c.submitted;
    case 'wager': return c.submitted === null;
    case 'hotseat': return c.locked === null && !c.busy;
    case 'smart10': return c.myTurn;
    default: return true;
  }
}
