import type { FxEvent } from '../../shared/types.ts';
import type { Music } from './tv/music.ts';

// All sounds are synthesised – no audio files, no borrowed jingles.
let ctx: AudioContext | null = null;
export function unlockAudio() {
  ctx ??= new AudioContext();
  if (ctx.state !== 'running') void ctx.resume(); // iPhones also know 'interrupted', after a call for example
}
export const audioReady = () => ctx?.state === 'running';
export const audioContext = () => ctx;

let music: Music | null = null;
/** The music that makes room for the sounds below. */
export const setMusic = (m: Music | null) => { music = m; };

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', gain = 0.18, slideTo?: number) {
  if (!ctx) return;
  const t = ctx.currentTime + start;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

/** `turn`: only on the phone of whoever is on turn; bright and short, so that it also works on a tiny speaker. */
type Sound = FxEvent['sound'] | 'turn';
const SOUNDS: Record<Sound, () => void> = {
  turn: () => { tone(784, 0, 0.16, 'triangle', 0.4); tone(1175, 0.13, 0.4, 'triangle', 0.4); },
  buzz: () => { tone(220, 0, 0.35, 'square', 0.12); tone(330, 0, 0.35, 'square', 0.08); },
  correct: () => { tone(660, 0, 0.14, 'triangle'); tone(880, 0.12, 0.14, 'triangle'); tone(1320, 0.24, 0.3, 'triangle'); },
  wrong: () => { tone(300, 0, 0.25, 'sawtooth', 0.1, 180); tone(180, 0.22, 0.4, 'sawtooth', 0.1, 110); },
  reveal: () => { tone(523, 0, 0.12, 'triangle'); tone(784, 0.1, 0.25, 'triangle'); },
  tick: () => tone(1200, 0, 0.05, 'square', 0.06),
  lock: () => tone(880, 0, 0.06, 'square', 0.05),
  join: () => { tone(700, 0, 0.08, 'sine'); tone(1050, 0.07, 0.12, 'sine'); },
  whoosh: () => tone(200, 0, 0.35, 'sine', 0.08, 900),
  fanfare: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.11, i === 3 ? 0.6 : 0.16, 'triangle', 0.16)),
};

export function play(sound: Sound) {
  if (!audioReady()) return;
  music?.duck();
  SOUNDS[sound]?.();
}
