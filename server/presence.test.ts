import { describe, expect, it } from 'vitest';
import { GONE_MS, Presence } from './presence.ts';

describe('are there any phones left', () => {
  /** Runs like the server: a check every 500 ms, whoever is `here` keeps talking. */
  function setup() {
    let now = 0;
    let halted = false;
    const p = new Presence(now);
    const all = ['a', 'b', 'c'];
    const run = (ms: number, here: string[]) => {
      const news: string[] = [];
      for (const end = now + ms; now < end;) {
        now += 500;
        here.forEach((pid) => p.hear(pid, now));
        const n = p.check(all, halted, now);
        if (n) { halted = n === 'gone'; news.push(n); }
      }
      return news;
    };
    return { run, resume: () => { halted = false; }, sleep: (ms: number) => { now += ms; } };
  }

  it('one phone is enough to go on', () => {
    const { run } = setup();
    run(1000, ['a', 'b', 'c']);
    expect(run(30_000, ['c'])).toEqual([]);
    expect(run(GONE_MS, [])).toEqual(['gone']);
  });
  it('goes on when all are back, or some seconds after the first', () => {
    const { run } = setup();
    run(1000, ['a', 'b', 'c']);
    run(20_000, []);
    expect(run(3000, ['a'])).toEqual([]);
    expect(run(500, ['a', 'b', 'c'])).toEqual(['back']);
    run(20_000, []);
    expect(run(3500, ['a'])).toEqual([]);
    expect(run(1000, ['a'])).toEqual(['back']);
  });
  it('does not wait for somebody who had left long before', () => {
    const { run } = setup();
    run(1000, ['a', 'b', 'c']);
    run(20_000, ['a', 'b']);
    run(20_000, []);
    expect(run(500, ['a', 'b'])).toEqual(['back']);
  });
  it('the host can go on without phones', () => {
    const { run, resume } = setup();
    run(1000, ['a']);
    expect(run(10_000, [])).toEqual(['gone']);
    resume();
    expect(run(30_000, [])).toEqual([]);
    run(1000, ['a']);
    expect(run(10_000, [])).toEqual(['gone']);
  });
  it('a laptop that slept has not lost its phones', () => {
    const { run, sleep } = setup();
    run(1000, ['a']);
    sleep(60_000);
    expect(run(1000, [])).toEqual([]);
  });
});
