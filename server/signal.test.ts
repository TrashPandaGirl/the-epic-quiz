import { describe, expect, it } from 'vitest';
import { leadMs, slowest, tripMs, weak } from './signal.ts';

describe('reception', () => {
  it('sends shared screens as far ahead as the slowest device needs, within limits', () => {
    expect(leadMs([])).toBe(0);
    expect(leadMs([[10, 12, 8], [100, 90, 80]])).toBe(185);
    expect(leadMs([[10, 12, 8], [5000, 4000]])).toBe(1000);
    expect(tripMs([[100, 90, 80]])).toBe(118);
  });

  it('one stray delay or a sleeping phone does not slow everybody down', () => {
    expect(leadMs([[20, 20, 900, 20, 20]])).toBe(80);
    expect(leadMs([[20, 20], [900, 900, null]])).toBe(80);
  });

  it('calls reception weak only when it happens repeatedly, and forgets it again', () => {
    expect(weak([20, 900])).toBe(false);
    expect(weak([20, 900, null])).toBe(true);
    expect(weak([900, null, 20, 20])).toBe(false);
    expect(slowest([20, null, 900])).toBe(900);
  });
});
