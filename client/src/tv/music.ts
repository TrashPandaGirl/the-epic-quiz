import type { MusicLevel, RoundKind, TvView } from '../../../shared/types.ts';
import { clockRuns } from './stages.tsx';

// Background music, composed and played by code: no audio files, nothing borrowed.
// Every round has its own tune; what happens on stage only decides how many instruments play.

export type Voice = 'kick' | 'hat' | 'clap' | 'bass' | 'pluck' | 'pad';
/** `len` in steps (sixteenths), `midi` only for the voices that have a pitch. */
export interface Note { voice: Voice; midi: number; len: number; vel: number }
/** groove = nothing to think about, think = the clock runs, calm = a result is on screen. */
export type Mood = 'groove' | 'think' | 'calm';

interface Song { bpm: number; root: number; scale: number[]; /** One chord per bar, as a degree of the scale. */ bars: number[]; /** 16 steps, digits are degrees above the chord's root. */ riff: string }
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const DORIAN = [0, 2, 3, 5, 7, 9, 10];
const HARMONIC = [0, 2, 3, 5, 7, 8, 11];

export const SONGS: Record<RoundKind | 'home', Song> = {
  home: { bpm: 108, root: 45, scale: MINOR, bars: [0, 5, 2, 6], riff: '0..2..4..2..4.7.' },
  blitz: { bpm: 132, root: 40, scale: MINOR, bars: [0, 0, 5, 6], riff: '0.0.2.0.4.0.2.4.' },
  board: { bpm: 104, root: 38, scale: DORIAN, bars: [0, 3, 0, 3], riff: '0..4...2..4.6...' },
  estimate: { bpm: 96, root: 41, scale: MAJOR, bars: [0, 5, 3, 4], riff: '0...4..2...4..7.' },
  million: { bpm: 80, root: 36, scale: MINOR, bars: [0, 0, 5, 4], riff: '0.......4...2...' },
  smart10: { bpm: 116, root: 43, scale: DORIAN, bars: [0, 6, 3, 0], riff: '0.2.4..2.4..7.4.' },
  q1: { bpm: 92, root: 47, scale: HARMONIC, bars: [0, 5, 3, 4], riff: '0..1..2.....4.2.' },
  finale: { bpm: 100, root: 38, scale: HARMONIC, bars: [0, 3, 5, 4], riff: '0.2.4.7.4.2.0...' },
};
export const STEPS = 64;

const pitch = (s: Song, degree: number) => s.root + 12 * Math.floor(degree / 7) + s.scale[degree % 7];

/** What sounds at one step of the four bars. */
export function notesAt(song: Song, mood: Mood, step: number): Note[] {
  const at = step % 16;
  const bar = Math.floor(step / 16) % 4;
  const chord = song.bars[bar];
  const notes: Note[] = [];
  const add = (voice: Voice, vel: number, len = 1, midi = 0) => notes.push({ voice, vel, len, midi });
  const riff = song.riff[at] === '.' ? null : pitch(song, chord + Number(song.riff[at])) + 24;

  if (mood === 'groove') {
    if (at % 4 === 0) add('kick', 1);
    if (at % 4 === 2) add('hat', 0.7);
    if (at === 4 || at === 12) add('clap', 0.8);
    if ([0, 3, 6, 10].includes(at)) add('bass', at === 0 ? 1 : 0.8, 2.5, pitch(song, chord));
    if (riff !== null) add('pluck', 0.8, 3, riff);
  } else if (mood === 'think') {
    if (at === 0 || at === 3) add('kick', at === 0 ? 0.7 : 0.45); // a heartbeat
    if (at % 4 === 0) add('hat', 0.45);
    if (at % 8 === 0) add('bass', 0.7, 3, pitch(song, chord));
    if (riff !== null && bar % 2 === 1) add('pluck', 0.4, 2, riff);
  } else if (riff !== null && at % 8 === 0) add('pluck', 0.5, 6, riff);
  if (at === 0 && mood !== 'think') for (const d of [0, 2, 4]) add('pad', mood === 'calm' ? 0.8 : 0.5, 16, pitch(song, chord + d) + 12);
  return notes;
}

