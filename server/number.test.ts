import { describe, expect, it } from 'vitest';
import { parseNumber } from '../shared/number.ts';

describe('parseNumber', () => {
  it('reads German thousands and decimals', () => {
    expect(parseNumber('1.200')).toBe(1200);
    expect(parseNumber('1.200.000')).toBe(1_200_000);
    expect(parseNumber('1 200')).toBe(1200);
    expect(parseNumber('1,5')).toBe(1.5);
    expect(parseNumber('1.234,5')).toBe(1234.5);
  });
  it('keeps a lone point as decimal point', () => {
    expect(parseNumber('1.5')).toBe(1.5);
    expect(parseNumber('3.14')).toBe(3.14);
  });
  it('handles signs, including the typographic minus', () => {
    expect(parseNumber('-150')).toBe(-150);
    expect(parseNumber('−150')).toBe(-150);
    expect(parseNumber('+450')).toBe(450);
  });
  it('rejects non-numbers', () => {
    for (const bad of ['', 'abc', '1,2,3', '12a', '-', '.']) expect(parseNumber(bad)).toBeNull();
  });
});
