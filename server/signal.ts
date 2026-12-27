// What the measured delays say about a device. A sample is the time there and back in ms, null = no answer.
import { MAX_LEAD_MS } from '../shared/clock.ts';

export type Sample = number | null;
export const SAMPLES = 5;

const answered = (samples: Sample[]) => samples.filter((s) => s !== null).sort((a, b) => b - a);

/** Slowest of the last answers, for everything where a player must not lose out. */
export const slowest = (samples: Sample[]): number => answered(samples)[0] ?? 0;

/** The usual delay of the slowest device. One stray delay per device is ignored, otherwise it would slow the whole
 *  game down; a device that does not answer at all does not count. */
function usual(devices: Sample[][]): number | null {
  const each = devices.filter((d) => d.length && d.at(-1) !== null).map((d) => { const a = answered(d); return a[1] ?? a[0]; });
  return each.length ? Math.max(...each) : null;
}
const ahead = (delay: number | null, trips: number) => (delay === null ? 0 : Math.round(Math.min(MAX_LEAD_MS, trips * delay + 50)));

/** How far ahead a shared screen is sent so that it is there in time: one trip, plus a round trip because an earlier
 *  screen may still wait for its confirmation. */
export const leadMs = (devices: Sample[][]): number => ahead(usual(devices), 1.5);

/** How long the short "show it now" needs, once every device has the screen: one trip, which may take longer than half the round trip. */
export const tripMs = (devices: Sample[][]): number => ahead(usual(devices), 0.75);

/** Bad reception: twice within the last three samples too slow to show a shared screen in time. */
export function weak(samples: Sample[]): boolean {
  return samples.slice(-3).filter((s) => s === null || 1.5 * s + 50 > MAX_LEAD_MS).length >= 2;
}
