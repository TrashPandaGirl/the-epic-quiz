import { describe, expect, it } from 'vitest';
import { type Mood, SONGS, STEPS, moodFor, notesAt } from '../client/src/tv/music.ts';

const on = (stage: Record<string, unknown> | null, phase = 'round', paused = false) => moodFor({ phase, paused, stage } as any, false);

describe('music', () => {
  it('is silent while a board question is read and while everybody listens for green', () => {
    expect(on({ kind: 'board', stage: 'reading' })).toBeNull();
    expect(on({ kind: 'board', stage: 'open', buzzes: [] })).toBeNull();
    expect(on({ kind: 'board', stage: 'answering' })).toBe('think');
  });
  it('follows the evening: groove between rounds, tense on the clock, calm at the result, silent in a break', () => {
    expect(on(null, 'lobby')).toBe('groove');
    expect(on({ kind: 'blitz', stage: 'question' })).toBe('think');
    expect(on({ kind: 'blitz', stage: 'reveal' })).toBe('calm');
    expect(on(null, 'scores')).toBe('groove');
    expect(on(null, 'lobby', true)).toBeNull();
  });
  it.each(Object.entries(SONGS))('%s: every note can be played, and thinking is sparser than the groove', (_, song) => {
    expect(song.riff).toHaveLength(16);
    const all = (mood: Mood) => Array.from({ length: STEPS }, (_, i) => notesAt(song, mood, i)).flat();
    for (const n of (['groove', 'think', 'calm'] as const).flatMap(all)) {
      if (['bass', 'pluck', 'pad'].includes(n.voice)) { expect(n.midi).toBeGreaterThanOrEqual(33); expect(n.midi).toBeLessThanOrEqual(96); }
      expect(n.vel).toBeGreaterThan(0);
    }
    expect(all('think').length).toBeLessThan(all('groove').length / 2);
    expect(all('calm').length).toBeGreaterThan(0);
  });
});
