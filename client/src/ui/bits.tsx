import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PlayerInfo, Stakes } from '../../../shared/types.ts';
import { serverNow, useTicker } from '../socket.ts';

export const fmt = (n: number) => Math.round(n).toLocaleString('de-AT');
/** For estimates: keeps decimals (1,5 m) and writes four digits in one piece, since they are mostly years (1771, but 10 888). */
export const fmtExact = (n: number) => n.toLocaleString('de-AT', { maximumFractionDigits: 3, useGrouping: 'min2' as unknown as boolean });
/** "Anna, Fritz und Tobi" */
export const names = (n: string[]) => (n.length < 2 ? n.join() : `${n.slice(0, -1).join(', ')} und ${n.at(-1)}`);
export const LETTERS = ['A', 'B', 'C', 'D'];

/** Tints the whole page in the current round's accent color (body[data-round] in styles.css). */
export function useRoundAccent(kind: string | undefined) {
  // Before the paint: otherwise a new round flashes up in the colors of the last one.
  useLayoutEffect(() => { document.body.dataset.round = kind ?? ''; }, [kind]);
}

/** Phones: 'turn' = everybody waits for you, 'own' = look up, 'go' = buzzer open, 'off' = buzzer dead, none = the round's color: everybody plays. */
export type PhoneLook = 'turn' | 'own' | 'go' | 'off' | '';
export function usePhoneLook(look: PhoneLook, own: string | undefined, round: string | undefined) {
  useLayoutEffect(() => {
    document.body.dataset.look = look;
    document.body.style.setProperty('--own', own ?? '');
    // The browser's own bars take the color of the page.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.body).backgroundColor);
  }, [look, own, round]);
}

/** Shrinks the text of a fixed-height box until its content fits (long questions, many players). Everything inside is sized in em. */
export function useFitText<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    for (let scale = 1; scale >= 0.5; scale -= 0.05) {
      el.style.fontSize = scale === 1 ? '' : `${scale}em`;
      const first = el.firstElementChild as HTMLElement | null;
      const last = el.lastElementChild as HTMLElement | null;
      if (!first || !last || last.offsetTop + last.offsetHeight - first.offsetTop <= el.clientHeight) return;
    }
  };
  useLayoutEffect(fit); // content changes with every view
  useEffect(() => { window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit); }, []);
  return ref;
}

/** Keeps a centred row on one line: shrinks its font until first..last child fit the width. */
export function useFitRow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.fontSize = '';
    const first = el.firstElementChild as HTMLElement | null;
    const last = el.lastElementChild as HTMLElement | null;
    if (!first || !last) return;
    const need = last.offsetLeft + last.offsetWidth - first.offsetLeft;
    if (need > el.clientWidth) el.style.fontSize = `${(el.clientWidth / need) * 0.99}em`;
  };
  useLayoutEffect(fit); // names and scores change with every view
  useEffect(() => { window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit); }, []);
  return ref;
}

export function Avatar({ p, size = 1 }: { p: Pick<PlayerInfo, 'emoji' | 'color'>; size?: number }) {
  return <span className="avatar" style={{ background: p.color, fontSize: `${size}em` }}>{p.emoji}</span>;
}

/** What the jokers brought, one tag per line of `note`, on its own line under an answer (its box needs the class `noted`). */
export function Notes({ note }: { note: string }) {
  return <span className="notes">{note.split('\n').map((n) => <span key={n} className="note num">{n}</span>)}</span>;
}

/** Time left until `deadline`, also as a share of whatever was left when this deadline first appeared. */
export function useTimeLeft(deadline: number | null, paused?: boolean): { left: number; pct: number } | null {
  useTicker(deadline !== null && !paused, 150);
  const first = useRef<{ deadline: number | null; total: number }>({ deadline: null, total: 1 });
  if (deadline === null) return null;
  const left = Math.max(0, deadline - serverNow());
  if (first.current.deadline !== deadline) first.current = { deadline, total: Math.max(left, 1) };
  return { left, pct: Math.min(100, (left / first.current.total) * 100) };
}

/** Shrinking bar towards `deadline`. */
export function Countdown({ deadline, paused }: { deadline: number | null; paused?: boolean }) {
  const time = useTimeLeft(deadline, paused);
  if (!time) return <div className="timerbar" style={{ visibility: 'hidden' }}><div /></div>;
  const { left, pct } = time;
  return (
    <div className={`timerbar ${left < 4000 ? 'low' : ''}`} role="timer" aria-label={`${Math.ceil(left / 1000)} Sekunden`}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Shield() {
  return <svg className="shield" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5l-8-3Z" /></svg>;
}

/** Die Million: what is at stake on this question. On the hot seat's phone the middle one is the way out (`onQuit`). */
export function StakesRow({ stakes, onQuit, quitting }: { stakes: Stakes; onQuit?: () => void; quitting?: boolean }) {
  const quit = <><span>Aussteigen</span><b className="gold">{fmt(stakes.quit)}</b></>;
  return (
    <div className="stakes num">
      <div><span>Richtig</span><b className="good">{fmt(stakes.right)}</b></div>
      {onQuit ? <button className={quitting ? 'selected' : ''} aria-pressed={quitting} onClick={onQuit}>{quit}</button> : <div>{quit}</div>}
      <div><span>Falsch</span><b className={stakes.wrong ? '' : 'bad'}>{stakes.wrong > 0 && <Shield />}{fmt(stakes.wrong)}</b></div>
    </div>
  );
}

/** "Weiter in 8 s" – only without a host, when the game moves on by itself. */
export function AutoNext({ at, paused }: { at: number | null; paused: boolean }) {
  useTicker(at !== null && !paused, 250);
  return at === null || paused ? null : <span className="num">Weiter in {secondsLeft(at)} s · </span>;
}

export function secondsLeft(deadline: number | null) {
  return deadline === null ? null : Math.max(0, Math.ceil((deadline - serverNow()) / 1000));
}