/** Which music fits the screen; null = silence. */
export function moodFor(v: Pick<TvView, 'phase' | 'paused' | 'stage'>, ceremonyDone: boolean): Mood | null {
  if (v.paused) return null;
  if (v.phase === 'end') return ceremonyDone ? 'groove' : 'calm';
  if (v.phase !== 'round' || !v.stage) return 'groove';
  const s = v.stage as Record<string, any>;
  // Somebody reads the question out, then everybody listens for green: nothing may distract or give a beat to press on.
  if (s.kind === 'board' && (s.stage === 'reading' || s.stage === 'open')) return null;
  return clockRuns(s) ? 'think' : 'calm';
}

const VOLUME: Record<MusicLevel, number> = { off: 0, low: 0.35, high: 0.8 };
const AHEAD = 0.25; // seconds that are scheduled in advance

export class Music {
  private level: GainNode;
  private duckGain: GainNode;
  private noise: AudioBuffer;
  private song: Song = SONGS.home;
  private mood: Mood | null = null;
  private volume = 0;
  private step = 0;
  private next = 0;

  constructor(private ctx: BaseAudioContext) {
    this.level = ctx.createGain();
    this.level.gain.value = 0;
    this.duckGain = ctx.createGain();
    this.level.connect(this.duckGain).connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate / 5, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  set(kind: RoundKind | 'home', mood: Mood | null, level: MusicLevel) {
    if (mood && SONGS[kind] !== this.song) { this.song = SONGS[kind]; this.step = 0; }
    if (mood) this.mood = mood; // when it stops, the last bar fades out as it is
    const volume = mood ? VOLUME[level] : 0;
    if (volume === this.volume) return;
    this.volume = volume;
    this.level.gain.setTargetAtTime(volume, this.ctx.currentTime, volume ? 0.25 : 0.12);
  }

  /** Steps back for a moment, so that a sound of the game is heard. */
  duck() {
    const t = this.ctx.currentTime;
    this.duckGain.gain.cancelScheduledValues(t);
    this.duckGain.gain.setTargetAtTime(0.3, t, 0.02);
    this.duckGain.gain.setTargetAtTime(1, t + 0.7, 0.25);
  }

  /** Call often: plans everything up to `until`. */
  schedule(until = this.ctx.currentTime + AHEAD) {
    if (!this.volume || !this.mood) return;
    if (this.next < this.ctx.currentTime) this.next = this.ctx.currentTime + 0.05; // just started, or the page was asleep
    const len = 15 / this.song.bpm;
    for (; this.next < until; this.next += len, this.step = (this.step + 1) % STEPS) {
      for (const n of notesAt(this.song, this.mood, this.step)) this.sound(n, this.next, n.len * len);
    }
  }

  private sound({ voice, midi, vel }: Note, t: number, dur: number) {
    const freq = 440 * 2 ** ((midi - 69) / 12);
    switch (voice) {
      case 'kick': this.osc('sine', 120, t, 0.18, vel * 0.32, { slideTo: 45 }); break;
      case 'hat': this.hiss('highpass', 7000, t, 0.05, vel * 0.07); break;
      case 'clap': this.hiss('bandpass', 1700, t, 0.14, vel * 0.16); break;
      case 'bass': this.osc('sawtooth', freq, t, dur, vel * 0.14, { cutoff: 420 }); break;
      case 'pluck': this.osc('triangle', freq, t, dur, vel * 0.09); break;
      case 'pad': this.osc('sawtooth', freq, t, dur, vel * 0.03, { cutoff: 900, attack: dur / 3 }); break;
    }
  }

  private osc(type: OscillatorType, freq: number, t: number, dur: number, gain: number, o: { slideTo?: number; cutoff?: number; attack?: number } = {}) {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(o.slideTo, t + dur * 0.6);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    this.shape(osc, t, dur, gain, o.attack ?? 0.006, 'lowpass', o.cutoff);
  }

  private hiss(filter: BiquadFilterType, freq: number, t: number, dur: number, gain: number) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.start(t);
    src.stop(t + dur + 0.02);
    this.shape(src, t, dur, gain, 0.002, filter, freq);
  }

  private shape(src: AudioNode, t: number, dur: number, gain: number, attack: number, filter: BiquadFilterType, cutoff?: number) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    if (cutoff) {
      const f = this.ctx.createBiquadFilter();
      f.type = filter;
      f.frequency.value = cutoff;
      src.connect(f).connect(g);
    } else src.connect(g);
    g.connect(this.level);
  }
}
