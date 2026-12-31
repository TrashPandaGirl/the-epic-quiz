/** Shared moments (question, green buzzer, solution) are announced at most this long before everybody shows them. */
export const MAX_LEAD_MS = 1000;

/**
 * Finds the difference between the server's clock and this device's although messages take their time.
 * Best is an answer to a question: half of the way there and back is taken off, and the quickest answer is the most exact.
 * Until there is one, plain messages help: a late one makes the server look too far behind, never ahead.
 */
export class ServerClock {
  private samples: { at: number; diff: number; trip: number }[] = [];
  constructor(private readonly windowMs = 60_000) {}

  /** The server's time as told in any message. */
  heard(serverNow: number, localNow: number) {
    this.add({ at: localNow, diff: serverNow - localNow, trip: Infinity });
  }

  /** The server's time as told in the answer to a question asked at `askedAt`. */
  answered(serverNow: number, askedAt: number, localNow: number) {
    const trip = localNow - askedAt;
    if (trip >= 0) this.add({ at: localNow, diff: serverNow + trip / 2 - localNow, trip });
  }

  private add(sample: { at: number; diff: number; trip: number }) {
    this.samples = [...this.samples.filter((s) => Math.abs(sample.at - s.at) < this.windowMs), sample];
  }

  get offset(): number {
    return this.samples.reduce((a, b) => (b.trip < a.trip || (b.trip === a.trip && b.diff > a.diff) ? b : a), { diff: this.samples.length ? -Infinity : 0, trip: Infinity }).diff;
  }
}
