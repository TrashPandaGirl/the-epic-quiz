import { describe, expect, it, vi } from 'vitest';
import { ServerClock } from '../shared/clock.ts';
import { Once, latestOnly } from './delivery.ts';

describe('bad reception', () => {
  it('keeps the clock right when messages arrive late', () => {
    const clock = new ServerClock();
    const heard = (local: number, delay: number) => clock.heard(local + 5000 - delay, local); // server is 5 s ahead
    heard(1000, 20);
    expect(clock.offset).toBe(4980);
    heard(2000, 1400);
    expect(clock.offset).toBe(4980);
    heard(3000, 5);
    expect(clock.offset).toBe(4995);
  });

  it('takes the way there and back off, and trusts the quickest answer', () => {
    const clock = new ServerClock(); // server is 5 s ahead, 150 ms each way
    clock.heard(1000 + 5000 - 150, 1000);
    expect(clock.offset).toBe(4850);
    clock.answered(2150 + 5000, 2000, 2300);
    expect(clock.offset).toBe(5000);
    clock.answered(3900 + 5000, 3000, 4000); // slow and lopsided
    clock.heard(4000 + 5000 - 2, 4000);
    expect(clock.offset).toBe(5000);
  });

  it('follows when the device clock is corrected', () => {
    const clock = new ServerClock();
    clock.heard(5000, 0);
    clock.heard(66_000, 61_001 + 5000);
    expect(clock.offset).toBe(-1);
  });

  it('skips outdated screens, but always delivers the last one', () => {
    let state = 0;
    const sent: number[] = [];
    let arrived = () => {};
    const push = latestOnly((done) => { sent.push(state); arrived = done; });
    for (state = 1; state <= 5; state++) push();
    state = 5;
    expect(sent).toEqual([1]);
    arrived();
    expect(sent).toEqual([1, 5]);
    arrived();
    expect(sent).toEqual([1, 5]);
    state = 6;
    push();
    expect(sent).toEqual([1, 5, 6]);
  });

  it('keeps sending after one screen could not be made', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let tries = 0;
    const push = latestOnly((done) => { if (++tries === 1) throw new Error('kaputt'); done(); });
    push();
    push();
    expect(tries).toBe(2);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('carries out a repeated tap only once, with the same answer', () => {
    const once = new Once(2);
    let runs = 0;
    const tap = (id: string, result = true) => once.run(id, () => { runs++; return result; });
    expect([tap('a'), tap('a'), tap('b', false), tap('b')]).toEqual([true, true, false, false]);
    expect(runs).toBe(2);
    tap('c');
    tap('a'); // long forgotten
    expect(runs).toBe(4);
  });
});
